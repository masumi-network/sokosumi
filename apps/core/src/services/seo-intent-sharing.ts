import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { getRedisClient } from "@/lib/redis";
import type { IntentPage } from "@/schemas/seo-intent.schema";
import { type SharedSignals, shareSchema } from "./seo-intent-comparison";

const ttl = 7 * 86400;
const entry = z.strictObject({
  id: z.uuid(),
  at: z.number(),
  signals: shareSchema,
  account: z.string().optional(),
  proof: z.string().optional(),
});
type Scope = { workspaceId: string; projectId: string; userId: string };
export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function key(scope: Scope, page: string) {
  return (
    "seo:intent:1:" +
    digest(
      JSON.stringify([scope.workspaceId, scope.projectId, scope.userId, page]),
    )
  );
}
// Request ordering is scoped before project authorization can await database I/O.
// A withdrawal also invalidates pending checks for other pages of this member/project.
function revisionKey(scope: Pick<Scope, "projectId" | "userId">) {
  return (
    "seo:intent:revision:" +
    digest(JSON.stringify([scope.projectId, scope.userId]))
  );
}
// Allow boundaries beside scripts that do not separate words with spaces.
// Script_Extensions includes the shared Japanese prolonged sound mark.
const unspaced =
  /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/gu;
export const comparisonWords = (value: string) =>
  value
    .normalize("NFC")
    .toLowerCase()
    .replace(unspaced, " $& ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
function words(text: string) {
  return comparisonWords(text).split(" ").filter(Boolean);
}
export function matchToken(phrase: string) {
  const tokens = words(phrase);
  return tokens.length && tokens.length <= 140
    ? { phraseWords: tokens.length, phraseHash: digest(tokens.join(" ")) }
    : {};
}
export function visibleMatch(signals: SharedSignals, page: IntentPage) {
  const view = page.rendered ?? page.html;
  const n = signals.phraseWords;
  if (!view || !n || !signals.phraseHash) return;
  return [view.title, view.description, view.h1].some((text) => {
    const tokens = words(text);
    return tokens.some(
      (_, i) =>
        i + n <= tokens.length &&
        digest(tokens.slice(i, i + n).join(" ")) === signals.phraseHash,
    );
  });
}
// A newer request or withdrawal invalidates all older in-flight publishers.
export async function comparisonRevision(
  scope: Pick<Scope, "projectId" | "userId">,
) {
  return getRedisClient()?.get(revisionKey(scope));
}
export async function beginComparison(
  scope: Pick<Scope, "projectId" | "userId">,
  prior: string | null,
) {
  const revision = randomUUID();
  const redis = getRedisClient();
  if (!redis) return;
  const started = await redis.eval(
    `
    -- begin only if no newer authorized action changed consent during authorization
    if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
    redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
    return 1
  `,
    1,
    revisionKey(scope),
    prior ?? "",
    revision,
    ttl,
  );
  return started === 1 ? revision : undefined;
}
export async function publishComparison(
  scope: Scope,
  page: string,
  signals: SharedSignals,
  revision: string,
  account?: string,
  proof?: string,
) {
  const redis = getRedisClient();
  if (!redis) return false;
  const snapshot = entry.parse({
    id: randomUUID(),
    at: Date.now(),
    signals,
    account,
    proof,
  });
  return (
    (await redis.eval(
      `
    -- publish only the current consent revision
    if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
    redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
    return 1
  `,
      2,
      key(scope, page),
      revisionKey(scope),
      revision,
      JSON.stringify(snapshot),
      ttl,
    )) === 1
  );
}
export async function withdrawComparison(scope: Scope, page: string) {
  const redis = getRedisClient();
  if (!redis) return false;
  return (
    (await redis.eval(
      `
    -- withdrawal is a tombstone, including when no share exists yet
    redis.call('SET', KEYS[2], ARGV[1], 'EX', ARGV[2])
    return redis.call('DEL', KEYS[1])
  `,
      2,
      key(scope, page),
      revisionKey(scope),
      randomUUID(),
      ttl,
    )) === 1
  );
}

// No GitHub path, source text or query is stored. Bind an immutable approval to
// a single matching task and observation. A concurrent audit cannot inherit it.
export async function claimedComparison(
  scope: Scope,
  page: IntentPage,
  taskId: string,
  createdAt: Date,
) {
  const redis = getRedisClient();
  if (!redis) return;
  const k = key(scope, page.pageUrl);
  const raw = await redis.get(k);
  if (!raw) return;
  const saved = entry.parse(JSON.parse(raw));
  if (saved.at > createdAt.getTime() || saved.at + ttl * 1000 <= Date.now())
    return;
  const claimKey = "seo:intent:used:" + saved.id;
  const token = digest(JSON.stringify([taskId, page]));
  const won = await redis.set(claimKey, token, "EX", ttl, "NX");
  if (!won && (await redis.get(claimKey)) !== token) return;
  return { ...saved, current: async () => (await redis.get(k)) === raw };
}
