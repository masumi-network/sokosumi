import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { coreLogEvents } from "@/test/core-log";

import mountGetTrendRadarSync, { TREND_RADAR_SYNC_LOCK_KEY } from "./get";

const ensureGlobalPool = vi.hoisted(() => vi.fn());
const pollDue = vi.hoisted(() => vi.fn());
const seedUnseeded = vi.hoisted(() => vi.fn());
const reportWork = vi.hoisted(() => vi.fn());
const seen = vi.hoisted(() => ({ lockKey: "", errorDetail: "" }));

vi.mock("@/services/trend-global-pool.service", () => ({
  ensureGlobalTrendSeedPool: ensureGlobalPool,
}));
vi.mock("@/services/trend-ingestion.service", () => ({
  pollDueTrendAccounts: pollDue,
}));

vi.mock("@/services/trend-watchlist.service", () => ({
  seedUnseededCmoTrendWatchlists: seedUnseeded,
}));

vi.mock("../handler.js", () => ({
  handleSyncRequest: async (
    c: { json: (body: unknown) => Response },
    lockKey: string,
    operation: (context: {
      abortSignal: AbortSignal;
      deadlineMs: number;
      msRemaining: () => number;
      shouldContinue: () => boolean;
      log: import("../handler.js").SyncRunContext["log"];
      reportWork: import("../handler.js").SyncRunContext["reportWork"];
    }) => Promise<void>,
    options?: { errorDetail?: string },
  ) => {
    const { createCoreLogger } = await import("@/lib/evlog");
    const log = createCoreLogger({ operation: "cron_sync" });
    seen.lockKey = lockKey;
    seen.errorDetail = options?.errorDetail ?? "";
    await operation({
      abortSignal: new AbortController().signal,
      deadlineMs: Date.now() + 60_000,
      msRemaining: () => 60_000,
      shouldContinue: () => true,
      log,
      reportWork,
    });
    log.emit();
    return c.json({ ok: true });
  },
}));

describe("GET /sync/trend-radar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seen.lockKey = "";
    seen.errorDetail = "";
    ensureGlobalPool.mockResolvedValue({
      seededAccounts: 0,
      linkedSeeds: 0,
      totalSeeds: 40,
    });
    seedUnseeded.mockResolvedValue({
      checked: 2,
      seededProjects: 1,
      accountsAdded: 6,
    });
    pollDue.mockResolvedValue({
      claimed: 5,
      polled: 2,
      postsUpserted: 24,
      breakoutsDetected: 3,
      transcriptsFetched: 2,
      patternsExtracted: 2,
      extractionErrors: 0,
      skippedNotConfigured: 0,
      skippedCircuitOpen: 0,
      markedNotFound: 0,
      markedPrivate: 0,
      paused: 2,
      failed: 1,
    });
  });

  it("polls due trend accounts under the trend-radar sync lock with safe error detail and reportWork", async () => {
    const app = new Hono();
    mountGetTrendRadarSync(app);
    const response = await app.request("http://localhost/trend-radar");

    expect(response.status).toBe(200);
    expect(seen.lockKey).toBe(TREND_RADAR_SYNC_LOCK_KEY);
    expect(seen.lockKey).toBe("trend-radar-sync");
    expect(seen.errorDetail).toBe("safe-fields");
    expect(ensureGlobalPool).toHaveBeenCalledOnce();
    expect(seedUnseeded).toHaveBeenCalledOnce();
    expect(seedUnseeded).toHaveBeenCalledWith({
      shouldContinue: expect.any(Function),
    });
    expect(seedUnseeded.mock.invocationCallOrder[0]).toBeLessThan(
      pollDue.mock.invocationCallOrder[0] ?? 0,
    );
    expect(pollDue).toHaveBeenCalledOnce();
    expect(pollDue).toHaveBeenCalledWith({
      shouldContinue: expect.any(Function),
    });
    const passedOptions = pollDue.mock.calls[0]?.[0];
    expect(passedOptions?.shouldContinue?.()).toBe(true);
    expect(reportWork).toHaveBeenCalledExactlyOnceWith({
      done: 2,
      failed: 3,
    });
    expect(coreLogEvents()).toEqual([
      expect.objectContaining({
        operation: "cron_sync",
        result: expect.objectContaining({
          claimed: 5,
          polled: 2,
          breakoutsDetected: 3,
          patternsExtracted: 2,
        }),
      }),
    ]);
  });
});
