import { companyDomain } from "@/lib/contacts/capture-filters";
import { countOnce } from "@/lib/cuso-email/redis";
import {
  decrementRedisRateLimit,
  incrementRedisRateLimit,
} from "@/lib/redis-rate-limit";

const DAY_SECONDS = 86_400;
const HOUR_SECONDS = 3_600;

/**
 * The capped fixed replies (ADR 0093 decisions 5, 7 and 8): an unknown or
 * unverified sender, mail that failed aligned DKIM, and a verified person
 * with no Cuso yet.
 */
export type CusoFixedReplyKind =
  | "unknown_sender"
  | "unverified_mail"
  | "no_cuso";

/**
 * Takes the one fixed reply of this kind an address may get today (ADR 0093
 * decisions 5 and 8). A retry of the email that took it gets it again, and
 * the reply's idempotency key stops a second send (ADR 0094). Throws
 * `CusoEmailRetryLater` when Redis cannot count.
 */
export async function claimFixedReply(
  kind: CusoFixedReplyKind,
  address: string,
  emailId: string,
): Promise<boolean> {
  const count = await countOnce({
    key: `cuso-email-fixed-reply:${kind}:${address.trim().toLowerCase()}`,
    windowSeconds: DAY_SECONDS,
    once: emailId,
  });
  return count === 1;
}

/** A thread asks which business at most this often, so a stuck answer stops. */
export const CUSO_EMAIL_CHOICE_QUESTIONS = 3;

/** Takes one of a thread's business questions for this email. */
export async function claimChoiceQuestion(
  threadId: string,
  emailId: string,
): Promise<boolean> {
  const count = await countOnce({
    key: `cuso-email-choice:${threadId}`,
    windowSeconds: 30 * DAY_SECONDS,
    once: emailId,
  });
  return count <= CUSO_EMAIL_CHOICE_QUESTIONS;
}

/** A thread gets at most this many replies an hour, so no loop runs away. */
export const CUSO_EMAIL_REPLIES_PER_HOUR = 10;

/** Takes one of the thread's replies this hour for this delivery. */
export async function claimEmailReply(
  threadId: string,
  deliveryId: string,
): Promise<boolean> {
  const count = await countOnce({
    key: `cuso-email-replies:${threadId}`,
    windowSeconds: HOUR_SECONDS,
    once: deliveryId,
  });
  return count <= CUSO_EMAIL_REPLIES_PER_HOUR;
}

/** A member gets at most this many of Cuso's asks by email a day (SOKD-706). */
export const CUSO_EMAIL_ASKS_PER_DAY = 3;

/**
 * Takes one of the member's ask emails for today. False when the day's are
 * used, or when Redis cannot count: no email is the safe side of the cap.
 */
export async function claimAskEmail(userId: string): Promise<boolean> {
  const count = await incrementRedisRateLimit(askKey(userId), DAY_SECONDS);
  return typeof count === "number" && count <= CUSO_EMAIL_ASKS_PER_DAY;
}

/**
 * Gives back an ask email claimed for something that will not be sent (a
 * recovery turn that could not start), so a retry on every sweep never uses
 * up the member's day.
 */
export async function releaseAskEmail(userId: string): Promise<void> {
  await decrementRedisRateLimit(askKey(userId));
}

function askKey(userId: string): string {
  return `cuso-email-ask:${userId}`;
}

const INBOUND_LIMITS = {
  sender: 20,
  domain: 100,
  cuso: 100,
} as const;

export type InboundRateLimitScope = keyof typeof INBOUND_LIMITS;

/**
 * The first hourly budget this email exceeds: its sender, the sender's
 * company domain (freemail has none), or the Cuso it goes to. Null when
 * every budget has room. Each email counts once per budget, so a retry gets
 * its first answer. Throws `CusoEmailRetryLater` when Redis cannot count:
 * the limiter fails closed.
 */
export async function inboundRateLimitScope(input: {
  sender: string;
  sokoBotId: string | null;
  emailId: string;
}): Promise<InboundRateLimitScope | null> {
  const budgets: [InboundRateLimitScope, string | null][] = [
    ["sender", input.sender.toLowerCase()],
    ["domain", companyDomain(input.sender)],
    ["cuso", input.sokoBotId],
  ];
  for (const [scope, id] of budgets) {
    if (!id) continue;
    const count = await countOnce({
      key: `cuso-email-inbound:${scope}:${id}`,
      windowSeconds: HOUR_SECONDS,
      once: input.emailId,
    });
    if (count > INBOUND_LIMITS[scope]) return scope;
  }
  return null;
}
