import { z } from "zod";

import {
  addInboxThreadLabels,
  createInboxLabel,
  listInboxLabels,
  removeInboxThreadLabel,
} from "@/clients/email.client";
import { readCache, writeCache } from "@/lib/cuso-email/redis";
import { getErrorStatusCode } from "@/lib/external-service-errors";

/**
 * The outcomes Core marks on a Resend thread (ADR 0094). Each says that at
 * least one email in the thread had it; the log has the detail per email.
 */
export const CUSO_EMAIL_LABELS = [
  "dropped-auto-reply",
  "dropped-bulk",
  "dropped-automated-sender",
  "dropped-own-address",
  "dropped-empty",
  "unknown-sender",
  "email-not-verified",
  "dkim-fail",
  "no-cuso",
  "other-sender",
  "rate-limited",
  "reply-capped",
  "needs-choice",
  "gave-up",
] as const;

export type CusoEmailLabel = (typeof CUSO_EMAIL_LABELS)[number];

const CACHE_SECONDS = 3_600;
const labelIdsSchema = z.record(z.string(), z.string());

function cacheKey(inboxId: string): string {
  return `cuso-email-labels:${inboxId}`;
}

async function listAndCache(inboxId: string): Promise<Record<string, string>> {
  const ids = await listInboxLabels(inboxId);
  await writeCache(cacheKey(inboxId), JSON.stringify(ids), CACHE_SECONDS);
  return ids;
}

/** The inbox's label ids by name, from Redis for an hour. */
async function labelIds(inboxId: string): Promise<Record<string, string>> {
  const cached = await readCache(cacheKey(inboxId));
  const parsed = cached
    ? labelIdsSchema.safeParse(JSON.parse(cached))
    : undefined;
  return parsed?.success ? parsed.data : listAndCache(inboxId);
}

/**
 * The label's id, created on first use. When two first uses race, or another
 * instance created it since the map was cached, the create fails and the
 * list read again has it.
 */
async function ensureLabel(
  inboxId: string,
  name: CusoEmailLabel,
): Promise<string> {
  const known = (await labelIds(inboxId))[name];
  if (known) return known;
  try {
    const id = await createInboxLabel(inboxId, name);
    await listAndCache(inboxId);
    return id;
  } catch (error) {
    const listed = (await listAndCache(inboxId))[name];
    if (listed) return listed;
    throw error;
  }
}

/** Marks outcomes on a Resend thread, in one call. */
export async function labelThread(
  inboxId: string,
  threadId: string,
  labels: CusoEmailLabel[],
): Promise<void> {
  const ids: string[] = [];
  for (const label of new Set(labels))
    ids.push(await ensureLabel(inboxId, label));
  if (ids.length === 0) return;
  await addInboxThreadLabels({ inboxId, threadId, labelIds: ids });
}

/** Takes an outcome off a thread; one the thread or inbox lacks is fine. */
export async function unlabelThread(
  inboxId: string,
  threadId: string,
  label: CusoEmailLabel,
): Promise<void> {
  const labelId = (await labelIds(inboxId))[label];
  if (!labelId) return;
  try {
    await removeInboxThreadLabel({ inboxId, threadId, labelId });
  } catch (error) {
    if (getErrorStatusCode(error) !== 404) throw error;
  }
}
