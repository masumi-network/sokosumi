/**
 * Ticket 54, slice 15a: a scheduled turn's settlement end to end, on both
 * layouts. The turn's debit, its end and its schedule run's end commit or
 * roll back together, and the run and its schedule change as the run's
 * outcome says: a completed run counts and may meet its stop rule, a failed
 * run counts against its schedule unless the platform failed it, and a run
 * whose compare-and-set loses is left as it is. On the split layout every
 * statement names Mainnet's schedule tables, a Preprod-tagged turn's too.
 */

import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import {
  configureSqlTables,
  sharedTable,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import type { IndexedRuntimeEvent, SokoBotRuntime } from "@sokosumi/soko-bot";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { jsonInput } from "@/helpers/prisma-json";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  attenuateForChildWork,
  mintTurnOwnerAuthority,
} from "@/lib/soko-bot/owner-authority";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";

// Settlement publishes over Ably; the test env has no real key.
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
const background = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (work: Promise<unknown>) => {
    background.push(work);
  },
}));
vi.mock("@/lib/soko-bot/route-outcome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soko-bot/route-outcome")>()),
  logSokoBotRouteOutcome: async () => undefined,
}));
/** Armed by a case: runs inside the settlement's transaction, before the run's end. */
const beforeRunEnd = vi.hoisted(() => ({
  run: undefined as
    | ((tx: Prisma.TransactionClient) => Promise<void>)
    | undefined,
}));
vi.mock("./soko-bot-delivery.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./soko-bot-delivery.service")>();
  return {
    ...actual,
    enqueueSokoBotDelivery: async (
      ...args: Parameters<typeof actual.enqueueSokoBotDelivery>
    ) => {
      const run = beforeRunEnd.run;
      beforeRunEnd.run = undefined;
      await run?.(args[0]);
      return actual.enqueueSokoBotDelivery(...args);
    },
    deliverSokoBotTurnOutbox: async () => undefined,
  };
});
/** Armed by a case: the settlement fails after the run's end, inside its transaction. */
const failAfterRunEnd = vi.hoisted(() => ({ armed: false }));
vi.mock("./soko-bot-schedule.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./soko-bot-schedule.service")>();
  return {
    ...actual,
    isPlatformTurnFailure: (
      ...args: Parameters<typeof actual.isPlatformTurnFailure>
    ) => {
      if (failAfterRunEnd.armed) {
        failAfterRunEnd.armed = false;
        throw new Error("The settlement failed after the run's end");
      }
      return actual.isPlatformTurnFailure(...args);
    },
  };
});

import { storedColumn } from "@/test/stored-column";
import { SokoBotControlPlane } from "./soko-bot-control-plane.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const mainnet = createNetworkScope("mainnet");
const HOUR = 60 * 60 * 1_000;
const TURN_LEASE = "turn-lease";
const RUN_LEASE = "run-lease";
const SESSION = "session-1";

/** The runtime has nothing after the cursor: the turn settles on what is stored. */
function storedEventsRuntime(): SokoBotRuntime {
  return {
    createSession: async () => {
      throw new Error("not used");
    },
    streamEvents: async function* (): AsyncIterable<IndexedRuntimeEvent> {},
    cancelTurn: async () => undefined,
    resetSession: async () => undefined,
    inspectSession: async () => ({
      healthy: true,
      runtimeVersion: "test",
      sessionStatus: "waiting",
    }),
  };
}

