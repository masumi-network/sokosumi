import { beforeEach, describe, expect, it, vi } from "vitest";

import { CusoEmailRetryLater } from "./failure";
import {
  claimDelivery,
  countOnce,
  finishDelivery,
  releaseDelivery,
} from "./redis";

const m = vi.hoisted(() => ({
  store: new Map<string, string>(),
  client: null as null | Record<string, unknown>,
}));

vi.mock("@/lib/redis", () => ({
  getRedisRateLimitClient: () => m.client,
}));

/** Runs the count-once script's steps on the in-memory store. */
function fakeClient(): Record<string, unknown> {
  return {
    status: "ready",
    get: vi.fn(async (key: string) => m.store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, ...args: unknown[]) => {
      if (args.includes("NX") && m.store.has(key)) return null;
      m.store.set(key, value);
      return "OK";
    }),
    del: vi.fn(async (key: string) => (m.store.delete(key) ? 1 : 0)),
    eval: vi.fn(
      async (
        _script: string,
        _keys: number,
        key: string,
        once: string,
        _window: number,
        _done: number,
        cap?: number,
      ) => {
        const seen = m.store.get(once);
        if (seen) return Number(seen);
        if (cap !== undefined && Number(m.store.get(key) ?? 0) >= cap)
          return cap + 1;
        const count = Number(m.store.get(key) ?? 0) + 1;
        m.store.set(key, String(count));
        m.store.set(once, String(count));
        return count;
      },
    ),
  };
}

beforeEach(() => {
  m.store.clear();
  m.client = fakeClient();
});

describe("webhook delivery claims", () => {
  it("claims once, reports running, then done", async () => {
    await expect(claimDelivery("msg_1")).resolves.toBe("claimed");
    await expect(claimDelivery("msg_1")).resolves.toBe("running");
    await finishDelivery("msg_1");
    await expect(claimDelivery("msg_1")).resolves.toBe("done");
  });

  it("lets a released delivery run again", async () => {
    await claimDelivery("msg_1");
    await releaseDelivery("msg_1");
    await expect(claimDelivery("msg_1")).resolves.toBe("claimed");
  });

  it("asks for a retry when Redis is missing or fails", async () => {
    m.client = null;
    await expect(claimDelivery("msg_1")).rejects.toBeInstanceOf(
      CusoEmailRetryLater,
    );
    m.client = {
      ...fakeClient(),
      set: vi.fn(async () => {
        throw new Error("Command timed out");
      }),
    };
    await expect(claimDelivery("msg_1")).rejects.toBeInstanceOf(
      CusoEmailRetryLater,
    );
  });
});

describe("caps counted once", () => {
  it("gives a retry of the same email its first count", async () => {
    const cap = { key: "cap", windowSeconds: 60 };
    await expect(countOnce({ ...cap, once: "email_1" })).resolves.toBe(1);
    await expect(countOnce({ ...cap, once: "email_1" })).resolves.toBe(1);
    await expect(countOnce({ ...cap, once: "email_2" })).resolves.toBe(2);
  });

  it("stores nothing for a use over the cap, however many arrive", async () => {
    const cap = { key: "cap", windowSeconds: 60, cap: 2 };
    for (let index = 1; index <= 50; index += 1)
      await countOnce({ ...cap, once: `email_${index}` });
    expect(m.store.get("cap")).toBe("2");
    expect(m.store.size).toBe(3);
    await expect(countOnce({ ...cap, once: "email_9" })).resolves.toBe(3);
    await expect(countOnce({ ...cap, once: "email_1" })).resolves.toBe(1);
  });
});
