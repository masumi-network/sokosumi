import pTimeout from "p-timeout";
import { z } from "zod";
import { isInDataRoom, publicDriveUrl } from "@/lib/drive-blob";
import { getRedisClient } from "@/lib/redis";

/**
 * Each Drive object's public address, from a Blob `head()` that Vercel
 * answers from iad1. Kept per process and shared between instances through
 * Redis, so a new instance does not pay that round trip again for every item
 * a poll shows. Both copies carry one expiry, and every hit checks the Data
 * Room first: a file moved into one is never shown at its public address
 * again.
 */
const urlByPathname = new Map<string, SharedUrl>();
/** About 1 MB of addresses: one instance serves many Cusos' media. */
export const MAX_PROCESS_URLS = 5_000;
const SHARED_URL_MS = 60 * 60 * 1000;
const SHARED_URL_TIMEOUT_MS = 250;

interface SharedUrl {
  url: string;
  expiresAt: number;
}

const sharedUrlSchema = z.object({ url: z.string(), expiresAt: z.number() });

/** Where each address of one read came from, for its wide event. */
export interface PublicUrlSources {
  process: number;
  shared: number;
  blob: number;
  missing: number;
}

export const NO_PUBLIC_URLS: PublicUrlSources = {
  process: 0,
  shared: 0,
  blob: 0,
  missing: 0,
};

/** Map order is insertion order, so the first key is the oldest copy. */
function remember(pathname: string, entry: SharedUrl, now: number) {
  urlByPathname.delete(pathname);
  if (urlByPathname.size >= MAX_PROCESS_URLS)
    for (const [key, known] of urlByPathname)
      if (known.expiresAt <= now) urlByPathname.delete(key);
  while (urlByPathname.size >= MAX_PROCESS_URLS) {
    const oldest = urlByPathname.keys().next().value;
    if (oldest === undefined) break;
    urlByPathname.delete(oldest);
  }
  urlByPathname.set(pathname, entry);
}

/** Kept as the chat-work key so the copies already in Redis stay valid. */
function sharedUrlKey(pathname: string) {
  return `cmo:chat-work:url:${pathname}`;
}

/** The shared copy, or `undefined` when Redis failed or did not answer in time. */
async function readSharedUrl(
  redis: NonNullable<ReturnType<typeof getRedisClient>>,
  pathname: string,
): Promise<SharedUrl | null | undefined> {
  const raw = await pTimeout(redis.get(sharedUrlKey(pathname)), {
    milliseconds: SHARED_URL_TIMEOUT_MS,
  }).catch(() => undefined);
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  try {
    return sharedUrlSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * `publicDriveUrl` for a read a client polls: null for a Data Room's file, a
 * private one or one that is gone, never a throw.
 */
export async function cachedPublicDriveUrl(
  pathname: string,
  sources: PublicUrlSources = { ...NO_PUBLIC_URLS },
): Promise<string | null> {
  if (await isInDataRoom(pathname).catch(() => true)) {
    sources.missing += 1;
    return null;
  }
  const now = Date.now();
  const known = urlByPathname.get(pathname);
  if (known && known.expiresAt > now) {
    sources.process += 1;
    return known.url;
  }
  const redis = getRedisClient();
  const shared = redis ? await readSharedUrl(redis, pathname) : undefined;
  if (shared && shared.expiresAt > now) {
    sources.shared += 1;
    remember(pathname, shared, now);
    return shared.url;
  }
  sources.blob += 1;
  const url = await publicDriveUrl(pathname).catch(() => null);
  if (!url) {
    sources.missing += 1;
    return null;
  }
  const fresh = { url, expiresAt: now + SHARED_URL_MS };
  remember(pathname, fresh, now);
  // Only when Redis answered the read: a down Redis gets no second wait.
  if (redis && shared !== undefined)
    await pTimeout(
      redis.set(
        sharedUrlKey(pathname),
        JSON.stringify(fresh),
        "PX",
        SHARED_URL_MS,
      ),
      { milliseconds: SHARED_URL_TIMEOUT_MS },
    ).catch(() => null);
  return url;
}
