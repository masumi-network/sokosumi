/**
 * Ticket 54, slice 15e: what CMO, the rhythms reader and the evals send to
 * the schedule tables on today's layout, each site driven once through its
 * real caller: a Project's time zone (on the pool and inside a shared
 * transaction), a schedule turn's rhythm key, CMO's overview, the monthly
 * rhythm's read, CMO's production read and the sync that points Cuso's
 * rhythms at his runner, the dream's watermark, an eval lane's reset, the
 * Cuso case's reset, a Cuso rhythm turn, the schedule cases' seeds, the
 * owner benchmark's world, checks and run reads. With
 * CMO_SCHEDULE_STATEMENTS_OUT set, every statement sent during a call is
 * written there with its bound values, one JSON file per call, so two
 * checkouts' outputs compare with `diff -r`. Ids become their order of first
 * appearance and times `<time>`; the application's clock is fixed. Imports
 * only what `origin/main` has, so the same file runs on both.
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
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { expectCoreLog } from "@/test/core-log";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";

/** Every schedule table named for raw SQL, through a scope or directly. */
const named = vi.hoisted(() => [] as string[]);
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

vi.mock("@sokosumi/database/sql-tables", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@sokosumi/database/sql-tables")>();
  return {
    ...actual,
    netTable: (...args: Parameters<typeof actual.netTable>) => {
      named.push(args[1]);
      return actual.netTable(...args);
    },
  };
});
vi.mock("@/lib/db/network-scope", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/db/network-scope")>();
  return {
    ...actual,
    createNetworkScope: (network: "mainnet") => {
      const scope = actual.createNetworkScope(network);
      return Object.assign(Object.create(scope), {
        networkTable: (table: Parameters<typeof scope.networkTable>[0]) => {
          named.push(table);
          return scope.networkTable(table);
        },
      });
    },
  };
});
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
  process.env.DATABASE_URL?.startsWith("postgres") &&
  !onSplitLayout;
const OUT = process.env.CMO_SCHEDULE_STATEMENTS_OUT;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const DAY = 24 * 60 * 60 * 1_000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TIME =
  /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g;

/**
 * The statements as canonical units: a transaction (BEGIN to COMMIT or
 * ROLLBACK on one connection) in the order sent, every other statement on
 * its own. Relation loads outside a transaction run side by side, so the
 * units are sorted by their text and values, ids masked, before ids are
 * numbered by first appearance.
 */
function canonical(recorder: ReturnType<typeof recordStatements>) {
  type Statement = { text: string; values: unknown[] };
  const units: Statement[][] = [];
  const open = new Map<unknown, Statement[]>();
  recorder.texts.forEach((text, index) => {
    const statement = { text, values: recorder.statements[index] ?? [] };
    const client = recorder.clients[index];
    if (/^\s*BEGIN\b/i.test(text)) {
      const unit = [statement];
      open.set(client, unit);
      units.push(unit);
      return;
    }
    const unit = open.get(client);
    if (!unit) {
      units.push([statement]);
      return;
    }
    unit.push(statement);
    if (/^\s*(COMMIT|ROLLBACK)\b/i.test(text)) open.delete(client);
  });
  const json = (value: unknown) =>
    JSON.stringify(
      value,
      (_, item) => (typeof item === "bigint" ? `${item}n` : item),
      2,
    ).replace(TIME, "<time>");
  const key = (unit: Statement[]) => json(unit).replace(UUID, "<id>");
  const sorted = [...units].sort((a, b) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0,
  );
  const ids = new Map<string, string>();
  return json(sorted).replace(UUID, (id) => {
    const lower = id.toLowerCase();
    if (!ids.has(lower)) ids.set(lower, `<id ${ids.size + 1}>`);
    return ids.get(lower) as string;
  });
}

/**
 * Runs `run`, writing every statement it sent to OUT; returns what it
 * returned or threw. Unless `guard` is false, no schedule table may be named
 * for raw SQL: today's layout sends none for these sites.
 */
