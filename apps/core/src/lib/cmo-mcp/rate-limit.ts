import { getEnv, isProductionEnvironment } from "@/config/env";
import { incrementRedisRateLimit } from "@/lib/redis-rate-limit";

interface MemoryWindow {
  count: number;
  resetAt: number;
}

const MAX_MEMORY_ENTRIES = 5_000;
const memoryWindows = new Map<string, MemoryWindow>();

export interface CmoMcpRateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  /** True when the shared rate-limit store is unavailable in production (fail closed). */
  unavailable?: boolean;
}

function pruneExpired(now: number): void {
  if (memoryWindows.size < MAX_MEMORY_ENTRIES) return;
  for (const [key, entry] of memoryWindows) {
    if (entry.resetAt <= now) {
      memoryWindows.delete(key);
    }
  }
}

function incrementMemoryRateLimit(
  key: string,
  windowSeconds: number,
  now: number,
): { count: number; retryAfterSeconds: number } {
  const existing = memoryWindows.get(key);
  if (existing && existing.resetAt > now) {
    existing.count += 1;
    return {
      count: existing.count,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((existing.resetAt - now) / 1_000),
      ),
    };
  }
  pruneExpired(now);
  const resetAt = now + windowSeconds * 1_000;
  memoryWindows.set(key, { count: 1, resetAt });
  return { count: 1, retryAfterSeconds: windowSeconds };
}

/**
 * Fixed-window rate limiter backed by Redis. In production, fails closed when
 * Redis is unavailable so unauthenticated registration cannot fall back to
 * per-instance memory counters across serverless workers. In non-production
 * (dev/test), uses a bounded in-memory window map.
 */
export async function checkCmoMcpRateLimit(input: {
  key: string;
  max: number;
  windowSeconds: number;
  now?: number;
  failClosedWhenUnavailable?: boolean;
}): Promise<CmoMcpRateLimitResult> {
  const now = input.now ?? Date.now();
  const redisCount = await incrementRedisRateLimit(
    input.key,
    input.windowSeconds,
  );
  if (typeof redisCount === "number") {
    return {
      allowed: redisCount <= input.max,
      remaining: Math.max(0, input.max - redisCount),
      retryAfterSeconds: redisCount <= input.max ? 0 : input.windowSeconds,
    };
  }

  const failClosed =
    input.failClosedWhenUnavailable ?? isProductionEnvironment(getEnv());
  if (failClosed) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 60,
      unavailable: true,
    };
  }

  const local = incrementMemoryRateLimit(input.key, input.windowSeconds, now);
  return {
    allowed: local.count <= input.max,
    remaining: Math.max(0, input.max - local.count),
    retryAfterSeconds: local.count <= input.max ? 0 : local.retryAfterSeconds,
  };
}

/** Test-only reset for the in-memory fallback windows. */
export function resetCmoMcpRateLimitForTests(): void {
  memoryWindows.clear();
}
