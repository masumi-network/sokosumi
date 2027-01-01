import { ssrfSafeFetch } from "@sokosumi/net";
import { Parser } from "htmlparser2";
import { z } from "zod";
import prisma from "@/lib/db/prisma";
import { gscPropertyCovers } from "@/lib/seo/native-gsc-property";
import {
  GSC_STATS_TOOL,
  gscSearchAnalyticsArguments,
  searchConsoleSettledEnd,
  unwrapNativeStatistics,
} from "@/lib/seo/native-statistics";
import type {
  SpotCheckInput,
  SpotCheckResult,
} from "@/schemas/cmo-spot-check.schema";
import { spotCheckSource } from "@/schemas/cmo-spot-check.schema";
import { approvedCmoAccount, currentCmoSearchProof } from "./cmo-audit-access";
import type { Cuso } from "./cmo-cuso.service";
import { pageText } from "./cmo-seo-page-text";
import { searchIntent } from "./cmo-spot-check-intent";
import {
  composioEntityId,
  requireComposio,
} from "./composio-integration-tools.service";
import { readNativeSeoTool } from "./project-seo-statistics.service";
import { requireSeoConnectionOwner } from "./seo-connections.service";
import { documentProfile, type Profile } from "./seo-intent-comparison";
import { digest } from "./seo-intent-sharing";
import { githubAccountAccess } from "./soko-bot-github.service";

type Source = NonNullable<SpotCheckInput["source"]>;
type Match = (text: string) => boolean;

// Only actual outbound links count. Text, scripts, profile URLs and sibling repos don't.
function linksTo(html: string, repository: string) {
  let found = false;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name !== "a" || !attrs.href) return;
      const link = URL.parse(attrs.href);
      if (
        link?.origin === "https://github.com" &&
        !link.username &&
        !link.password &&
        link.pathname.toLowerCase().replace(/\/$/, "") ===
          "/" + repository.toLowerCase()
      )
        found = true;
    },
  });
  parser.end(html);
  return found;
}

async function personalGithub(cuso: Pick<Cuso, "workspaceId">, userId: string) {
  await requireSeoConnectionOwner({ workspaceId: cuso.workspaceId, userId });
  const accounts = await prisma.sokoBotIntegration.findMany({
    where: {
      OR: [{ connectorUserId: userId }, { connectorUserId: null }],
      provider: "github",
      status: "ACTIVE",
      sokoBot: {
        userId,
        workspaceId: cuso.workspaceId,
        projectId: null,
        archivedAt: null,
        deletedAt: null,
      },
    },
    select: {
      id: true,
      sokoBotId: true,
      composioAccountId: true,
      updatedAt: true,
    },
    take: 2,
  });
  const account = accounts.length === 1 ? accounts[0] : null;
  if (!account?.composioAccountId) return null;
  const access = await githubAccountAccess(account.composioAccountId);
  return access === "read_only" ||
    access === "read_write" ||
    access === "managed_read_only"
    ? account
    : null;
}

export async function githubBinding(workspaceId: string, userId: string) {
  const account = await personalGithub({ workspaceId }, userId);
  return (
    account &&
    digest(
      JSON.stringify([
        account.id,
        account.composioAccountId,
        account.updatedAt,
      ]),
    )
  );
}

export function linkedReadme(html: string) {
  const found = new Map<string, Source>();
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name !== "a" || !attrs.href) return;
      const link = URL.parse(attrs.href);
      if (
        link?.origin !== "https://github.com" ||
        link.username ||
        link.password
      )
        return;
      const source = spotCheckSource.safeParse({
        repository: link.pathname.slice(1).replace(/\/$/, ""),
        access: "public",
        file: "README.md",
      });
      if (source.success)
        found.set(source.data.repository.toLowerCase(), source.data);
    },
  });
  parser.end(html);
  return found.size === 1 ? [...found.values()][0] : undefined;
}

const fileSchema = z.object({
  type: z.literal("file"),
  encoding: z.literal("base64"),
  path: z.string(),
  size: z
    .number()
    .int()
    .positive()
    .max(128 * 1024),
  content: z
    .string()
    .max(190000)
    .regex(/^[A-Za-z0-9+/=\r\n]+$/),
});

