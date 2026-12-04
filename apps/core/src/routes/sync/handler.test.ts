import { type Context, Hono } from "hono";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { NetworkScope } from "@/lib/db/network-scope";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";

const {
  acquireLock,
  captureCheckIn,
  flush,
  networkPrisma,
  pending,
  releaseLock,
  sharedTransaction,
} = vi.hoisted(() => ({
  acquireLock: vi.fn(),
  captureCheckIn: vi.fn((..._args: unknown[]) => "check-in-id"),
  flush: vi.fn(async () => true),
  networkPrisma: vi.fn(),
  pending: [] as Promise<unknown>[],
  releaseLock: vi.fn(async (..._args: unknown[]) => true),
  sharedTransaction: vi.fn(),
}));

vi.mock("@sentry/node", () => ({ captureCheckIn, flush }));
vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((work: Promise<unknown>) => {
    pending.push(work);
  }),
}));
vi.mock("@/config/env", () => ({
  getEnv: () => ({
    CRON_SECRET: "secret",
    LOCK_TIMEOUT: 300_000,
    LOCK_TIMEOUT_BUFFER: 10_000,
  }),
}));
vi.mock("@/services/sync-lock.service", () => ({
  syncLockService: { acquireLock, releaseLock },
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { $transaction: sharedTransaction },
  networkPrisma,
}));

import {
  handleSyncRequest,
  type NetworkSyncRunContext,
  type SyncRequestOptions,
  type SyncRunContext,
} from "./handler";

/** A cron Vercel runs every ten minutes (`vercel.json`). */
const PATH = "/sync/cmo-production";

async function run(
  operation: Parameters<typeof handleSyncRequest>[2],
  options?: SyncRequestOptions,
  path = PATH,
): Promise<Response> {
  const app = new Hono();
  app.get(path, (c) => handleSyncRequest(c, "lock-key", operation, options));
  const response = await app.request(`http://localhost${path}`, {
    headers: { Authorization: "Bearer secret" },
  });
  await Promise.all(pending.splice(0));
  return response;
}

type CheckIn = { monitorSlug: string; status: string };

/** The end status of each monitor's check-ins, by monitor. */
const finished = (monitorSlug = "lock-key") =>
  captureCheckIn.mock.calls
    .map(([checkIn]) => checkIn as CheckIn)
    .filter(
      (checkIn) =>
        checkIn.monitorSlug === monitorSlug && checkIn.status !== "in_progress",
    )
    .map((checkIn) => checkIn.status);