async function recorded<T>(
  name: string,
  run: () => Promise<T>,
  { guard = true } = {},
): Promise<{ value?: T; error?: unknown }> {
  const recorder = recordStatements();
  named.length = 0;
  let outcome: { value?: T; error?: unknown };
  try {
    outcome = { value: await run() };
  } catch (error) {
    outcome = { error };
  } finally {
    recorder.restore();
  }
  if (OUT) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `${name}.json`), `${canonical(recorder)}\n`);
  }
  if (guard) {
    expect(
      named.filter((table) => table.startsWith("soko_bot_schedule")),
    ).toEqual([]);
  }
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
    const rhythms = await prisma.sokoBotSchedule.findMany({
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
  });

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
    const pool = await recorded("1-plan-time-zones-pool", () =>
      planTimeZones(ids),
    );
    expect(pool.error).toBeUndefined();
    expect(pool.value?.has(lane.cusoProjectId)).toBe(true);
    const inTx = await recorded("1-plan-time-zones-tx", () =>
      prisma.$transaction((tx) => planTimeZones(ids, tx)),
    );
    expect(inTx.value).toEqual(pool.value);
    const single = await recorded("1-plan-time-zone", () =>
      planTimeZone(lane.cusoProjectId),
    );
    expect(single.error).toBeUndefined();
    await recorded("1-plan-time-zones-none", () => planTimeZones([]));
  });

  it("row 2: a schedule turn's rhythm key, through Cuso's context", async () => {
    const turn = (scheduleId: string) => ({
      source: "SCHEDULE" as const,
      clientTurnId: `schedule:${scheduleId}:2030-01-07T00:00:00.000Z`,
      message: "",
    });
    const known = await recorded("2-context-schedule-turn", () =>
      loadCmoMarketingContext(lane.cusoBotId, NOW, { turn: turn(dailyId) }),
    );
    expect(known.error).toBeUndefined();
    await recorded("2-context-unknown-schedule", () =>
      loadCmoMarketingContext(lane.cusoBotId, NOW, {
        turn: turn(randomUUID()),
      }),
    );
  });

  it("row 3: CMO's overview reads Cuso's rhythms", async () => {
    const overview = await recorded("3-overview", () =>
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
        (await recorded("4-monthly", () => cmoTurnSawNoCalendar(monthly)))
          .error,
      ).toBeUndefined();
      await recorded("4-daily", () => cmoTurnSawNoCalendar(daily));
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
      const read = await recorded("5-read-production", () =>
        readCmoProduction(cuso, {
          connected: new Set<string>(),
          subscribed: true,
          now: NOW,
        }),
      );
      expect(read.error).toBeUndefined();
      await prisma.sokoBotSchedule.updateMany({
        where: { sokoBotId: lane.cusoBotId, systemKey: { not: null } },
        data: { requestedByUserId: null },
      });
      await recorded("5-sync-production", () =>
        syncCmoProduction(() => true, NOW),
      );
    } finally {
      await prisma.marketingStrategy.delete({ where: { id: approved.id } });
    }
  });

  it("row 6: the dream's watermark reads the last completed dreaming run", async () => {
    const dreamingSchedule = await prisma.sokoBotSchedule.findFirstOrThrow({
      where: { sokoBotId: lane.sokoBotId, systemKey: "dreaming" },
      select: { id: true },
    });
    await prisma.sokoBotScheduleRun.create({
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
    const packet = await recorded("6-dreaming", () =>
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
    const custom = await prisma.sokoBotSchedule.createManyAndReturn({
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
    await recorded("7-reset-lane", () => resetEvalLaneForSokoBot(lane));
    expect(
      await prisma.sokoBotSchedule.count({
        where: { sokoBotId: lane.sokoBotId, systemKey: null },
      }),
    ).toBe(0);
    expect(
      await prisma.sokoBotSchedule.count({
        where: { sokoBotId: lane.sokoBotId, systemKey: { not: null } },
      }),
    ).toBeGreaterThanOrEqual(8);
    await prisma.sokoBotSchedule.create({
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
    await recorded("7-point-cuso", () => prepareCmoPlan(lane));
    expect(
      await prisma.sokoBotSchedule.count({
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
      await recorded("7-cuso-rhythm-turn", () =>
        startCusoRhythmTurn(lane, "cmo-daily-run", NOW),
      );
    } finally {
      started.mockRestore();
    }
  });

  it("row 8: the schedule cases' seeds, the journey world, its checks and its run reads", async () => {
    await recorded("8-schedules-case", () =>
      prepareSchedulesCase(lane, SCHEDULES_SCENARIO.id),
    );
    const world = await recorded("8-journey-world", () =>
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
    await recorded("8-schedule-check", () =>
      outcomeCheck(
        { kind: "schedule", label: "A schedule", count: 1 },
        context,
      ),
    );
    await recorded("8-seeded-check", () =>
      outcomeCheck(
        { kind: "seededSchedulesUntouched", label: "Untouched" },
        context,
      ),
    );
    const schedule = await prisma.sokoBotSchedule.findFirstOrThrow({
      where: { sokoBotId: lane.sokoBotId, systemKey: null },
      select: { id: true },
    });
    const run = await prisma.sokoBotScheduleRun.create({
      data: {
        scheduleId: schedule.id,
        scheduledFor: new Date(NOW.getTime() - DAY),
        status: "PENDING",
        attempt: 1,
        prompt: "Check in.",
      },
    });
    const memo = { scheduleRun: [schedule.id, run.id] };
    await recorded("8-claimed-run-state", () =>
      claimedRunState(memo, lane.sokoBotId),
    );
    await recorded("8-claimed-run-check", () => claimedRunCheck(memo));
    await recorded("8-foreground-turn", () =>
      foregroundTurnId(
        { steps: [{ kind: "schedule_fires" }] } as never,
        { index: 0, turnIds: [] } as never,
        { memo } as never,
      ),
    );
  });
});