export function decodeGithubFile(data: unknown, path: string | RegExp) {
  const parsed = fileSchema.safeParse(data);
  if (
    !parsed.success ||
    (typeof path === "string"
      ? parsed.data.path !== path
      : !path.test(parsed.data.path))
  )
    return null;
  const bytes = Buffer.from(parsed.data.content, "base64");
  if (bytes.length !== parsed.data.size || bytes.includes(0)) return null;
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

// A one-time request from the signed-in member. Never store source, feed a model,
// use a URL from a response, or retry a public request with credentials.
export async function checkRepository(
  cuso: Pick<Cuso, "workspaceId">,
  userId: string,
  source: Source,
  homepage: string | null,
  matches: Match,
  capture?: (profile: Profile, account?: string) => void,
): Promise<
  SpotCheckResult["repository"] | (() => Promise<SpotCheckResult["repository"]>)
> {
  const endpoint =
    "https://api.github.com/repos/" +
    source.repository +
    "/contents/" +
    source.file;
  let data: unknown;
  let binding: string | undefined;
  let recheck: (() => Promise<boolean>) | undefined;
  if (source.access === "public") {
    if (!homepage || !linksTo(homepage, source.repository)) return "unverified";
    const response = await ssrfSafeFetch(endpoint, {
      redirect: "manual",
      maxResponseBytes: 220000,
      signal: AbortSignal.timeout(8000),
      headers: {
        "user-agent": "CMO-spot-check",
        accept: "application/vnd.github+json",
      },
    });
    if (response.status !== 200) return "unavailable";
    data = await response.json();
  } else {
    const account = await personalGithub(cuso, userId);
    if (!account?.composioAccountId) return "unavailable";
    binding = digest(
      JSON.stringify([
        account.id,
        account.composioAccountId,
        account.updatedAt,
      ]),
    );
    const client = await requireComposio();
    const response = await client.tools.proxyExecute(
      {
        endpoint,
        method: "GET",
        connectedAccountId: account.composioAccountId,
        userId: composioEntityId(account.sokoBotId),
      },
      { signal: AbortSignal.timeout(10000) },
    );
    if (response.status !== 200) return "unavailable";
    recheck = async () => {
      const current = await personalGithub(cuso, userId);
      return (
        current?.id === account.id &&
        current.composioAccountId === account.composioAccountId &&
        current.updatedAt.getTime() === account.updatedAt.getTime()
      );
    };
    data = response.data;
  }
  const text = decodeGithubFile(data, source.file);
  if (text === null) return "unavailable";
  if (capture) capture(documentProfile(text), binding);
  const result =
    matches(text) ||
    matches(pageText(text.replaceAll("<", "&lt;"))) ||
    matches(pageText(text))
      ? "present"
      : "absent";
  if (!recheck) return result;
  const approved = recheck;
  return async () => ((await approved()) ? result : "unavailable");
}

const rows = z.object({
  rows: z
    .array(
      z.object({
        keys: z.array(z.string()).optional(),
        clicks: z.number().nonnegative(),
        impressions: z.number().nonnegative(),
        position: z.number().nullable().default(null),
      }),
    )
    .default([]),
});

// Do not use the project-wide cache. This member's live audit proof must cover
// the property. Both reports are restricted to the exact page they selected.
export async function checkPageSearch(
  cuso: Cuso,
  userId: string,
  page: string,
  matches: Match,
  captureProof?: (proof: string) => void,
): Promise<null | (() => Promise<SpotCheckResult["search"]>)> {
  const actor = {
    userId,
    workspaceId: cuso.workspaceId,
    organizationId: null,
    owner: { kind: "project" as const, id: cuso.projectId },
  };
  const proof = await currentCmoSearchProof(actor);
  if (!proof || !gscPropertyCovers(proof.propertyId, [page])) return null;
  captureProof?.(
    digest(JSON.stringify([proof.propertyId, proof.connectionVersion])),
  );
  const now = new Date();
  const to = searchConsoleSettledEnd(
    now.toISOString().slice(0, 10),
    "0000-00-00",
    now,
  );
  const from = new Date(Date.parse(to) - 27 * 86400000)
    .toISOString()
    .slice(0, 10);
  const read = async (dimensions: string[], limit: number) => {
    const account = await approvedCmoAccount(actor, "search_console", proof);
    if (!account) return null;
    const raw = await readNativeSeoTool(
      account,
      GSC_STATS_TOOL,
      gscSearchAnalyticsArguments(
        {
          from,
          to,
          pageUrls: [page],
          propertyId: proof.propertyId,
          provider: "search_console",
          channel: "organic",
        },
        dimensions,
        limit,
        "equals",
      ),
    );
    return rows.parse(unwrapNativeStatistics(raw, ["rows"])).rows;
  };
  const [total, sample] = await Promise.all([read([], 1), read(["query"], 10)]);
  if (!total || !sample) return null;
  const first = total[0];
  const result = {
    from,
    to,
    totals: first
      ? {
          clicks: first.clicks,
          impressions: first.impressions,
          position: first.position,
        }
      : null,
    queries: sample.slice(0, 10).flatMap(({ keys, ...metrics }) => {
      const query = keys?.[0];
      return query && keys?.length === 1 && query.length <= 256
        ? [
            {
              ...metrics,
              query,
              matches: matches(query),
              intent: searchIntent(query),
            },
          ]
        : [];
    }),
  };
  return async () =>
    (await approvedCmoAccount(actor, "search_console", proof)) ? result : null;
}
