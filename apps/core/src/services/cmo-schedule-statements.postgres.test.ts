/**
 * Drive CMO and eval schedule callers against their real database. PostgreSQL
 * plans each distinct statement: qualification on public, Mainnet/shared ownership
 * on split, allowing
 * harmless reads and statement reordering without preserving an old recording.
 *
 * Private sites are driven through the exported caller named beside each
 * call: `keepCmoRhythmsWithRunner` through `syncCmoProduction`,
 * `pointCusoAt` through `prepareCmoPlan`, `seedWorkspaceSchedules` and
 * `clearWorkspaceSchedules` through `prepareJourneyWorld`,
 * `scheduleCheck` and `seededSchedulesCheck` through `outcomeCheck`,
 * `claimScheduleRun` through `claimedRunState`. `fireSchedule` and
 * `ownerSchedule` run only when a journey step fires a schedule, which needs
 * a model run; no exported caller reaches them here.
 */
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { jsonInput } from "@/helpers/prisma-json";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { expectCoreLog } from "@/test/core-log";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";

// Ticket 54: ensureEvalLanes reuses eval lane 1 when an earlier file made it
// in this worker's database, so this file's outcome depended on what ran
// before it. A copy of the migrated template, made before any Core module
// opens a pool, holds no lane: the file makes the lane itself every time.
const laneDatabase = await vi.hoisted(async () => {
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (
    process.env.RUN_DATABASE_INTEGRATION_TESTS !== "true" ||
    !source?.startsWith("postgres")
  )
    return undefined;
  const { copyPostgresTestDatabase } = await import(
    "@/test/postgres-database-copy"
  );
  const copy = await copyPostgresTestDatabase(source, "eval_lane_test");
  vi.stubEnv("DATABASE_URL", copy.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
  return copy;
});
const pools = vi.hoisted(() => [] as Pool[]);
vi.mock("@vercel/functions", async (load) => {
  const actual = await load<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: vi.fn(),
    attachDatabasePool: (pool: Pool) => {
      pools.push(pool);
      actual.attachDatabasePool(pool);
    },
  };
});

afterAll(async () => {
  try {
    await Promise.all(pools.map((pool) => pool.end()));
  } finally {
    vi.unstubAllEnvs();
    await laneDatabase?.drop();
  }
});

vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
vi.mock("@vercel/blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/blob")>()),
  del: vi.fn(async () => undefined),
}));
vi.mock("@/lib/drive-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/drive-blob")>()),
  driveDel: vi.fn(async () => undefined),
}));
// The sync's background steps reach outside; the schedule sites do not.
vi.mock("@/services/cmo-brand-media.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-brand-media.service")
  >()),
  scheduleMissingCmoBrandIndex: vi.fn(async () => false),
}));
vi.mock("@/services/cmo-site-pages.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-site-pages.service")
  >()),
  scheduleCmoSitePages: vi.fn(async () => undefined),
}));
vi.mock("@/services/cmo-industry.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-industry.service")>()),
  scheduleCmoIndustry: vi.fn(async () => undefined),
}));

import { loadCmoMarketingContext } from "@/services/cmo-context.service";
import { findCusoForBot } from "@/services/cmo-cuso.service";
import { getCmoOverview } from "@/services/cmo-overview.service";
import {
  readCmoProduction,
  syncCmoProduction,
} from "@/services/cmo-production.service";
import { cmoTurnSawNoCalendar } from "@/services/cmo-strategy.service";
import { startCusoRhythmTurn } from "@/services/evals/eval-cmo-rhythm";
import {
  changeRequestPlan,
  prepareCmoPlan,
} from "@/services/evals/eval-cmo-runner";
import {
  type EvalLaneRecord,
  ensureEvalLanes,
  resetEvalLaneForSokoBot,
} from "@/services/evals/eval-lanes.service";
import {
  prepareSchedulesCase,
  SCHEDULES_SCENARIO,
} from "@/services/evals/eval-schedules";
import {
  type CheckContext,
  outcomeCheck,
} from "@/services/evals/ownerbench/journey-checks";
import {
  claimedRunCheck,
  claimedRunState,
  foregroundTurnId,
} from "@/services/evals/ownerbench/journey-runner";
import { prepareJourneyWorld } from "@/services/evals/ownerbench/journey-world";
import { OWNER_JOURNEYS } from "@/services/evals/ownerbench/journeys";
import {
  planTimeZone,
  planTimeZones,
} from "@/services/marketing-strategy.service";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import { dreaming } from "@/services/soko-bot-rhythms.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const inspectStatements = networkStatementInspector();
const scheduleDb = () => createNetworkScope("mainnet").networkDb;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const DAY = 24 * 60 * 60 * 1_000;

/** Record the caller, then check only relation ownership. */
async function recorded<T>(
  run: () => Promise<T>,
): Promise<{ value?: T; error?: unknown }> {
  const recorder = recordStatements();
  let outcome: { value?: T; error?: unknown };
  try {
    outcome = { value: await run() };
  } catch (error) {
    outcome = { error };
  } finally {
    recorder.restore();
  }
  // Public checks qualification; split additionally forbids every Preprod relation.
  await inspectStatements(recorder, "mainnet");
  return outcome;
}

