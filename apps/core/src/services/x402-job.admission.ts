import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";

import { tooManyRequests } from "@/helpers/error";
import { tryUseLogger } from "@/lib/evlog";
import { getRedisRateLimitClient } from "@/lib/redis";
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
/** TTL on the cross-instance Redis lock for serialized third-party coworker hires. */
const THIRD_PARTY_COWORKER_LOCK_TTL_SECONDS = 60;
const RELEASE_REDIS_LOCK_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

const inFlight = new Map<string, number>();
const coworkerInFlight = new Set<string>();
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
 *
 * When `coworkerConcurrencyKey` is provided (restricted third-party coworker),
 * serializes hires to 1 in-flight per coworker+workspace (in-process + Redis
 * mutex when available) so a coworker cannot double-sign against one spend
 * approval voucher or cap window before Step 10 debits.
 */
export async function admitHire(
  billed: BilledParty,
  options?: { coworkerConcurrencyKey?: string },
): Promise<() => void> {
  const coworkerKey = options?.coworkerConcurrencyKey;
  if (coworkerKey && coworkerInFlight.has(coworkerKey)) {
    throw busy(
      "This Coworker already has an x402 hire in flight in this workspace.",
    );
  }

  let redisLockKey: string | null = null;
  let redisLockToken: string | null = null;
  if (coworkerKey) {
    const redis = getRedisRateLimitClient();
    if (redis) {
      const key = `x402-job:coworker-lock:${coworkerKey}`;
      const token = randomUUID();
      try {
        const acquired = await redis.set(
          key,
          token,
          "EX",
          THIRD_PARTY_COWORKER_LOCK_TTL_SECONDS,
          "NX",
        );
        if (acquired !== "OK") {
          throw busy(
            "This Coworker already has an x402 hire in flight in this workspace.",
          );
        }
        redisLockKey = key;
        redisLockToken = token;
      } catch (error) {
        if (error instanceof HTTPException) {
          throw error;
        }
        tryUseLogger()?.warn(
          "x402 third-party coworker distributed lock is off: Redis error",
          { x402JobAdmission: { failOpen: true } },
        );
      }
    }
  }

  const releaseRedisLock = () => {
    if (!redisLockKey || !redisLockToken) return;
    const key = redisLockKey;
    const token = redisLockToken;
    redisLockKey = null;
    redisLockToken = null;
    const redis = getRedisRateLimitClient();
    if (!redis) return;
    void redis.eval(RELEASE_REDIS_LOCK_SCRIPT, 1, key, token).catch(() => {});
  };

  const payer = payerKey(billed);
  let count: unknown;
  try {
    count = await incrementRedisRateLimit(
      `x402-job:hire:${payer}`,
      X402_JOB_HIRE_WINDOW_SECONDS,
    );
  } catch (error) {
    releaseRedisLock();
    throw error;
  }
  if (typeof count !== "number") {
    tryUseLogger()?.warn(
      "x402 hire per-minute limit is off: Redis is not available",
      { x402JobAdmission: { failOpen: true } },
    );
  } else if (count > X402_JOB_HIRES_PER_MINUTE) {
    releaseRedisLock();
    throw tooManyRequests(
      `A payer can start ${X402_JOB_HIRES_PER_MINUTE} x402 hires per minute. Try again later.`,
      { retryAfterSeconds: X402_JOB_HIRE_WINDOW_SECONDS },
    );
  }

  const running = inFlight.get(payer) ?? 0;
  if (running >= X402_JOB_IN_FLIGHT_PER_PAYER) {
    releaseRedisLock();
    throw busy(
      `A payer can run ${X402_JOB_IN_FLIGHT_PER_PAYER} x402 hires at once.`,
    );
  }
  if (inFlightTotal >= X402_JOB_IN_FLIGHT_TOTAL) {
    releaseRedisLock();
    throw busy("Too many x402 hires are running.");
  }
  if (coworkerKey) {
    if (coworkerInFlight.has(coworkerKey)) {
      releaseRedisLock();
      throw busy(
        "This Coworker already has an x402 hire in flight in this workspace.",
      );
    }
    coworkerInFlight.add(coworkerKey);
  }
  inFlight.set(payer, running + 1);
  inFlightTotal += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (coworkerKey) coworkerInFlight.delete(coworkerKey);
    releaseRedisLock();
    inFlightTotal -= 1;
    const left = (inFlight.get(payer) ?? 1) - 1;
    if (left > 0) inFlight.set(payer, left);
    else inFlight.delete(payer);
  };
}
