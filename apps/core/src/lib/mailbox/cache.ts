import { readCache, writeCache } from "@/lib/cuso-email/redis";
import { getRedisRateLimitClient } from "@/lib/redis";

/** Thread list freshness and thread content freshness (spec "Resend budget"). */
export const MAILBOX_THREAD_LIST_FRESH_MS = 60_000;
export const MAILBOX_THREAD_FRESH_MS = 10 * 60_000;
/** Every cached copy expires within ten minutes (spec Q4). */
const MAX_AGE_SECONDS = 600;

/**
 * Keys always carry the Mailbox id: one thread id is shared by every inbox a
 * message reached (spec T2). Only a list's first page is cached, which keeps
 * at most one cached page per Mailbox.
 */
export function threadListCacheKey(mailboxId: string): string {
  return `mailbox-threads:${mailboxId}`;
}

export function threadCacheKey(mailboxId: string, threadId: string): string {
  return `mailbox-thread:${mailboxId}:${threadId}`;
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

/** Cached pages per Mailbox, its thread list's first page included (spec "Resend budget"). */
export const MAILBOX_CACHED_PAGES = 20;

function threadIndexKey(mailboxId: string): string {
  return `mailbox-thread-index:${mailboxId}`;
}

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
  const now = Date.now();
  const index = threadIndexKey(mailboxId);
  await redis
    .multi()
    .set(
      threadCacheKey(mailboxId, threadId),
      JSON.stringify({ at: now, value } satisfies CachedValue<T>),
      "EX",
      MAX_AGE_SECONDS,
    )
    .zadd(index, now, threadId)
    .expire(index, MAX_AGE_SECONDS)
    .exec();
  // Keeps the newest MAILBOX_CACHED_PAGES - 1 threads; the list takes one page.
  const evicted = await redis.zrange(index, 0, -MAILBOX_CACHED_PAGES);
  if (evicted.length === 0) return;
  await redis
    .multi()
    .zrem(index, ...evicted)
    .del(...evicted.map((id) => threadCacheKey(mailboxId, id)))
    .exec();
}

/** Drops a Mailbox's thread list and one thread after the webhook records an email. */
export async function invalidateMailboxThreadCaches(
  mailboxId: string,
  threadId: string,
): Promise<void> {
  const redis = getRedisRateLimitClient();
  if (redis?.status !== "ready") return;
  await redis.del(
    threadListCacheKey(mailboxId),
    threadCacheKey(mailboxId, threadId),
  );
}