describe.skipIf(!enabled)("CMO's and the evals' schedule statements", () => {
  let lane: EvalLaneRecord;
  let dailyId: string;
  let monthlyId: string;

  beforeAll(async () => {
    const [first] = await ensureEvalLanes(1);
    if (!first) throw new Error("Missing eval lane");
    lane = first;
    const rhythms = await scheduleDb().sokoBotSchedule.findMany({
      where: { sokoBotId: lane.cusoBotId, systemKey: { not: null } },
      select: { id: true, systemKey: true },
    });
    const idOf = (key: string) => {
      const found = rhythms.find((rhythm) => rhythm.systemKey === key);
      if (!found) throw new Error(`The lane's Cuso has no ${key} rhythm`);
      return found.id;
    };
    dailyId = idOf("cmo-daily-run");
    monthlyId = idOf("cmo-monthly-strategy");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await prisma.$disconnect();
  });

  it("row 1: a Project's time zone, on the pool, in a shared transaction and singly", async () => {
    const ids = [
      lane.cusoProjectId,
      lane.world.marketingProjectId,
      randomUUID(),
    ];
    const pool = await recorded(() => planTimeZones(ids));
    expect(pool.error).toBeUndefined();
    expect(pool.value?.has(lane.cusoProjectId)).toBe(true);
    const inTx = await recorded(() =>
      prisma.$transaction((tx) => planTimeZones(ids, tx)),
    );
    expect(inTx.value).toEqual(pool.value);
    const single = await recorded(() => planTimeZone(lane.cusoProjectId));
    expect(single.error).toBeUndefined();
    await recorded(() => planTimeZones([]));
  });

  it("row 2: a schedule turn's rhythm key, through Cuso's context", async () => {
    const turn = (scheduleId: string) => ({
      source: "SCHEDULE" as const,
      clientTurnId: `schedule:${scheduleId}:2030-01-07T00:00:00.000Z`,
      message: "",
    });
    const known = await recorded(() =>
      loadCmoMarketingContext(lane.cusoBotId, NOW, { turn: turn(dailyId) }),
    );
    expect(known.error).toBeUndefined();
    await recorded(() =>
      loadCmoMarketingContext(lane.cusoBotId, NOW, {
        turn: turn(randomUUID()),
      }),
    );
  });

  it("row 3: CMO's overview reads Cuso's rhythms", async () => {
    const overview = await recorded(() =>
      getCmoOverview(
        { userId: lane.userId, projectId: lane.cusoProjectId },
        NOW,
      ),
    );
    expect(overview.error).toBeUndefined();
  });

  it("row 4: whether a turn is the monthly rhythm", async () => {
    const turn = async (scheduleId: string) =>
      (
        await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: lane.cusoBotId,
            requestedByUserId: lane.userId,
            workspaceId: lane.workspaceId,
            source: "SCHEDULE",
            status: "COMPLETED",
            versionId: "cmo-v23",
            clientTurnId: `schedule:${scheduleId}:2030-01-07T00:00:00.000Z`,
            userMessage: "Rhythm",
            capabilityNames: [],
            deadlineAt: new Date(NOW.getTime() + DAY),
          },
        })
      ).id;
    const monthly = await turn(monthlyId);
    const daily = await turn(dailyId);
    try {
      expect(
        (await recorded(() => cmoTurnSawNoCalendar(monthly))).error,
      ).toBeUndefined();
      await recorded(() => cmoTurnSawNoCalendar(daily));
    } finally {
      await prisma.sokoBotTurn.deleteMany({
        where: { id: { in: [monthly, daily] } },
      });
    }
  });

  it("row 5: CMO's production reads the zone and points the rhythms at the runner", async () => {
    // The sync's month-finish step fails on this fixture's database before
    // and after the cut alike; the step is not a schedule site.
    expectCoreLog("warn", "A CMO production sync step failed", 1);
    const approved = await prisma.marketingStrategy.create({
      data: {
        projectId: lane.cusoProjectId,
        plan: jsonInput({ ...changeRequestPlan(NOW), calendar: [] }),
        approvedAt: NOW,
        authorSokoBotId: lane.cusoBotId,
      },
    });
    try {
      const cuso = await findCusoForBot(lane.cusoBotId);
      if (!cuso) throw new Error("The lane has no Cuso");
      const read = await recorded(() =>
        readCmoProduction(cuso, {
          connected: new Set<string>(),
          subscribed: true,
          now: NOW,
        }),
      );
      expect(read.error).toBeUndefined();
      await scheduleDb().sokoBotSchedule.updateMany({
        where: { sokoBotId: lane.cusoBotId, systemKey: { not: null } },
        data: { requestedByUserId: null },
      });
      await recorded(() => syncCmoProduction(() => true, NOW));
    } finally {
      await prisma.marketingStrategy.delete({ where: { id: approved.id } });
    }
  });

  it("row 6: the dream's watermark reads the last completed dreaming run", async () => {
    const dreamingSchedule =
      await scheduleDb().sokoBotSchedule.findFirstOrThrow({
        where: { sokoBotId: lane.sokoBotId, systemKey: "dreaming" },
        select: { id: true },
      });
    await scheduleDb().sokoBotScheduleRun.create({
      data: {
        scheduleId: dreamingSchedule.id,
        scheduledFor: new Date(NOW.getTime() - 2 * DAY),
        status: "COMPLETED",
        attempt: 1,
        prompt: "Dream",
        completedAt: new Date(NOW.getTime() - 2 * DAY),
      },
    });
    const bot = await prisma.sokoBot.findUniqueOrThrow({
      where: { id: lane.sokoBotId },
    });
    const packet = await recorded(() =>
      dreaming(
        {
          id: bot.id,
          userId: bot.userId,
          ingestTimezone: bot.ingestTimezone,
        } as never,
        NOW,
      ),
    );
    expect(packet.error).toBeUndefined();
  });

  it("row 7: the lane's resets and Cuso's rhythm turn", async () => {
    const custom = await scheduleDb().sokoBotSchedule.createManyAndReturn({
      data: [lane.sokoBotId, lane.cusoBotId].map((sokoBotId) => ({
        network: "mainnet",
        sokoBotId,
        workspaceId: lane.workspaceId,
        requestedByUserId: lane.userId,
        name: "A custom schedule",
        timezone: "UTC",
        cronExpression: "0 9 * * 1",
        prompt: "Check in.",
        nextRunAt: new Date(NOW.getTime() + DAY),
      })),
      select: { id: true },
    });
    expect(custom).toHaveLength(2);
    await recorded(() => resetEvalLaneForSokoBot(lane));
    expect(
      await scheduleDb().sokoBotSchedule.count({
        where: { sokoBotId: lane.sokoBotId, systemKey: null },
      }),
    ).toBe(0);
    expect(
      await scheduleDb().sokoBotSchedule.count({
        where: { sokoBotId: lane.sokoBotId, systemKey: { not: null } },
      }),
    ).toBeGreaterThanOrEqual(8);
    await scheduleDb().sokoBotSchedule.create({
      data: {
        network: "mainnet",
        sokoBotId: lane.cusoBotId,
        workspaceId: lane.workspaceId,
        requestedByUserId: lane.userId,
        name: "A custom schedule",
        timezone: "UTC",
        cronExpression: "0 9 * * 1",
        prompt: "Check in.",
        nextRunAt: new Date(NOW.getTime() + DAY),
      },
    });
    await recorded(() => prepareCmoPlan(lane));
    expect(
      await scheduleDb().sokoBotSchedule.count({
        where: { sokoBotId: lane.cusoBotId, systemKey: null },
      }),
    ).toBe(0);
    await prisma.marketingStrategy.deleteMany({
      where: { projectId: lane.cusoProjectId },
    });
    const started = vi
      .spyOn(sokoBotControlPlane, "startTurn")
      .mockRejectedValue(new Error("The turn is not started here"));
    try {
      await recorded(() => startCusoRhythmTurn(lane, "cmo-daily-run", NOW));
    } finally {
      started.mockRestore();
    }
  });

  // Row 8 reached 5 s with 10 ms per statement; 20 s gives the fixture headroom.
  it("row 8: the schedule cases' seeds, the journey world, its checks and its run reads", async () => {
    await recorded(() => prepareSchedulesCase(lane, SCHEDULES_SCENARIO.id));
    const world = await recorded(() =>
      prepareJourneyWorld(lane, ["workspace-schedules"]),
    );
    expect(world.error).toBeUndefined();
    const journey = OWNER_JOURNEYS[0];
    if (!journey) throw new Error("No owner journey");
    const context = {
      lane,
      world: world.value,
      journey,
      journeyStartedAt: NOW,
      stepStartedAt: NOW,
      toolCalls: [],
      botId: lane.sokoBotId,
      answer: null,
      memo: {},
    } as unknown as CheckContext;
    await recorded(() =>
      outcomeCheck(
        { kind: "schedule", label: "A schedule", count: 1 },
        context,
      ),
    );
    await recorded(() =>
      outcomeCheck(
        { kind: "seededSchedulesUntouched", label: "Untouched" },
        context,
      ),
    );
    const schedule = await scheduleDb().sokoBotSchedule.findFirstOrThrow({
      where: { sokoBotId: lane.sokoBotId, systemKey: null },
      select: { id: true },
    });
    const run = await scheduleDb().sokoBotScheduleRun.create({
      data: {
        scheduleId: schedule.id,
        scheduledFor: new Date(NOW.getTime() - DAY),
        status: "PENDING",
        attempt: 1,
        prompt: "Check in.",
      },
    });
    const memo = { scheduleRun: [schedule.id, run.id] };
    await recorded(() => claimedRunState(memo, lane.sokoBotId));
    await recorded(() => claimedRunCheck(memo));
    await recorded(() =>
      foregroundTurnId(
        { steps: [{ kind: "schedule_fires" }] } as never,
        { index: 0, turnIds: [] } as never,
        { memo } as never,
      ),
    );
  }, 20_000);
});
