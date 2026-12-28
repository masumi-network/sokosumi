import { incrementRedisRateLimit } from "@/lib/redis-rate-limit";

/**
 * The two limits on Mailbox calls to Resend. Only
 * `clients/mailbox-resend.client.ts` takes from them, so that no caller has to
 * remember to.
 */

/** Mailbox calls to Resend per second, across every Core instance (spec "Resend budget"). */
const MAILBOX_RESEND_PER_SECOND = 3;

/** False when the second is full or Redis does not answer (the window fails closed). */
async function takeSlot(): Promise<boolean> {
  const second = Math.floor(Date.now() / 1_000);
  const count = await incrementRedisRateLimit(
    `mailbox-resend-window:${second}`,
    2,
  );
  return typeof count === "number" && count <= MAILBOX_RESEND_PER_SECOND;
}

/** One of the three for all autosaves together, so that people always get the others. */
async function takeAutosaveSlot(): Promise<boolean> {
  const second = Math.floor(Date.now() / 1_000);
  const count = await incrementRedisRateLimit(
    `mailbox-autosave-window:${second}`,
    2,
  );
  return count === 1 && takeSlot();
}

/**
 * Takes one slot of the window. With 0 `waitSeconds` it asks once; otherwise
 * once in each of that many seconds, and is false after the last has passed.
 */
export function takeMailboxResendSlot(waitSeconds: number): Promise<boolean> {
  return takeWithin(waitSeconds, takeSlot);
}

/** {@link takeMailboxResendSlot} out of the autosaves' share. */
export function takeMailboxAutosaveSlot(waitSeconds: number): Promise<boolean> {
  return takeWithin(waitSeconds, takeAutosaveSlot);
}

async function takeWithin(
  waitSeconds: number,
  take: () => Promise<boolean>,
): Promise<boolean> {
  if (waitSeconds === 0) return take();
  for (let attempt = 0; attempt < waitSeconds; attempt += 1) {
    if (await take()) return true;
    await new Promise((resolve) =>
      setTimeout(resolve, 1_000 - (Date.now() % 1_000)),
    );
  }
  return false;
}

const RAW_DOWNLOADS_PER_INSTANCE = 2;
let rawDownloadsRunning = 0;

/**
 * Runs a raw MIME download when fewer than two run on this instance, or
 * returns null without running it.
 */
export async function withRawDownloadSlot<T>(
  run: () => Promise<T>,
): Promise<{ result: T } | null> {
  if (rawDownloadsRunning >= RAW_DOWNLOADS_PER_INSTANCE) return null;
  rawDownloadsRunning += 1;
  try {
    return { result: await run() };
  } finally {
    rawDownloadsRunning -= 1;
  }
}
