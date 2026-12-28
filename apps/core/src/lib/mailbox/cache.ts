import type { ResendThreadFolder } from "@/clients/mailbox-resend.client";
import { readCache, withRedis, writeCache } from "@/lib/cuso-email/redis";
import { getRedisRateLimitClient } from "@/lib/redis";

/** Thread list freshness and thread content freshness (spec "Resend budget"). */
export const MAILBOX_THREAD_LIST_FRESH_MS = 60_000;
export const MAILBOX_DRAFT_LIST_FRESH_MS = 60_000;
export const MAILBOX_THREAD_FRESH_MS = 10 * 60_000;
/** Every cached copy expires within ten minutes (spec Q4). */
const MAX_AGE_SECONDS = 600;

/** Which of Resend's folders each list of threads reads. */
export const MAILBOX_LIST_FOLDERS = {
  inbox: ["inbox"],
  received: ["inbox", "archive"],
  sent: ["sent"],
  archive: ["archive"],
  spam: ["spam"],
  trash: ["trash"],
} as const satisfies Record<string, readonly ResendThreadFolder[]>;
export type MailboxList = keyof typeof MAILBOX_LIST_FOLDERS;

/**
 * Keys always carry the Mailbox id: one thread id is shared by every inbox a
 * message reached (spec T2). Only a list's first page is cached, which keeps
 * at most one cached page per list.
 */
export function listCacheKey(mailboxId: string, list: MailboxList): string {
  return `mailbox-list:${mailboxId}:${list}`;
}

const MAILBOX_LISTS = Object.keys(MAILBOX_LIST_FOLDERS) as MailboxList[];

const listCacheKeys = (mailboxId: string) =>
  MAILBOX_LISTS.map((list) => listCacheKey(mailboxId, list));

/** Resend's newest drafts. Who writes one is Core's and never cached. */
export function draftListCacheKey(mailboxId: string): string {
  return `mailbox-draft-list:${mailboxId}`;
}

/** Holds one bounded page. Raise the version when the cached shape changes: a deploy meets the old values. */
export function threadCacheKey(mailboxId: string, threadId: string): string {
  return `mailbox-thread:v6:${mailboxId}:${threadId}`;
}

/** Who a reply to one email reaches. A received email never changes. */
export function replyTargetCacheKey(
  mailboxId: string,
  threadId: string,
  emailId: string,
): string {
  return `mailbox-reply-target:v2:${mailboxId}:${threadId}:${emailId}`;
}

export interface CachedValue<T> {
  at: number;
  value: T;
}

/** The cached copy, or null; throws when Redis does not answer. */
export async function readCachedValue<T>(
  key: string,
): Promise<CachedValue<T> | null> {
  const raw = await readCache(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CachedValue<T>;
  } catch {
    return null;
  }
}

export function writeCachedValue<T>(key: string, value: T): Promise<void> {
  return writeCache(
    key,
    JSON.stringify({ at: Date.now(), value } satisfies CachedValue<T>),
    MAX_AGE_SECONDS,
  );
}

/** Cached pages per Mailbox, the first page of each list included (spec "Resend budget"). */
export const MAILBOX_CACHED_PAGES = 20;

function threadIndexKey(mailboxId: string): string {
  return `mailbox-thread-index:v4:${mailboxId}`;
}

/**
 * Sets one thread, indexes it at Redis's own clock in microseconds, and
 * evicts the oldest threads past `keep`, in one script so no failure or
 * concurrent write can leave more cached or evict the thread just written.
 */
const WRITE_THREAD_SCRIPT = `
redis.call("set", KEYS[1], ARGV[1], "EX", ARGV[2])
local time = redis.call("time")
redis.call("zadd", KEYS[2], tonumber(time[1]) * 1000000 + tonumber(time[2]), ARGV[3])
redis.call("expire", KEYS[2], ARGV[2])
local evicted = redis.call("zrange", KEYS[2], 0, -(tonumber(ARGV[4]) + 1))
for _, member in ipairs(evicted) do
  redis.call("del", ARGV[5] .. member)
  redis.call("zrem", KEYS[2], member)
end
return #evicted
`;

/**
 * Caches one thread and evicts the Mailbox's oldest cached threads beyond
 * the page limit, so probing many thread ids cannot grow Redis. Skipped
 * while Redis is not ready.
 */
export async function writeCachedThread<T>(
  mailboxId: string,
  threadId: string,
  value: T,
): Promise<void> {
  const redis = getRedisRateLimitClient();
  if (redis?.status !== "ready") return;
  await redis.eval(
    WRITE_THREAD_SCRIPT,
    2,
    threadCacheKey(mailboxId, threadId),
    threadIndexKey(mailboxId),
    JSON.stringify({ at: Date.now(), value } satisfies CachedValue<T>),
    MAX_AGE_SECONDS,
    threadId,
    // The first page of each list and the drafts take one of the pages.
    MAILBOX_CACHED_PAGES - MAILBOX_LISTS.length - 1,
    threadCacheKey(mailboxId, ""),
  );
}

/** Drops a Mailbox's lists and one thread after an email is recorded or it moved. */
export async function invalidateMailboxThreadCaches(
  mailboxId: string,
  threadId: string,
): Promise<void> {
  const redis = getRedisRateLimitClient();
  if (redis?.status !== "ready") return;
  await redis.del(
    ...listCacheKeys(mailboxId),
    threadCacheKey(mailboxId, threadId),
  );
}

/** Drops the drafts list after a draft came up. One that went has no row left to show. */
export async function invalidateMailboxDraftList(
  mailboxId: string,
): Promise<void> {
  const redis = getRedisRateLimitClient();
  if (redis?.status !== "ready") return;
  await redis.del(draftListCacheKey(mailboxId));
}

/**
 * Drops a closed Mailbox's cached mail; throws unless Redis confirms it.
 * Reply targets are not indexed and expire on their own, within ten minutes.
 */
export async function deleteMailboxCaches(mailboxId: string): Promise<void> {
  await withRedis(async (redis) => {
    const threadIds = await redis.zrange(threadIndexKey(mailboxId), 0, -1);
    await redis.del(
      ...listCacheKeys(mailboxId),
      draftListCacheKey(mailboxId),
      threadIndexKey(mailboxId),
      ...threadIds.map((threadId) => threadCacheKey(mailboxId, threadId)),
    );
  });
}
