import Redis from "ioredis";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { countOnce, countUnitsOnce } from "@/lib/cuso-email/redis";
import {
  deleteMailboxCaches,
  MAILBOX_CACHED_PAGES,
  sentListCacheKey,
  threadListCacheKey,
  viewListCacheKey,
  writeCachedThread,
} from "./cache";
import { withReplyLock } from "./reply-draft";

/**
 * The Lua scripts against a real Redis, which no fake reproduces:
 * `MAILBOX_REDIS_TEST_URL=redis://127.0.0.1:<port> pnpm exec vitest run <this file>`.
 * Use a throwaway server; each test flushes it.
 */
const url = process.env.MAILBOX_REDIS_TEST_URL;
const redis = url ? new Redis(url) : null;

vi.mock("@/lib/redis", () => ({ getRedisRateLimitClient: () => redis }));

describe.skipIf(!redis)("Mailbox Redis scripts against Redis", () => {
  beforeEach(async () => {
    await redis?.flushdb();
  });
  afterAll(() => redis?.disconnect());

  it("stores no key for concurrent uses over the cap", async () => {
    const counts = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        countOnce({
          key: "cap",
          windowSeconds: 60,
          once: `email-${index}`,
          cap: 2,
        }),
      ),
    );
    expect(counts.filter((count) => count <= 2)).toHaveLength(2);
    expect(await redis?.get("cap")).toBe("2");
    expect(await redis?.keys("cap:once:*")).toHaveLength(2);
    const admitted = counts.findIndex((count) => count <= 2);
    await expect(
      countOnce({
        key: "cap",
        windowSeconds: 60,
        once: `email-${admitted}`,
        cap: 2,
      }),
    ).resolves.toBe(counts[admitted]);
  });

  it("counts an email's recipients all or none, and a retry only for more", async () => {
    const count = (once: string, units: number) =>
      countUnitsOnce({ key: "cap", windowSeconds: 60, once, cap: 10, units });
    expect(await count("a", 6)).toBe(true);
    expect(await count("b", 5)).toBe(false);
    expect(await redis?.get("cap")).toBe("6");
    expect(await count("a", 6)).toBe(true);
    expect(await count("a", 2)).toBe(true);
    expect(await redis?.get("cap")).toBe("6");
    expect(await count("a", 8)).toBe(true);
    expect(await redis?.get("cap")).toBe("8");
    // Concurrent emails cannot share the two that are left.
    const both = await Promise.all([count("c", 2), count("d", 2)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await redis?.ttl("cap")).toBeGreaterThan(0);
  });

  it("deletes a closed Mailbox's cached mail and no other's", async () => {
    for (const mailbox of ["mb", "other"]) {
      await redis?.set(threadListCacheKey(mailbox), "list");
      await redis?.set(sentListCacheKey(mailbox), "list");
      await redis?.set(viewListCacheKey(mailbox), "list");
      await writeCachedThread(mailbox, "thread", {});
    }
    await deleteMailboxCaches("mb");
    const left = (await redis?.keys("*")) ?? [];
    expect(left).toHaveLength(5);
    expect(left.every((key) => key.includes("other"))).toBe(true);
  });

  it("keeps the newest threads within the page limit, also under concurrent writes", async () => {
    await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        writeCachedThread("mb", `thread-${index}`, { index }),
      ),
    );
    expect(await redis?.keys("mailbox-thread:v5:mb:*")).toHaveLength(
      MAILBOX_CACHED_PAGES - 3,
    );
    // A refreshed thread becomes the newest and survives the next evictions.
    await writeCachedThread("mb", "thread-29", { index: 29 });
    for (let index = 30; index < 30 + MAILBOX_CACHED_PAGES - 4; index += 1)
      await writeCachedThread("mb", `thread-${index}`, { index });
    expect(await redis?.exists("mailbox-thread:v5:mb:thread-29")).toBe(1);
    expect(await redis?.keys("mailbox-thread:v5:mb:*")).toHaveLength(
      MAILBOX_CACHED_PAGES - 3,
    );
    expect(await redis?.zcard("mailbox-thread-index:v4:mb")).toBe(
      MAILBOX_CACHED_PAGES - 3,
    );
  });

  it("lets one reply of a person run at a time, and frees only its own lock", async () => {
    const draft = { mailboxId: "mb", userId: "u", draftId: "d" };
    const key = "mailbox-reply-lock:mb:u";
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        withReplyLock(draft, () => new Promise((run) => setTimeout(run, 50))),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await redis?.exists(key)).toBe(0);
    // Its own lock lapsed and another reply holds the key now.
    await withReplyLock(draft, async () => redis?.set(key, "other"));
    expect(await redis?.get(key)).toBe("other");
  });
});
