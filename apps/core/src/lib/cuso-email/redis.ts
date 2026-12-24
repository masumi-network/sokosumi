import type Redis from "ioredis";

import { CusoEmailRetryLater } from "@/lib/cuso-email/failure";
import { getRedisRateLimitClient } from "@/lib/redis";

/** A cold instance's client is still connecting on its first email. */
const READY_WAIT_MS = 1_500;

async function readyClient(): Promise<Redis> {
  const redis = getRedisRateLimitClient();
  if (!redis) throw new CusoEmailRetryLater("Redis is not configured");
  if (redis.status === "ready") return redis;
  if (redis.status !== "connecting" && redis.status !== "connect")
    throw new CusoEmailRetryLater("Redis is not connected");
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      redis.off("ready", onReady);
      reject(new CusoEmailRetryLater("Redis did not connect in time"));
    }, READY_WAIT_MS);
    const onReady = () => {
      clearTimeout(timer);
      resolve();
    };
    redis.once("ready", onReady);
  });
  return redis;
}

/** Every Cuso and Mailbox email Redis call fails closed: a later attempt asks again. */
export async function withRedis<T>(
  op: (redis: Redis) => Promise<T>,
): Promise<T> {
  const redis = await readyClient();
  try {
    return await op(redis);
  } catch (error) {
    throw new CusoEmailRetryLater("Redis did not answer", { cause: error });
  }
}

const RUNNING_SECONDS = 5 * 60;
/** Longer than Resend's retries, which last about 28 hours. */
const DONE_SECONDS = 48 * 3_600;

export type DeliveryClaim = "claimed" | "running" | "done";

/**
 * Claims a webhook delivery by its `svix-id`, which each retry of an event
 * repeats (ADR 0094). `running` while another attempt still works on it, for
 * a few minutes at most; `done` once one finished.
 */
export function claimDelivery(svixId: string): Promise<DeliveryClaim> {
  const key = deliveryKey(svixId);
  return withRedis(async (redis) => {
    if (await redis.set(key, "running", "EX", RUNNING_SECONDS, "NX"))
      return "claimed";
    return (await redis.get(key)) === "done" ? "done" : "running";
  });
}

export function finishDelivery(svixId: string): Promise<void> {
  return withRedis(async (redis) => {
    await redis.set(deliveryKey(svixId), "done", "EX", DONE_SECONDS);
  });
}

/** Lets the next attempt, or a manual replay, run the event again. */
export function releaseDelivery(svixId: string): Promise<void> {
  return withRedis(async (redis) => {
    await redis.del(deliveryKey(svixId));
  });
}

function deliveryKey(svixId: string): string {
  return `cuso-email-delivery:${svixId}`;
}

const COUNT_ONCE_SCRIPT = `
local seen = redis.call("get", KEYS[2])
if seen then return tonumber(seen) end
local cap = tonumber(ARGV[3])
if cap and tonumber(redis.call("get", KEYS[1]) or "0") >= cap then
  return cap + 1
end
local count = redis.call("incr", KEYS[1])
if count == 1 then redis.call("expire", KEYS[1], ARGV[1]) end
redis.call("set", KEYS[2], count, "EX", ARGV[2])
return count
`;

/**
 * Counts one use of a fixed-window cap, once per `once` (an email or a
 * delivery): a retry of the same one gets the count its first attempt got,
 * so Resend's retries never use a cap up (ADR 0094). With `cap`, a use over
 * it counts and stores nothing and answers `cap + 1`, so a flood leaves no
 * key per event.
 */
export function countOnce(input: {
  key: string;
  windowSeconds: number;
  once: string;
  cap?: number;
}): Promise<number> {
  return withRedis(async (redis) => {
    const count = await redis.eval(
      COUNT_ONCE_SCRIPT,
      2,
      input.key,
      `${input.key}:once:${input.once}`,
      input.windowSeconds,
      DONE_SECONDS,
      ...(input.cap === undefined ? [] : [input.cap]),
    );
    if (typeof count !== "number") throw new Error("Unexpected count");
    return count;
  });
}

const COUNT_UNITS_SCRIPT = `
local seen = tonumber(redis.call("get", KEYS[2]) or "0")
local new = tonumber(ARGV[4]) - seen
if new <= 0 then return 1 end
local used = tonumber(redis.call("get", KEYS[1]) or "0")
if used + new > tonumber(ARGV[3]) then return 0 end
redis.call("incrby", KEYS[1], new)
if used == 0 then redis.call("expire", KEYS[1], ARGV[1]) end
redis.call("set", KEYS[2], ARGV[4], "EX", ARGV[2])
return 1
`;

/**
 * Counts `units` of a fixed-window cap for one `once`, all or none, and says
 * whether they fit. A retry counts only what it has more than before.
 */
export function countUnitsOnce(input: {
  key: string;
  windowSeconds: number;
  once: string;
  cap: number;
  units: number;
}): Promise<boolean> {
  return withRedis(async (redis) => {
    const fits = await redis.eval(
      COUNT_UNITS_SCRIPT,
      2,
      input.key,
      `${input.key}:units:${input.once}`,
      input.windowSeconds,
      DONE_SECONDS,
      input.cap,
      input.units,
    );
    if (typeof fits !== "number") throw new Error("Unexpected count");
    return fits === 1;
  });
}

export function readCache(key: string): Promise<string | null> {
  return withRedis((redis) => redis.get(key));
}

export function writeCache(
  key: string,
  value: string,
  ttlSeconds: number,
): Promise<void> {
  return withRedis(async (redis) => {
    await redis.set(key, value, "EX", ttlSeconds);
  });
}