describe("cron monitors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    acquireLock.mockResolvedValue({ key: "lock-key", ownerToken: "owner" });
  });

  it("checks a run in with its vercel.json schedule, then ok, and flushes", async () => {
    await run(async () => undefined);

    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: "lock-key", status: "in_progress" },
      expect.objectContaining({
        schedule: { type: "crontab", value: "*/10 * * * *" },
        failureIssueThreshold: 3,
        maxRuntime: 6,
      }),
    );
    expect(captureCheckIn).toHaveBeenNthCalledWith(2, {
      checkInId: "check-in-id",
      monitorSlug: "lock-key",
      status: "ok",
      duration: expect.any(Number),
    });
    expect(flush).toHaveBeenCalled();
  });

  it("fails the check-in of a sync that threw", async () => {
    expectCoreLog("error", "A scheduled sync failed");
    await run(async () => {
      throw new Error("boom");
    });
    expect(finished()).toEqual(["error"]);
  });

  it("counts an opted-in run with no work on its idle monitor, after N runs", async () => {
    await run(async ({ reportWork }) => reportWork({ done: 0 }), {
      idleRunsAlert: 6,
    });
    expect(finished()).toEqual(["ok"]);
    expect(finished("lock-key-idle")).toEqual(["error"]);
    const idleCheckIn = captureCheckIn.mock.calls.find(
      ([checkIn]) => (checkIn as CheckIn).monitorSlug === "lock-key-idle",
    );
    expect(idleCheckIn?.[1]).toMatchObject({ failureIssueThreshold: 6 });

    captureCheckIn.mockClear();
    await run(async ({ reportWork }) => reportWork({ done: 4 }), {
      idleRunsAlert: 6,
    });
    expect(finished()).toEqual(["ok"]);
    expect(finished("lock-key-idle")).toEqual(["ok"]);
  });

  it("fails a run whose five claimed jobs all failed, and never reads it as idle or healthy", async () => {
    await run(async ({ reportWork }) => reportWork({ done: 0, failed: 5 }), {
      idleRunsAlert: 60,
    });
    expect(finished()).toEqual(["error"]);
    expect(finished("lock-key-idle")).toEqual(["ok"]);
  });

  it("keeps a run with some work done healthy beside a failed item", async () => {
    await run(async ({ reportWork }) => reportWork({ done: 3, failed: 1 }));
    expect(finished()).toEqual(["ok"]);
  });

  it("does not watch idleness of a sync that did not opt in", async () => {
    await run(async ({ reportWork }) => reportWork({ done: 0 }));
    expect(finished()).toEqual(["ok"]);
    expect(finished("lock-key-idle")).toEqual([]);
  });

  it("tells the monitor a cron is alive when the last run still holds the lock", async () => {
    acquireLock.mockRejectedValue(new Error("LOCK_IS_LOCKED"));
    const response = await run(async () => undefined);
    expect(response.status).toBe(409);
    expect(captureCheckIn.mock.calls).toEqual([
      [{ monitorSlug: "lock-key", status: "ok" }],
    ]);
    // Flushed under waitUntil, so the 409 cannot freeze it unsent.
    expect(flush).toHaveBeenCalledOnce();
  });

  describe("an opted-in cron's idle monitor across ticks", () => {
    const N = 3;
    /** Sentry's view: a tick without a check-in is missed, errors in a row open an issue. */
    const idleMonitor = () => {
      const statuses = finished("lock-key-idle");
      let streak = 0;
      let longest = 0;
      for (const status of statuses) {
        streak = status === "error" ? streak + 1 : 0;
        longest = Math.max(longest, streak);
      }
      return { checkIns: statuses.length, alerts: longest >= N };
    };

    it("checks in on ticks that threw, without counting them as idle", async () => {
      expectCoreLog("error", "A scheduled sync failed", 2 * N);
      for (let tick = 0; tick < 2 * N; tick++)
        await run(
          async () => {
            throw new Error("boom");
          },
          { idleRunsAlert: N },
        );
      expect(idleMonitor()).toEqual({ checkIns: 2 * N, alerts: false });
    });

    it("checks in on ticks that overlapped the last run, without counting them as idle", async () => {
      acquireLock.mockRejectedValue(new Error("LOCK_IS_LOCKED"));
      for (let tick = 0; tick < 2 * N; tick++)
        await run(async () => undefined, { idleRunsAlert: N });
      expect(idleMonitor()).toEqual({ checkIns: 2 * N, alerts: false });
      expect(finished()).toEqual(Array(2 * N).fill("ok"));
    });

    it("still alerts after N observed runs with no work", async () => {
      for (let tick = 0; tick < N; tick++)
        await run(async ({ reportWork }) => reportWork({ done: 0 }), {
          idleRunsAlert: N,
        });
      expect(idleMonitor()).toEqual({ checkIns: N, alerts: true });
    });
  });

  it("has no monitor for a path Vercel does not schedule", async () => {
    await run(async () => undefined, undefined, "/sync/not-scheduled");
    expect(captureCheckIn).not.toHaveBeenCalled();
  });
});

const AUTHORIZED = { headers: { Authorization: "Bearer secret" } };

/** One cron route; an error its handler throws becomes the 500 body. */
function request(
  cron: (c: Context) => Promise<Response>,
  init: RequestInit = AUTHORIZED,
) {
  const app = new Hono();
  app.onError((error, c) => c.text(error.message, 500));
  app.get("/", cron);
  return app.request("http://localhost/", init);
}

/** Waits for the work the handler handed to `waitUntil`. */
function deferredWork() {
  return Promise.all(pending.splice(0));
}

