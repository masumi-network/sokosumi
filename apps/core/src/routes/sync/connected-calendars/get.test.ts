import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import vercel from "../../../../vercel.json" with { type: "json" };

const { sync } = vi.hoisted(() => ({ sync: vi.fn() }));
let budget: () => number = () => 0;
vi.mock("@/services/connected-calendar-events", () => ({
  connectedCalendarEvents: { sync },
}));
vi.mock("../handler.js", () => ({
  // A sync budget above the function's limit: a 900 s lock less its buffer.
  handleSyncRequest: async (
    _c: unknown,
    _key: string,
    run: (context: unknown) => Promise<void>,
  ) => {
    await run({
      msRemaining: () => budget(),
      log: { set: () => {} },
      reportWork: () => {},
    });
    return new Response("ok");
  },
}));

import mount from "./get";

describe("connected calendar cron budget", () => {
  afterEach(() => vi.useRealTimers());

  async function remainingAfter(syncBudgetMs: number, elapsedMs: number) {
    vi.useFakeTimers();
    const endsAt = Date.now() + syncBudgetMs;
    budget = () => endsAt - Date.now();
    let remaining = Number.NaN;
    sync.mockImplementationOnce(async ({ msRemaining }) => {
      vi.advanceTimersByTime(elapsedMs);
      remaining = msRemaining();
      return { enabled: false };
    });
    const app = new Hono();
    mount(app);
    await app.request("/connected-calendars");
    return remaining;
  }

  it("ends before the function is stopped, however long the lock is", async () => {
    const limit = vercel.functions["api/sync.mjs"].maxDuration * 1000;
    expect(await remainingAfter(875_000, 700_000)).toBe(
      limit - 30_000 - 700_000,
    );
  });

  it("keeps a shorter sync budget", async () => {
    expect(await remainingAfter(275_000, 100_000)).toBe(175_000);
  });
});
