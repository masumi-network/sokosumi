import { randomUUID } from "node:crypto";

import { withRedis } from "@/lib/cuso-email/redis";

/** Longer than one email can take, so the lock never lapses under a running one. */
const LOCK_SECONDS = 90;

const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

/**
 * Runs one at a time per key. Null, without running, while another one runs.
 * Throws when Redis does not answer.
 */
export async function withMailboxLock<T>(
  key: string,
  run: () => Promise<T>,
): Promise<{ result: T } | null> {
  const token = randomUUID();
  const locked = await withRedis((redis) =>
    redis.set(key, token, "EX", LOCK_SECONDS, "NX"),
  );
  if (!locked) return null;
  try {
    return { result: await run() };
  } finally {
    await withRedis((redis) => redis.eval(RELEASE_SCRIPT, 1, key, token)).catch(
      () => {},
    );
  }
}