describe("handleSyncRequest with a Network", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    acquireLock.mockResolvedValue({ key: "lock-key", ownerToken: "owner" });
  });

  it("hands the work the scope of the Network the cron declared", async () => {
    const work = vi.fn(async (_context: NetworkSyncRunContext) => {});

    const response = await request((c) =>
      handleSyncRequest(c, "lock-key", work, { network: "mainnet" }),
    );
    await deferredWork();

    expect(response.status).toBe(200);
    expect(work.mock.lastCall?.[0].scope.network).toBe("mainnet");
  });

  it("hands the work no scope when the cron declared no Network", async () => {
    const work = vi.fn(async (_context: SyncRunContext) => {});

    await request((c) => handleSyncRequest(c, "lock-key", work));
    await deferredWork();

    expect(work).toHaveBeenCalledTimes(1);
    expect(work.mock.lastCall?.[0]).not.toHaveProperty("scope");
  });

  it("keeps the run's monitor and work report for a cron with a Network", async () => {
    const app = new Hono();
    app.get(PATH, (c) =>
      handleSyncRequest(
        c,
        "lock-key",
        async ({ reportWork }) => reportWork({ done: 0, failed: 2 }),
        { network: "mainnet" },
      ),
    );

    await app.request(`http://localhost${PATH}`, AUTHORIZED);
    await deferredWork();

    expect(finished()).toEqual(["error"]);
    expect(finished("lock-key-idle")).toEqual([]);
  });

  // Preprod is off in a unit run, so creating its scope throws: where the
  // handler creates the scope shows in what a Preprod cron answers.
  it("checks the secret before it creates the scope", async () => {
    const response = await request(
      (c) =>
        handleSyncRequest(c, "lock-key", async () => {}, {
          network: "preprod",
        }),
      {},
    );

    expect(response.status).toBe(401);
  });

  it("skips Preprod before it takes the lock", async () => {
    const work = vi.fn();

    const response = await request((c) =>
      handleSyncRequest(c, "lock-key", work, { network: "preprod" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      message: "Sync skipped",
      reason: "off",
    });
    expect(acquireLock).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  });

  it("lets the deferred work use the scope after the response, and opens no client or transaction for it", async () => {
    const client = { $transaction: vi.fn() };
    networkPrisma.mockReturnValue(client);
    let respond = () => {};
    const responded = new Promise<void>((resolve) => {
      respond = resolve;
    });
    const read = vi.fn();
    const work = async (context: NetworkSyncRunContext) => {
      await responded;
      read(context.scope.networkDb);
    };

    const response = await request((c) =>
      handleSyncRequest(c, "lock-key", work, { network: "mainnet" }),
    );

    try {
      expect(response.status).toBe(200);
      expect(networkPrisma).not.toHaveBeenCalled();
    } finally {
      respond();
    }
    await deferredWork();
    expect(read).toHaveBeenCalledExactlyOnceWith(client);
    expect(client.$transaction).not.toHaveBeenCalled();
    expect(sharedTransaction).not.toHaveBeenCalled();
  });
});

/**
 * Never called: `tsc` checks it. Each `@ts-expect-error` is a use that must
 * not compile, so a cron that declares no Network is handed no scope.
 */
export function _noScopeWithoutTheNetworkOption(c: Context) {
  const takesScope = (_scope: NetworkScope) => {};

  void handleSyncRequest(
    c,
    "lock-key",
    async (context) => takesScope(context.scope),
    { network: "mainnet" },
  );
  void handleSyncRequest(
    c,
    "lock-key",
    async (context) => takesScope(context.scope),
    { network: "mainnet", errorDetail: "cause" },
  );
  const networkIdleMonitor = { network: "preprod", idleRunsAlert: 3 } as const;
  // @ts-expect-error Network crons have no idle monitor
  void handleSyncRequest(c, "lock-key", async () => {}, networkIdleMonitor);

  void handleSyncRequest(c, "lock-key", async (context) => {
    // @ts-expect-error no options, no scope
    void context.scope;
  });
  void handleSyncRequest(
    c,
    "lock-key",
    async (context) => {
      // @ts-expect-error `errorDetail` declares no Network
      void context.scope;
    },
    { errorDetail: "cause" },
  );
  const runContext = {} as SyncRunContext;
  // @ts-expect-error the run context of a cron without a Network has no scope
  void runContext.scope;
  void handleSyncRequest(c, "lock-key", async () => {}, {
    // @ts-expect-error a Network is one of the known ones
    network: "testnet",
  });

  // The same Network outside the call: a variable and a spread are not
  // checked for extra properties, so the plain options must refuse them.
  const wrongNetwork = { errorDetail: "cause", network: "testnet" } as const;
  // @ts-expect-error a variable that carries an unknown Network
  void handleSyncRequest(c, "lock-key", async () => {}, wrongNetwork);
  // @ts-expect-error ... and its spread
  void handleSyncRequest(c, "lock-key", async () => {}, { ...wrongNetwork });
  // @ts-expect-error plain options cannot hide an unknown Network
  const widenedWrong: SyncRequestOptions = wrongNetwork;
  // @ts-expect-error ... nor a known one, which would run without its scope
  const widened: SyncRequestOptions = { network: "mainnet" };
  void [widenedWrong, widened];
}

