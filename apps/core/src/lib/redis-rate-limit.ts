import { tryUseLogger } from "@/lib/evlog";
import { getRedisRateLimitClient } from "@/lib/redis";

const INCREMENT_RATE_LIMIT_SCRIPT = `
local count = redis.call("incr", KEYS[1])
if count == 1 then redis.call("expire", KEYS[1], ARGV[1]) end
return count
`;

// The Redis clock keeps concurrent replicas on the same rolling window.
const CONSUME_ROLLING_WINDOW_SCRIPT = `
local window = tonumber(ARGV[1])
local maximum = tonumber(ARGV[2])
local time = redis.call("TIME")
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", now - window)
local count = redis.call("ZCARD", KEYS[1])
if count >= maximum then
  local oldest = redis.call("ZRANGE", KEYS[1], 0, 0, "WITHSCORES")
  return (tonumber(oldest[2]) or now) + window - now
end
-- The current count distinguishes accepted requests with the same timestamp.
redis.call("ZADD", KEYS[1], now, time[1] .. ":" .. time[2] .. ":" .. count)
redis.call("PEXPIRE", KEYS[1], window)
return 0
`;

export async function evalRedisRateLimit(
  script: string,
  key: string,
  ...args: number[]
): Promise<unknown> {
  let cause = "redis_not_configured";
  try {
    const redis = getRedisRateLimitClient();
    if (redis?.status === "ready") {
      return await redis.eval(script, 1, key, ...args);
    }
    if (redis) cause = "redis_not_ready";
  } catch (error) {
    cause = error instanceof Error ? error.name : "unknown";
  }
  tryUseLogger()?.set({ rateLimit: { failOpen: true, cause } });
  return undefined;
}

export function incrementRedisRateLimit(key: string, ttl: number) {
  return evalRedisRateLimit(INCREMENT_RATE_LIMIT_SCRIPT, key, ttl);
}

/** Milliseconds until an existing slot expires, or zero when a slot was taken. */
export function consumeRollingRedisRateLimit(
  key: string,
  windowMs: number,
  maximum: number,
) {
  return evalRedisRateLimit(
    CONSUME_ROLLING_WINDOW_SCRIPT,
    key,
    windowMs,
    maximum,
  );
}
