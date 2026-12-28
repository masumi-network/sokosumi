import { countOnce, countUnitsOnce } from "@/lib/cuso-email/redis";
import { parseSingleSender } from "@/lib/mailbox/address";

const HOUR_SECONDS = 3_600;

/**
 * Hourly email caps (spec T4). Over one, Core calls nothing, and writes an
 * `unchecked` row only in a thread it already has a record of.
 */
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
 * exceeds, or null. Throws when Redis cannot count; the caller
 * records the email `unchecked`.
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

/**
 * The current hour or day in a cap's key, and so in its once-per-draft marker:
 * a draft refused in one window counts again in the one it goes out in.
 */
function inWindow(key: string, windowSeconds: number): string {
  return `${key}:${Math.floor(Date.now() / 1_000 / windowSeconds)}`;
}

/** Replies per clock hour (spec T14). A draft counts once in each hour it is tried. */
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
      key: inWindow(key, HOUR_SECONDS),
      windowSeconds: HOUR_SECONDS,
      once: `${input.mailboxId}:${input.userId}:${input.draftId}`,
      cap: MAILBOX_REPLY_CAPS[name],
    });
    if (count > MAILBOX_REPLY_CAPS[name]) return name;
  }
  return null;
}

/**
 * Recipients of new emails, and people added to a reply, per clock hour and UTC
 * day (spec T14). A draft counts each once in every window it is tried.
 */
export const MAILBOX_COMPOSE_CAPS = {
  "person-hour": 10,
  "person-day": 20,
  "mailbox-day": 30,
  "all-day": 100,
} as const;

/**
 * Counts an email's new recipients against the caps. The first cap they exceed
 * and how long that lasts at most, or null. Throws when Redis cannot count; the caller
 * sends nothing.
 */
export async function mailboxComposeCap(input: {
  mailboxId: string;
  userId: string;
  draftId: string;
  recipients: number;
}): Promise<{ name: string; retryAfterSeconds: number } | null> {
  const { mailboxId, userId, draftId, recipients } = input;
  const caps: [keyof typeof MAILBOX_COMPOSE_CAPS, string, number][] = [
    ["person-hour", userId, HOUR_SECONDS],
    ["person-day", userId, 24 * HOUR_SECONDS],
    ["mailbox-day", mailboxId, 24 * HOUR_SECONDS],
    ["all-day", "all", 24 * HOUR_SECONDS],
  ];
  for (const [name, subject, windowSeconds] of caps) {
    const fits = await countUnitsOnce({
      key: inWindow(`mailbox-compose:${name}:${subject}`, windowSeconds),
      windowSeconds,
      once: `${mailboxId}:${userId}:${draftId}`,
      cap: MAILBOX_COMPOSE_CAPS[name],
      units: recipients,
    });
    if (!fits) return { name, retryAfterSeconds: windowSeconds };
  }
  return null;
}