describe("a cron's second step", () => {
  let order: string[];
  const second = vi.fn<(context: SyncRunContext) => Promise<void>>();
  const next = { lockKey: "next-key", enabled: () => true, operation: second };

  beforeEach(() => {
    vi.clearAllMocks();
    order = [];
    acquireLock.mockImplementation(async (key: string) => {
      order.push(`acquire ${key}`);
      return { key, ownerToken: `owner of ${key}` };
    });
    releaseLock.mockImplementation(async (key) => {
      order.push(`release ${key}`);
      return true;
    });
    second.mockImplementation(async () => {
      order.push("second");
    });
  });

  /** Each step's run outcomes, from its own run event. */
  const outcomes = (lockKey: string) =>
    coreLogEvents()
      .map((event) => event.sync as { lockKey?: string; outcome?: string })
      .filter((sync) => sync?.lockKey === lockKey && sync.outcome)
      .map((sync) => sync.outcome);

  it("starts after the first step has released its lock and sent its run event, under its own lock", async () => {
    let firstRunsAtSecond: unknown;
    second.mockImplementation(async () => {
      order.push("second");
      firstRunsAtSecond = outcomes("lock-key");
    });

    const response = await run(async () => void order.push("first"), { next });

    expect(response.status).toBe(200);
    expect(order).toEqual([
      "acquire lock-key",
      "first",
      "release lock-key",
      "acquire next-key",
      "second",
      "release next-key",
    ]);
    expect(firstRunsAtSecond).toEqual(["completed"]);
    expect(outcomes("next-key")).toEqual(["completed"]);
    expect(finished()).toEqual(["ok"]);
    expect(finished("next-key")).toEqual(["ok"]);
  });

  it("does not run, and takes no lock, while it is not enabled", async () => {
    await run(async () => undefined, {
      next: { ...next, enabled: () => false },
    });

    expect(order).toEqual(["acquire lock-key", "release lock-key"]);
    expect(second).not.toHaveBeenCalled();
  });

  it("does not run when the first step's lock is held", async () => {
    acquireLock.mockRejectedValue(new Error("LOCK_IS_LOCKED"));

    const response = await run(async () => undefined, { next });

    expect(response.status).toBe(409);
    expect(acquireLock).toHaveBeenCalledExactlyOnceWith("lock-key");
    expect(second).not.toHaveBeenCalled();
  });

  it("does not run while another run holds its lock, and tells its monitor the cron is alive", async () => {
    acquireLock.mockImplementation(async (key: string) => {
      if (key === "next-key") throw new Error("LOCK_IS_LOCKED");
      return { key, ownerToken: "owner" };
    });

    const response = await run(async () => undefined, { next });

    expect(response.status).toBe(200);
    expect(second).not.toHaveBeenCalled();
    expect(order).toEqual(["release lock-key"]);
    expect(outcomes("lock-key")).toEqual(["completed"]);
    expect(outcomes("next-key")).toEqual([]);
    expect(finished("next-key")).toEqual(["ok"]);
  });

  it("keeps the first step's run completed when the second step throws", async () => {
    expectCoreLog("error", "A scheduled sync failed");
    second.mockRejectedValue(new Error("boom"));

    await run(async () => undefined, { next });

    expect(outcomes("lock-key")).toEqual(["completed"]);
    expect(outcomes("next-key")).toEqual(["failed"]);
    expect(finished()).toEqual(["ok"]);
    expect(finished("next-key")).toEqual(["error"]);
    expect(order.at(-1)).toBe("release next-key");
  });

  it("is asked to stop when the invocation's time is up, with the first step's run completed", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    expectCoreLog(
      "warn",
      "A scheduled sync reached its deadline and was asked to stop",
    );
    let signal: AbortSignal | undefined;
    second.mockImplementation(async ({ abortSignal }) => {
      signal = abortSignal;
      await new Promise((resolve) =>
        abortSignal.addEventListener("abort", resolve),
      );
    });
    const app = new Hono();
    app.get(PATH, (c) =>
      handleSyncRequest(
        c,
        "lock-key",
        // The first step uses 100 of the invocation's 290 seconds.
        async () => void vi.setSystemTime(Date.now() + 100_000),
        { next },
      ),
    );

    await app.request(`http://localhost${PATH}`, {
      headers: { Authorization: "Bearer secret" },
    });
    await vi.advanceTimersByTimeAsync(189_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await Promise.all(pending.splice(0));

    expect(outcomes("lock-key")).toEqual(["completed"]);
    expect(outcomes("next-key")).toEqual(["cancelled"]);
  });

  it("does not start with less than a second of the invocation left", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());

    await run(async () => void vi.setSystemTime(Date.now() + 289_500), {
      next,
    });

    expect(order).toEqual(["acquire lock-key", "release lock-key"]);
    expect(second).not.toHaveBeenCalled();
  });
});
