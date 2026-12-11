/**
 * Ticket 54, slice 15c: a tick and a purge work on one Network's schedule
 * tables, the ones of the scope they are given. With Preprod on, one
 * schedule due in each Network: Mainnet's tick claims only Mainnet's and
 * sends no statement naming Preprod's schedule tables; Preprod's tick claims
 * only Preprod's and, before the turn's start, names none of Mainnet's. The
 * purge with each scope removes only its own Network's spent schedules.
 * Split layout only. A Preprod occurrence's real start (refused at cut a's
 * Mainnet bind: a turn's start binds its schedule run in Mainnet's tables) is pinned in `soko-bot-schedule-resume`.
 */
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import type { NetworkScope } from "@/lib/db/network-scope";
import { expectCoreLog } from "@/test/core-log";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";

vi.mock("@/lib/network", async (original) => {
  const network = await original<typeof import("@/lib/network")>();
  return {
    ...network,
    isPreprodOn: () => true,
    requireNetworkOn: network.requireNetwork,
  };
});
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
/** Armed by a case: the settlement's stop-rule step throws, once. */
const fault = vi.hoisted(() => ({ afterRunEnd: false }));
vi.mock("./soko-bot-schedule.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./soko-bot-schedule.service")>();
  return {
    ...actual,
    recordCompletedScheduleRun: async (
      ...args: Parameters<typeof actual.recordCompletedScheduleRun>
    ) => {
      if (fault.afterRunEnd) {
        fault.afterRunEnd = false;
        throw new Error("Fault after the run's end");
      }
      return actual.recordCompletedScheduleRun(...args);
    },
  };
});
vi.mock("@/services/soko-bot-proactive.service", async (original) => ({
  ...(await original<object>()),
  proactiveGate: async () => ({ ok: true, usedToday: 0, limit: 1_000 }),
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  onSplitLayout;
const HOUR = 60 * 60 * 1_000;
const NETWORKS = ["mainnet", "preprod"] as const;
const inspect = networkStatementInspector();
type Network = (typeof NETWORKS)[number];

describe.skipIf(!enabled)("the schedule cron on one Network", () => {
  let prisma: typeof import("@/lib/db/prisma").default;
  let createNetworkScope: typeof import("@/lib/db/network-scope").createNetworkScope;
  let control: typeof import("@/helpers/preprod-control");
  let cron: typeof import("./soko-bot-schedules-sync.service").sokoBotSchedulesSyncService;
  let controlPlane: typeof import("./soko-bot-control-plane.service").sokoBotControlPlane;
  let purge: typeof import("./soko-bot-schedule.service").purgeSokoBotSchedules;
  let finishStaleSchedule: typeof import("@/lib/soko-bot/schedule-resume").finishStaleSchedule;
  let retentionMs: number;

  beforeAll(async () => {
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
    ({ default: prisma } = await import("@/lib/db/prisma"));
    ({ createNetworkScope } = await import("@/lib/db/network-scope"));
    control = await import("@/helpers/preprod-control");
    ({ sokoBotSchedulesSyncService: cron } = await import(
      "./soko-bot-schedules-sync.service"
    ));
    ({ sokoBotControlPlane: controlPlane } = await import(
      "./soko-bot-control-plane.service"
    ));
    ({
      purgeSokoBotSchedules: purge,
      SOKO_BOT_SCHEDULE_RETENTION_MS: retentionMs,
    } = await import("./soko-bot-schedule.service"));
    ({ finishStaleSchedule } = await import("@/lib/soko-bot/schedule-resume"));
  }, 60_000);

  afterAll(() => vi.unstubAllEnvs());

  /** Preprod open at generation 7, as before the test afterwards. */
  async function openPreprod() {
    const keys = [control.PREPROD_PAUSE_KEY, control.PREPROD_GENERATION_KEY];
    const before = await prisma.syncMetadata.findMany({
      where: { key: { in: keys } },
    });
    onTestFinished(async () => {
      await prisma.syncMetadata.deleteMany({ where: { key: { in: keys } } });
      await prisma.syncMetadata.createMany({ data: before });
    });
    for (const [key, cursorId] of [
      [control.PREPROD_PAUSE_KEY, "open"],
      [control.PREPROD_GENERATION_KEY, "7"],
    ] as const) {
      await prisma.syncMetadata.upsert({
        where: { key },
        create: { key, cursorId, lastSyncedAt: new Date() },
        update: { cursorId },
      });
    }
  }

  /**
   * One person, Workspace and bot with a one-time follow-up in `network`'s
   * table: Preprod's on a Preprod Job, as a Preprod turn writes it.
   */
  async function seed(
    network: Network,
    schedule: {
      nextRunAt: Date;
      enabled?: boolean;
      lastRunAt?: Date;
      runOnce?: boolean;
    },
  ) {
    const userId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        email: `${userId}@example.test`,
        name: "Cron Network owner",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const workspaceId = (await prisma.workspace.create({ data: { userId } }))
      .id;
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId, proactiveDailyLimit: 100 },
      })
    ).id;
    const db = createNetworkScope(network).networkDb;
    let job: { jobId: string; agentId: string; pricingId: string } | null =
      null;
    if (network === "preprod") {
      const agent = await db.agent.create({
        data: {
          blockchainIdentifier: randomUUID(),
          name: "Cron Network agent",
          isShown: false,
          lastUptimeCheck: new Date(),
          uptimeCount: 1,
          uptimeCheckCount: 1,
          pricing: { create: { pricingType: "FREE" } },
        },
      });
      const created = await db.job.create({
        data: {
          workspaceId,
          ownerId: userId,
          agentId: agent.id,
          agentJobId: randomUUID(),
          jobType: "FREE",
          name: "Preprod Job",
        },
      });
      job = {
        jobId: created.id,
        agentId: agent.id,
        pricingId: agent.pricingId,
      };
    }
    const row = await db.sokoBotSchedule.create({
      data: {
        sokoBotId: botId,
        workspaceId,
        requestedByUserId: userId,
        name: `${network} follow-up`,
        cronExpression: "0 * * * *",
        timezone: "UTC",
        prompt: "Check the Job.",
        runOnce: true,
        network,
        preprodGeneration: network === "preprod" ? 7 : null,
        jobId: job?.jobId ?? null,
        ...schedule,
        ...(schedule.lastRunAt ? { updatedAt: schedule.lastRunAt } : {}),
      },
    });
    onTestFinished(async () => {
      await db.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
      await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
      if (job) {
        await db.job.delete({ where: { id: job.jobId } });
        await db.agent.delete({ where: { id: job.agentId } });
        await db.agentPricing.delete({ where: { id: job.pricingId } });
      }
      await prisma.sokoBot.deleteMany({ where: { id: botId } });
      await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    });
    return { network, botId, schedule: row, db };
  }
  type Fixture = Awaited<ReturnType<typeof seed>>;

  function state(fixture: Fixture) {
    return Promise.all([
      fixture.db.sokoBotSchedule.findUniqueOrThrow({
        where: { id: fixture.schedule.id },
      }),
      fixture.db.sokoBotScheduleRun.findMany({
        where: { scheduleId: fixture.schedule.id },
      }),
    ]);
  }

  /** The statements a call sent, and how many came before the turn's start. */
  async function recorded<T>(
    run: () => Promise<T>,
    outcome: { status: "FAILED" | "COMPLETED"; throws?: unknown } = {
      status: "FAILED",
    },
  ) {
    const recorder = recordStatements();
    let beforeStart: number | null = null;
    const start = vi
      .spyOn(controlPlane, "startTurn")
      .mockImplementation(async (input) => {
        beforeStart ??= recorder.texts.length;
        if (outcome.throws) throw outcome.throws;
        if (!input.sokoBotId) throw new Error("Expected a scheduled bot");
        const turn = await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: input.sokoBotId,
            workspaceId: input.workspaceId,
            requestedByUserId: input.userId,
            source: "SCHEDULE",
            status: outcome.status,
            errorKind:
              outcome.status === "FAILED" ? "turn_deadline_exceeded" : null,
            clientTurnId: input.clientTurnId,
            userMessage: input.message,
            capabilityNames: [],
            deadlineAt: new Date(),
            network: input.network,
            preprodGeneration: input.expectedPreprodGeneration ?? null,
          },
        });
        return {
          turnId: turn.id,
          sokoBotId: turn.sokoBotId,
          sessionId: "fixture",
          status: outcome.status,
          ...(outcome.status === "FAILED"
            ? { errorKind: "turn_deadline_exceeded" }
            : {}),
          route: "DIRECT_RESPONSE",
          capabilities: [],
          duplicate: true,
        };
      });
    onTestFinished(() => start.mockRestore());
    try {
      const result = await run();
      return {
        result,
        texts: [...recorder.texts],
        recording: {
          texts: [...recorder.texts],
          statements: [...recorder.statements],
          clients: [...recorder.clients],
        },
        beforeStart,
        start,
      };
    } finally {
      recorder.restore();
    }
  }

  const names = (texts: string[], network: Network) =>
    texts.filter((text) => text.includes(`"${network}"."soko_bot_schedule`));

  it.each([
    ["mainnet", "preprod"],
    ["preprod", "mainnet"],
  ] as const)(
    "a %s tick claims its own Network's schedule and leaves %s's",
    async (network, other) => {
      await openPreprod();
      const due = new Date(Date.now() - HOUR);
      const own = await seed(network, { nextRunAt: due });
      const theirs = await seed(other, { nextRunAt: due });
      const before = await state(theirs);
      const tick = await recorded(() =>
        cron.syncDueSchedules(createNetworkScope(network), {
          shouldContinue: () => true,
        }),
      );
      expect(tick.result).toMatchObject({ claimed: 1 });
      expect(tick.start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sokoBotId: own.botId, network }),
      );
      const [ownSchedule, ownRuns] = await state(own);
      expect(ownSchedule).toMatchObject({ enabled: false, lastRunAt: due });
      expect(ownRuns).toEqual([
        expect.objectContaining({ scheduledFor: due, attempt: 1 }),
      ]);
      expect(await state(theirs)).toEqual(before);
      // Mainnet's tick never names Preprod's tables; Preprod's names none
      // of Mainnet's until the turn starts (a turn's start binds its schedule run in Mainnet's tables).
      const claimTexts =
        network === "preprod"
          ? tick.texts.slice(0, tick.beforeStart ?? tick.texts.length)
          : tick.texts;
      expect(names(claimTexts, network).length).toBeGreaterThan(0);
      expect(names(claimTexts, other)).toEqual([]);
    },
  );

  it.each(NETWORKS)(
    "the purge with %s's scope removes only that Network's spent schedules",
    async (network) => {
      const other = network === "mainnet" ? "preprod" : "mainnet";
      const old = new Date(Date.now() - 2 * retentionMs);
      const spent = { nextRunAt: old, enabled: false, lastRunAt: old };
      const own = await seed(network, spent);
      const theirs = await seed(other, spent);
      const before = await state(theirs);
      const purged = await recorded(() => purge(createNetworkScope(network)));
      expect(purged.result.spentOneTime).toBeGreaterThanOrEqual(1);
      expect(
        await own.db.sokoBotSchedule.count({
          where: { id: own.schedule.id },
        }),
      ).toBe(0);
      expect(await state(theirs)).toEqual(before);
      expect(names(purged.texts, other)).toEqual([]);
    },
  );

  it("Mainnet's tick, purge and stop rule reach no Preprod relation while Preprod is open", async () => {
    await openPreprod();
    const due = new Date(Date.now() - HOUR);
    const old = new Date(Date.now() - 2 * retentionMs);
    const own = await seed("mainnet", { nextRunAt: due });
    const preprodDue = await seed("preprod", { nextRunAt: due });
    const preprodSpent = await seed("preprod", {
      nextRunAt: old,
      enabled: false,
      lastRunAt: old,
    });
    const preprodBefore = await Promise.all([
      state(preprodDue),
      state(preprodSpent),
    ]);
    const mainnet = createNetworkScope("mainnet");

    const tick = await recorded(() =>
      cron.syncDueSchedules(mainnet, { shouldContinue: () => true }),
    );
    expect(tick.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sokoBotId: own.botId, network: "mainnet" }),
    );
    await inspect(tick.recording, "mainnet");

    const purged = await recorded(() => purge(mainnet));
    await inspect(purged.recording, "mainnet");

    const { requireScheduledRunMayEnd } = await import(
      "./soko-bot-runtime/schedule-scope"
    );
    const runTurn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: own.botId,
        requestedByUserId: own.schedule.requestedByUserId,
        workspaceId: own.schedule.workspaceId,
        source: "SCHEDULE",
        status: "RUNNING",
        clientTurnId: `schedule:${own.schedule.id}:${randomUUID()}`,
        userMessage: "Check the Job.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + HOUR),
      },
    });
    await own.db.sokoBotScheduleRun.create({
      data: {
        scheduleId: own.schedule.id,
        scheduledFor: new Date(),
        status: "CLAIMED",
        turnId: runTurn.id,
        prompt: "Check the Job.",
      },
    });
    const stop = await recorded(() =>
      requireScheduledRunMayEnd(prisma, runTurn.id, "delete_schedule", {
        scheduleId: own.schedule.id,
      }).catch((error: unknown) => error),
    );
    // Without an authorized stop rule the run may not end its schedule.
    expect(stop.result).toBeInstanceOf(Error);
    expect(String(stop.result)).toMatch(
      /unless its owner authorized a stop rule/,
    );
    await inspect(stop.recording, "mainnet");

    expect(await Promise.all([state(preprodDue), state(preprodSpent)])).toEqual(
      preprodBefore,
    );
  });

  it("C7: a fault after the run's end rolls the run's end back with the settlement", async () => {
    const own = await seed("mainnet", {
      nextRunAt: new Date(Date.now() - HOUR),
    });
    fault.afterRunEnd = true;
    const tick = await recorded(
      () =>
        cron.syncDueSchedules(createNetworkScope("mainnet"), {
          shouldContinue: () => true,
        }),
      { status: "COMPLETED" },
    );
    expect(fault.afterRunEnd).toBe(false);
    // The run still CLAIMED after the rollback, so the failure path ends it.
    expect(tick.result).toMatchObject({ claimed: 1, failed: 1 });
    const [schedule, runs] = await state(own);
    expect(runs).toEqual([
      expect.objectContaining({
        status: "FAILED",
        errorKind: "schedule_failed",
      }),
    ]);
    expect(schedule).toMatchObject({
      completedRuns: 0,
      consecutiveFailures: 1,
    });
  });

  it("C11: a failed start's settlement is one attempt on the Network's client", async () => {
    const own = await seed("mainnet", {
      nextRunAt: new Date(Date.now() - HOUR),
    });
    const real = createNetworkScope("mainnet");
    let attempts = 0;
    /** The callback's first run meets a serialization failure. */
    const conflicting =
      <A extends unknown[], T>(callback: (...args: A) => Promise<T>) =>
      async (...args: A) => {
        attempts += 1;
        if (attempts === 1)
          throw Object.assign(new Error("conflict"), {
            code: "P2034",
          });
        return callback(...args);
      };
    const scope = Object.create(real, {
      netTransactionOnce: {
        value: (
          ...[callback, options]: Parameters<typeof real.netTransactionOnce>
        ) => real.netTransactionOnce(conflicting(callback), options),
      },
      netTransaction: {
        value: (
          ...[callback, message, level]: Parameters<typeof real.netTransaction>
        ) => real.netTransaction(conflicting(callback), message, level),
      },
    }) as typeof real;
    const tick = await recorded(
      () => cron.syncDueSchedules(scope, { shouldContinue: () => true }),
      { status: "FAILED", throws: new Error("Start failed") },
    );
    expect(attempts).toBe(1);
    expect(tick.result).toMatchObject({ claimed: 1, failed: 1 });
    const [, runs] = await state(own);
    expect(runs).toEqual([expect.objectContaining({ status: "CLAIMED" })]);
  });

  /**
   * `scope`, whose first qualifying pick that ends in `order` and finds a row
   * runs `between` before the tick goes on: another tick's work lands between
   * the pick and the claim.
   */
  function pausedAfterPick(
    scope: NetworkScope,
    order: string,
    between: () => Promise<unknown>,
  ): NetworkScope {
    const db = scope.networkDb;
    let paused = false;
    const networkDb = new Proxy(db, {
      get(target, key) {
        if (key !== "$queryRaw") return Reflect.get(target, key);
        return async (...args: Parameters<typeof db.$queryRaw>) => {
          const rows = await db.$queryRaw<unknown[]>(...args);
          const text = (args[0] as TemplateStringsArray).join("?");
          if (!paused && rows.length > 0 && text.includes(order)) {
            paused = true;
            await between();
          }
          return rows;
        };
      },
    });
    return Object.create(scope, {
      networkDb: { value: networkDb },
    }) as NetworkScope;
  }

  /** One pass of the tick's loop over `scheduleId`. */
  function oneTick(scope: NetworkScope, scheduleId: string) {
    let open = true;
    return cron.syncDueSchedules(scope, {
      scheduleId,
      shouldContinue: () => {
        const go = open;
        open = false;
        return go;
      },
    });
  }

  it("a due occurrence another tick claims between the pick and the claim is claimed once, at its selected time", async () => {
    const due = new Date(Date.now() - HOUR);
    const own = await seed("mainnet", { nextRunAt: due, runOnce: false });
    const scope = createNetworkScope("mainnet");
    let other: Awaited<ReturnType<typeof oneTick>> | undefined;
    const paused = pausedAfterPick(
      scope,
      'ORDER BY s."nextRunAt"',
      async () => {
        other = await oneTick(scope, own.schedule.id);
      },
    );
    const tick = await recorded(() => oneTick(paused, own.schedule.id), {
      status: "COMPLETED",
    });
    expect(other).toMatchObject({ claimed: 1, completed: 1 });
    expect(tick.result).toMatchObject({ claimed: 0 });
    expect(tick.start).toHaveBeenCalledOnce();
    const [schedule, runs] = await state(own);
    expect(runs).toEqual([
      expect.objectContaining({ scheduledFor: due, status: "COMPLETED" }),
    ]);
    expect(schedule.completedRuns).toBe(1);
  });

  it.each([
    ["completed by another tick", "completed"],
    ["re-leased by another tick", "re-leased"],
  ] as const)(
    "a recoverable run %s between the pick and the claim is not claimed again",
    async (_label, between) => {
      const own = await seed("mainnet", {
        nextRunAt: new Date(Date.now() + 2 * HOUR),
        runOnce: false,
      });
      const scope = createNetworkScope("mainnet");
      const run = await own.db.sokoBotScheduleRun.create({
        data: {
          scheduleId: own.schedule.id,
          scheduledFor: new Date(Date.now() - HOUR),
          prompt: "Check the Job.",
          status: "CLAIMED",
          attempt: 1,
          leaseToken: "expired holder",
          leaseExpiresAt: new Date(Date.now() - 60_000),
        },
      });
      let other: Awaited<ReturnType<typeof oneTick>> | undefined;
      const paused = pausedAfterPick(
        scope,
        'ORDER BY r."leaseExpiresAt"',
        async () => {
          if (between === "completed") {
            other = await oneTick(scope, own.schedule.id);
            return;
          }
          // What another tick's claim writes: the next attempt, a live lease.
          await own.db.sokoBotScheduleRun.update({
            where: { id: run.id },
            data: {
              attempt: 2,
              leaseToken: "live holder",
              leaseExpiresAt: new Date(Date.now() + HOUR),
            },
          });
        },
      );
      const tick = await recorded(() => oneTick(paused, own.schedule.id), {
        status: "COMPLETED",
      });
      expect(tick.result).toMatchObject({ claimed: 0 });
      const [schedule, runs] = await state(own);
      if (between === "completed") {
        expect(other).toMatchObject({ claimed: 1, completed: 1 });
        expect(tick.start).toHaveBeenCalledOnce();
        expect(runs).toEqual([
          expect.objectContaining({ status: "COMPLETED", attempt: 2 }),
        ]);
        expect(schedule.completedRuns).toBe(1);
      } else {
        expect(tick.start).not.toHaveBeenCalled();
        expect(runs).toEqual([
          expect.objectContaining({
            status: "CLAIMED",
            attempt: 2,
            leaseToken: "live holder",
          }),
        ]);
        expect(schedule.completedRuns).toBe(0);
      }
    },
  );

  it("C12: a stale schedule's finish ends only a run of that schedule", async () => {
    const stale = await seed("mainnet", {
      nextRunAt: new Date(Date.now() + HOUR),
    });
    const other = await seed("mainnet", {
      nextRunAt: new Date(Date.now() + HOUR),
    });
    const run = await other.db.sokoBotScheduleRun.create({
      data: {
        scheduleId: other.schedule.id,
        scheduledFor: other.schedule.nextRunAt,
        status: "CLAIMED",
        attempt: 1,
        leaseToken: "lease-1",
      },
    });
    expectCoreLog("warn", "Disabled a stale Soko Bot schedule");
    await expect(
      finishStaleSchedule(createNetworkScope("mainnet"), stale.schedule, run),
    ).resolves.toBe(false);
    expect(
      await other.db.sokoBotScheduleRun.findUniqueOrThrow({
        where: { id: run.id },
      }),
    ).toEqual(run);
    expect((await state(stale))[0]).toMatchObject({ enabled: false });
  });
});
