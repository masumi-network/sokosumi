import { tooManyRequests } from "@/helpers/error";
import { tryUseLogger } from "@/lib/evlog";
import { incrementRedisRateLimit } from "@/lib/redis-rate-limit";
import type { BilledParty } from "@/middleware/network-scope";

/**
 * Admission for x402 hires. Each hire makes outbound calls and asks the
 * payment node for a signature before any charge, so two budgets apply:
 *
 * - A per-minute count per payer in Redis. Without Redis it fails open, like
 *   Core's other budgets, and logs a warning: a deployment without Redis keeps
 *   working, bounded only by the in-flight caps below.
 * - In-flight caps in this process: per payer and in total. They hold from
 *   admission until the hire answers, and they need no Redis.
 */

/** New hires per payer per minute (Redis). */
export const X402_JOB_HIRES_PER_MINUTE = 30;
const X402_JOB_HIRE_WINDOW_SECONDS = 60;
/** Hires of one payer running at once in this process. */
export const X402_JOB_IN_FLIGHT_PER_PAYER = 3;
/** Hires running at once in this process, all payers. */
export const X402_JOB_IN_FLIGHT_TOTAL = 20;

const inFlight = new Map<string, number>();
let inFlightTotal = 0;

function payerKey(billed: BilledParty): string {
  return billed.organizationId
    ? `org:${billed.organizationId}`
    : `user:${billed.userId}`;
}

function busy(message: string): Error {
  return tooManyRequests(`${message} Nothing was charged; try again later.`, {
    retryAfterSeconds: 1,
  });
}

/**
 * Admits one hire for the payer or throws 429. Call the returned release
 * exactly once, in a `finally`.
 */
export async function admitHire(billed: BilledParty): Promise<() => void> {
  const payer = payerKey(billed);
  const count = await incrementRedisRateLimit(
    `x402-job:hire:${payer}`,
    X402_JOB_HIRE_WINDOW_SECONDS,
  );
  if (typeof count !== "number") {
    tryUseLogger()?.warn(
      "x402 hire per-minute limit is off: Redis is not available",
      { x402JobAdmission: { failOpen: true } },
    );
  } else if (count > X402_JOB_HIRES_PER_MINUTE) {
    throw tooManyRequests(
      `A payer can start ${X402_JOB_HIRES_PER_MINUTE} x402 hires per minute. Try again later.`,
      { retryAfterSeconds: X402_JOB_HIRE_WINDOW_SECONDS },
    );
  }

  const running = inFlight.get(payer) ?? 0;
  if (running >= X402_JOB_IN_FLIGHT_PER_PAYER) {
    throw busy(
      `A payer can run ${X402_JOB_IN_FLIGHT_PER_PAYER} x402 hires at once.`,
    );
  }
  if (inFlightTotal >= X402_JOB_IN_FLIGHT_TOTAL) {
    throw busy("Too many x402 hires are running.");
  }
  inFlight.set(payer, running + 1);
  inFlightTotal += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    inFlightTotal -= 1;
    const left = (inFlight.get(payer) ?? 1) - 1;
    if (left > 0) inFlight.set(payer, left);
    else inFlight.delete(payer);
  };
}
