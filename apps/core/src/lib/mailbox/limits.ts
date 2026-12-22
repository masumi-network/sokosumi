import { countOnce } from "@/lib/cuso-email/redis";
import { parseSingleSender } from "@/lib/mailbox/address";
import { incrementRedisRateLimit } from "@/lib/redis-rate-limit";

const HOUR_SECONDS = 3_600;

/** Hourly email caps (spec T4). Over one, Core writes no row and calls nothing. */
export const MAILBOX_INBOUND_CAPS = { global: 2_000, mailbox: 300 } as const;

/** Best-effort hourly sender limits per Mailbox; over one, the email stays `unchecked`. */
export const MAILBOX_SENDER_LIMITS = {
  sender: 30,
  domain: 150,
  "invalid-sender": 30,
} as const;

export type MailboxSenderLimit = keyof typeof MAILBOX_SENDER_LIMITS;

/**
 * The authoritative caps, counted once per email. The first cap the email
 * exceeds, or null. Throws when Redis cannot count; the caller writes nothing.
 */
export async function mailboxInboundCap(input: {
  mailboxId: string;
  emailId: string;
}): Promise<keyof typeof MAILBOX_INBOUND_CAPS | null> {
  const caps: [keyof typeof MAILBOX_INBOUND_CAPS, string][] = [
    ["global", "mailbox-inbound:global"],
    ["mailbox", `mailbox-inbound:mailbox:${input.mailboxId}`],
  ];
  for (const [name, key] of caps) {
    const count = await countOnce({
      key,
      windowSeconds: HOUR_SECONDS,
      once: input.emailId,
      cap: MAILBOX_INBOUND_CAPS[name],
    });
    if (count > MAILBOX_INBOUND_CAPS[name]) return name;
  }
  return null;
}

/**
 * Counts the email against its Mailbox's sender limits, keyed on the parsed
 * address and its normalized domain, or the `invalid-sender` bucket when the
 * `From` is absent, unparseable or names several addresses. The sender is
 * claimed by the outside party, so these only degrade verification.
 */
export async function mailboxSenderLimit(input: {
  mailboxId: string;
  emailId: string;
  from: string | null | undefined;
}): Promise<{ over: MailboxSenderLimit | null; validSender: boolean }> {
  const sender = parseSingleSender(input.from);
  const prefix = `mailbox-inbound:${input.mailboxId}`;
  const buckets: [MailboxSenderLimit, string][] = sender
    ? [
        ["sender", `${prefix}:sender:${sender.address}`],
        ["domain", `${prefix}:domain:${sender.domain}`],
      ]
    : [["invalid-sender", `${prefix}:invalid-sender`]];
  for (const [name, key] of buckets) {
    const count = await countOnce({
      key,
      windowSeconds: HOUR_SECONDS,
      once: input.emailId,
      cap: MAILBOX_SENDER_LIMITS[name],
    });
    if (count > MAILBOX_SENDER_LIMITS[name])
      return { over: name, validSender: sender !== null };
  }
  return { over: null, validSender: sender !== null };
}

/** Replies per hour (spec T14). A retry of one draft counts once. */
export const MAILBOX_REPLY_CAPS = { person: 30, mailbox: 60 } as const;

/**
 * Counts a draft against its sender's and its Mailbox's hourly replies. The
 * first cap it exceeds, or null. Throws when Redis cannot count; the caller
 * sends nothing.
 */
export async function mailboxReplyCap(input: {
  mailboxId: string;
  userId: string;
  draftId: string;
}): Promise<keyof typeof MAILBOX_REPLY_CAPS | null> {
  const caps: [keyof typeof MAILBOX_REPLY_CAPS, string][] = [
    ["person", `mailbox-reply:person:${input.userId}`],
    ["mailbox", `mailbox-reply:mailbox:${input.mailboxId}`],
  ];
  for (const [name, key] of caps) {
    const count = await countOnce({
      key,
      windowSeconds: HOUR_SECONDS,
      once: `${input.mailboxId}:${input.userId}:${input.draftId}`,
      cap: MAILBOX_REPLY_CAPS[name],
    });
    if (count > MAILBOX_REPLY_CAPS[name]) return name;
  }
  return null;
}

/** Mailbox calls to Resend per second, across every Core instance (spec "Resend budget"). */
export const MAILBOX_RESEND_PER_SECOND = 3;

/**
 * Takes one request from the Mailbox Resend window without waiting: every
 * SDK call, page and retry takes one. False when the second is full or Redis
 * does not answer (the window fails closed).
 */
export async function takeMailboxResendSlot(
  now = Date.now(),
): Promise<boolean> {
  const second = Math.floor(now / 1_000);
  const count = await incrementRedisRateLimit(
    `mailbox-resend-window:${second}`,
    2,
  );
  return typeof count === "number" && count <= MAILBOX_RESEND_PER_SECOND;
}

/**
 * Waits for a slot into the next seconds, for the operator script and for a
 * reply, which needs more calls than one second allows. False after `seconds`
 * full seconds.
 */
export async function waitForMailboxResendSlot(seconds = 5): Promise<boolean> {
  for (let attempt = 0; attempt < seconds; attempt += 1) {
    if (await takeMailboxResendSlot()) return true;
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
): Promise<T | null> {
  if (rawDownloadsRunning >= RAW_DOWNLOADS_PER_INSTANCE) return null;
  rawDownloadsRunning += 1;
  try {
    return await run();
  } finally {
    rawDownloadsRunning -= 1;
  }
}
