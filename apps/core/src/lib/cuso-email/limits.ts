import { checkCmoMcpRateLimit } from "@/lib/cmo-mcp/rate-limit";
import { companyDomain } from "@/lib/contacts/capture-filters";
import { incrementRedisRateLimit } from "@/lib/redis-rate-limit";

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
 * decisions 5 and 8). False when it was taken, or when Redis cannot count:
 * silence is the safe side of a reply cap.
 */
export async function claimFixedReply(
  kind: CusoFixedReplyKind,
  address: string,
): Promise<boolean> {
  const count = await incrementRedisRateLimit(
    `cuso-email-fixed-reply:${kind}:${address.trim().toLowerCase()}`,
    DAY_SECONDS,
  );
  return count === 1;
}

/** A member gets at most this many of Cuso's asks by email a day (SOKD-706). */
export const CUSO_EMAIL_ASKS_PER_DAY = 3;

/**
 * Takes one of the member's ask emails for today. False when the day's are
 * used, or when Redis cannot count: no email is the safe side of the cap.
 */
export async function claimAskEmail(userId: string): Promise<boolean> {
  const count = await incrementRedisRateLimit(
    `cuso-email-ask:${userId}`,
    DAY_SECONDS,
  );
  return typeof count === "number" && count <= CUSO_EMAIL_ASKS_PER_DAY;
}

const INBOUND_LIMITS = {
  sender: 20,
  domain: 100,
  cuso: 100,
} as const;

export type InboundRateLimitScope = keyof typeof INBOUND_LIMITS | "unavailable";

/**
 * The first hourly budget this email exceeds: its sender, the sender's
 * company domain (freemail has none), or the Cuso it goes to. Null when
 * every budget has room.
 */
export async function inboundRateLimitScope(input: {
  sender: string;
  sokoBotId: string | null;
}): Promise<InboundRateLimitScope | null> {
  const domain = companyDomain(input.sender);
  const budgets: [keyof typeof INBOUND_LIMITS, string | null][] = [
    ["sender", input.sender.toLowerCase()],
    ["domain", domain],
    ["cuso", input.sokoBotId],
  ];
  for (const [scope, id] of budgets) {
    if (!id) continue;
    const result = await checkCmoMcpRateLimit({
      key: `cuso-email-inbound:${scope}:${id}`,
      max: INBOUND_LIMITS[scope],
      windowSeconds: HOUR_SECONDS,
      failClosedWhenUnavailable: true,
    });
    if (result.unavailable) return "unavailable";
    if (!result.allowed) return scope;
  }
  return null;
}