describe.skipIf(!enabled)("a scheduled turn's settlement", () => {
  let userId: string;
  let workspaceId: string;
  let botId: string;
  let turnId: string;
  let scheduleId: string;
  let runId: string;

  async function seed(
    turn: Partial<Prisma.SokoBotTurnUncheckedCreateInput> = {},
    schedule: Partial<Prisma.SokoBotScheduleUncheckedCreateInput> = {},
  ) {
    userId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        name: "Schedule owner",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
    const grant = await mainnet.networkDb.transaction.create({
      data: { userId, amount: 100_000n * 10_000_000_000n },
    });
    await mainnet.networkDb.creditBucket.create({
      data: { userId, amount: grant.amount, sourceTransactionId: grant.id },
    });
    botId = (await prisma.sokoBot.create({ data: { userId, workspaceId } })).id;
    turnId = (
      await prisma.sokoBotTurn.create({
        data: {
          network: "mainnet",
          sokoBotId: botId,
          requestedByUserId: userId,
          workspaceId,
          source: "SCHEDULE",
          status: "RUNNING",
          clientTurnId: randomUUID(),
          userMessage: "Check in.",
          capabilityNames: [],
          eveSessionId: SESSION,
          eveTurnId: "eve-turn-1",
          leaseToken: TURN_LEASE,
          leaseExpiresAt: new Date(Date.now() + HOUR),
          deadlineAt: new Date(Date.now() + HOUR),
          startedAt: new Date(),
          costUsdMicros: 1_000_000n,
          contextSnapshot: {
            create: {
              generatedAt: new Date(),
              schemaVersion: 1,
              hash: "fixture",
              packet: {
                trigger: { askedBy: { kind: "OWNER" } },
                memory: { version: 0 },
              },
              byteSize: 0,
              tokenEstimate: 0,
              counts: {},
              omissions: {},
            },
          },
          ...turn,
        },
      })
    ).id;
    scheduleId = (
      await mainnet.networkDb.sokoBotSchedule.create({
        data: {
          sokoBotId: botId,
          requestedByUserId: userId,
          workspaceId,
          name: "Hourly check",
          timezone: "UTC",
          cronExpression: "0 * * * *",
          prompt: "Check in.",
          nextRunAt: new Date(Date.now() + HOUR),
          consecutiveFailures: 2,
          completedRuns: 4,
          ...schedule,
        },
      })
    ).id;
    runId = (
      await mainnet.networkDb.sokoBotScheduleRun.create({
        data: {
          scheduleId,
          scheduledFor: new Date(Date.now() - HOUR),
          status: "RUNNING",
          attempt: 1,
          leaseToken: RUN_LEASE,
          prompt: "Check in.",
          turnId,
        },
      })
    ).id;
  }

  /** What a drain that died after persisting these events left behind. */
  async function persisted(events: { type: string; code?: string }[]) {
    await prisma.sokoBotEvent.createMany({
      data: events.map(({ type, code }, index) => ({
        turnId,
        eveEventId: `evt_${randomUUID()}`,
        eveStartIndex: index,
        sequence: index,
        type,
        summary: code ?? type,
        ...(type.endsWith(".failed")
          ? { payload: { code: code ?? "unknown" } }
          : {}),
        providerAt: new Date(),
      })),
    });
    await prisma.sokoBotTurn.update({
      where: { id: turnId },
      data: { eveStreamIndex: events.length - 1 },
    });
  }

  async function reconcile() {
    await new SokoBotControlPlane(storedEventsRuntime()).reconcileTurn(
      turnId,
      new AbortController().signal,
      TURN_LEASE,
    );
  }

  async function state() {
    const [turn, run, schedule, debits] = await Promise.all([
      prisma.sokoBotTurn.findUniqueOrThrow({
        where: { id: turnId },
        select: { status: true, errorKind: true, leaseToken: true },
      }),
      mainnet.networkDb.sokoBotScheduleRun.findUniqueOrThrow({
        where: { id: runId },
        select: {
          status: true,
          attempt: true,
          leaseToken: true,
          errorKind: true,
          completedAt: true,
        },
      }),
      mainnet.networkDb.sokoBotSchedule.findUniqueOrThrow({
        where: { id: scheduleId },
        select: {
          enabled: true,
          consecutiveFailures: true,
          completedRuns: true,
        },
      }),
      mainnet.networkDb.transaction.count({
        where: { userId, amount: { lt: 0n } },
      }),
    ]);
    return { turn, run, schedule, debits };
  }

  beforeEach(() => {
    beforeRunEnd.run = undefined;
    failAfterRunEnd.armed = false;
  });

  afterEach(async () => {
    while (background.length > 0)
      await Promise.allSettled(background.splice(0));
    vi.restoreAllMocks();
    await mainnet.networkDb.sokoBotSchedule.deleteMany({
      where: { workspaceId },
    });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("row 5: a completed run counts, resets the failures and charges the turn", async () => {
    await seed();
    await persisted([{ type: "turn.completed" }, { type: "session.waiting" }]);

    await reconcile();

    expect(await state()).toMatchObject({
      turn: { status: "COMPLETED", leaseToken: null },
      run: { status: "COMPLETED", leaseToken: null, errorKind: null },
      schedule: { enabled: true, consecutiveFailures: 0, completedRuns: 5 },
      debits: 1,
    });
  });

  it("row 5: a completed run that meets its stop rule switches the schedule off and fences only unstarted runs", async () => {
    await seed({}, { completedRuns: 2 });
    const rootTurnId = randomUUID();
    await mainnet.networkDb.sokoBotSchedule.update({
      where: { id: scheduleId },
      data: {
        authority: jsonInput(
          attenuateForChildWork(
            mintTurnOwnerAuthority({
              turn: {
                id: rootTurnId,
                sokoBotId: botId,
                workspaceId,
                versionId: null,
                source: "CHAT",
                parentTurnId: null,
                chainDepth: 0,
                askedByUserId: userId,
                requestedByUserId: userId,
              },
              actingUserId: userId,
              askedByKind: "OWNER",
              targetScope: { kind: "workspace" },
            }),
            "schedule",
            {
              versionId: null,
              scheduleId,
              scheduleEdit: {
                kind: "owner_chat",
                actorUserId: userId,
                sokoBotId: botId,
                workspaceId,
                turnId: rootTurnId,
                source: "CHAT",
                parentTurnId: null,
                chainDepth: 0,
                askedByKind: "OWNER",
              },
              stopRule: { mode: "ends_after_runs", maxRuns: 3 },
            },
          ),
        ),
      },
    });
    const otherTurnId = (
      await prisma.sokoBotTurn.create({
        data: {
          network: "mainnet",
          sokoBotId: botId,
          requestedByUserId: userId,
          workspaceId,
          source: "SCHEDULE",
          status: "FAILED",
          clientTurnId: randomUUID(),
          userMessage: "Check in.",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + HOUR),
        },
      })
    ).id;
    const [unstarted, started] = await Promise.all(
      [null, otherTurnId].map((boundTurnId, index) =>
        mainnet.networkDb.sokoBotScheduleRun.create({
          data: {
            scheduleId,
            scheduledFor: new Date(Date.now() + (index + 1) * HOUR),
            status: "PENDING",
            prompt: "Check in.",
            turnId: boundTurnId,
          },
        }),
      ),
    );
    await persisted([{ type: "turn.completed" }, { type: "session.waiting" }]);

    await reconcile();

    expect(await state()).toMatchObject({
      turn: { status: "COMPLETED" },
      run: { status: "COMPLETED" },
      schedule: { enabled: false, consecutiveFailures: 0, completedRuns: 3 },
      debits: 1,
    });
    const runs = await mainnet.networkDb.sokoBotScheduleRun.findMany({
      where: { id: { in: [unstarted.id, started.id] } },
      select: { id: true, status: true, errorKind: true },
    });
    expect(runs).toEqual(
      expect.arrayContaining([
        {
          id: unstarted.id,
          status: "DEAD_LETTER",
          errorKind: "schedule_stop_rule_met",
        },
        { id: started.id, status: "PENDING", errorKind: null },
      ]),
    );
  });

  it("row 6: a run the turn failed counts against its schedule", async () => {
    await seed();
    await persisted([{ type: "session.failed", code: "provider_down" }]);

    await reconcile();

    expect(await state()).toMatchObject({
      turn: { status: "FAILED", errorKind: "provider_down" },
      run: { status: "FAILED", errorKind: "provider_down", leaseToken: null },
      schedule: { enabled: true, consecutiveFailures: 3, completedRuns: 4 },
      debits: 1,
    });
    // A turn with no response contract stores a JSON null, not SQL NULL.
    expect(
      await storedColumn(
        sharedTable("soko_bot_turn"),
        "responseContract",
        turnId,
      ),
    ).toBe("null");
  });

  it("row 7: a run the platform failed leaves its schedule alone", async () => {
    await seed();

    expect(
      await new SokoBotControlPlane(storedEventsRuntime()).expireTurn(
        turnId,
        TURN_LEASE,
      ),
    ).toBe(true);

    expect(await state()).toMatchObject({
      turn: { status: "FAILED", errorKind: "turn_deadline_exceeded" },
      run: {
        status: "FAILED",
        errorKind: "turn_deadline_exceeded",
        leaseToken: null,
      },
      schedule: { consecutiveFailures: 2, completedRuns: 4 },
      debits: 1,
    });
  });

  it("row 8: a run whose compare-and-set loses is left as it is, and the turn still settles", async () => {
    await seed();
    beforeRunEnd.run = async (tx) => {
      await tx.$executeRaw`
        UPDATE ${mainnet.networkTable("soko_bot_schedule_run")}
        SET "attempt" = "attempt" + 1 WHERE "id" = ${runId}::uuid
      `;
    };
    await persisted([{ type: "session.failed", code: "provider_down" }]);

    await reconcile();

    expect(await state()).toMatchObject({
      turn: { status: "FAILED", errorKind: "provider_down" },
      run: {
        status: "RUNNING",
        attempt: 2,
        leaseToken: RUN_LEASE,
        completedAt: null,
      },
      schedule: { consecutiveFailures: 2, completedRuns: 4 },
      debits: 1,
    });
  });

  it("row 9: a failure after the run's end rolls back the debit, the turn's end and the run's end together", async () => {
    await seed();
    const settledBefore = await state();
    failAfterRunEnd.armed = true;

    await expect(
      new SokoBotControlPlane(storedEventsRuntime()).expireTurn(
        turnId,
        TURN_LEASE,
      ),
    ).rejects.toThrow("The settlement failed after the run's end");

    expect(failAfterRunEnd.armed).toBe(false);
    expect(await state()).toEqual(settledBefore);
    expect(settledBefore).toMatchObject({
      turn: { status: "RUNNING" },
      run: { status: "RUNNING", leaseToken: RUN_LEASE },
      debits: 0,
    });
  });

  it.skipIf(!onSplitLayout)(
    "row 10: a Preprod-tagged turn settles its run in Mainnet's table and sends nothing to Preprod's",
    async () => {
      onTestFinished(
        configureSqlTables({
          ...sqlTableLayoutFromEnv(process.env),
          preprodOn: true,
        }),
      );
      const env = await import("@/config/env");
      vi.spyOn(env, "getEnv").mockReturnValue({
        ...env.getEnv(),
        NETWORK_PREPROD_ENABLED: true,
      });
      await seed({ network: "preprod" });
      const preprod = createNetworkScope("preprod");
      const preprodSchedule = await preprod.networkDb.sokoBotSchedule.create({
        data: {
          sokoBotId: botId,
          requestedByUserId: userId,
          workspaceId,
          network: "preprod",
          name: "Preprod follow-up",
          timezone: "UTC",
          cronExpression: "0 * * * *",
          prompt: "Check in.",
          nextRunAt: new Date(Date.now() + HOUR),
        },
      });
      const preprodRun = await preprod.networkDb.sokoBotScheduleRun.create({
        data: {
          scheduleId: preprodSchedule.id,
          scheduledFor: new Date(Date.now() - HOUR),
          status: "RUNNING",
          attempt: 1,
          leaseToken: RUN_LEASE,
          prompt: "Check in.",
          turnId,
        },
      });

      const recorder = recordStatements();
      let settled: boolean;
      try {
        settled = await new SokoBotControlPlane(
          storedEventsRuntime(),
        ).finishStaleTurn(turnId);
      } finally {
        recorder.restore();
      }

      expect(settled).toBe(true);
      expect(
        recorder.texts.filter((text) =>
          text.includes('"preprod"."soko_bot_schedule'),
        ),
      ).toEqual([]);
      expect(
        recorder.texts.some((text) =>
          text.includes('"mainnet"."soko_bot_schedule_run"'),
        ),
      ).toBe(true);
      expect(await state()).toMatchObject({
        turn: { status: "FAILED" },
        run: { status: "FAILED", leaseToken: null },
        schedule: { consecutiveFailures: 2, completedRuns: 4 },
        debits: 0,
      });
      expect(
        await preprod.networkDb.sokoBotScheduleRun.findUniqueOrThrow({
          where: { id: preprodRun.id },
          select: { status: true, leaseToken: true, updatedAt: true },
        }),
      ).toEqual({
        status: "RUNNING",
        leaseToken: RUN_LEASE,
        updatedAt: preprodRun.updatedAt,
      });
    },
  );
});
