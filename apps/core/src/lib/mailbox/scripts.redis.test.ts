import Redis from "ioredis";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { countOnce, countUnitsOnce } from "@/lib/cuso-email/redis";
import {
  deleteMailboxCaches,
  listCacheKey,
  MAILBOX_CACHED_PAGES,
  MAILBOX_LIST_FOLDERS,
  type MailboxList,
  writeCachedThread,
} from "./cache";
import { withReplyLock } from "./reply-draft";

/**
 * The Lua scripts against a real Redis, which no fake reproduces:
 * `REDIS_TEST_URL=redis://127.0.0.1:<port> pnpm exec vitest run <this file>`.
 * Use a throwaway server; each test flushes its database 1. The other Redis
 * suites run at the same time on database 0.
 */
const url = process.env.REDIS_TEST_URL;
const LISTS = Object.keys(MAILBOX_LIST_FOLDERS) as MailboxList[];
const redis = url ? new Redis(url, { db: 1 }) : null;

vi.mock("@/lib/redis", () => ({ getRedisRateLimitClient: () => redis }));

describe.skipIf(!redis)("Mailbox Redis scripts against Redis", () => {
  beforeAll(async () => {
    if (await redis?.dbsize())
      throw new Error("REDIS_TEST_URL has data in database 1: not flushing it");
  });
  beforeEach(async () => {
    await redis?.flushdb();
  });
  afterAll(async () => {
    await redis?.flushdb();
    redis?.disconnect();
  });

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
      for (const list of LISTS)
        await redis?.set(listCacheKey(mailbox, list), "list");
      await writeCachedThread(mailbox, "thread", {});
    }
    await deleteMailboxCaches("mb");
    const left = (await redis?.keys("*")) ?? [];
    expect(left).toHaveLength(LISTS.length + 2);
    expect(left.every((key) => key.includes("other"))).toBe(true);
  });

  it("keeps the newest threads within the page limit, also under concurrent writes", async () => {
    await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        writeCachedThread("mb", `thread-${index}`, { index }),
      ),
    );
    expect(await redis?.keys("mailbox-thread:v6:mb:*")).toHaveLength(
      MAILBOX_CACHED_PAGES - 1 - LISTS.length,
    );
    // A refreshed thread becomes the newest and survives the next evictions.
    await writeCachedThread("mb", "thread-29", { index: 29 });
    for (
      let index = 30;
      index < 30 + MAILBOX_CACHED_PAGES - 1 - LISTS.length - 1;
      index += 1
    )
      await writeCachedThread("mb", `thread-${index}`, { index });
    expect(await redis?.exists("mailbox-thread:v6:mb:thread-29")).toBe(1);
    expect(await redis?.keys("mailbox-thread:v6:mb:*")).toHaveLength(
      MAILBOX_CACHED_PAGES - 1 - LISTS.length,
    );
    expect(await redis?.zcard("mailbox-thread-index:v4:mb")).toBe(
      MAILBOX_CACHED_PAGES - 1 - LISTS.length,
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
