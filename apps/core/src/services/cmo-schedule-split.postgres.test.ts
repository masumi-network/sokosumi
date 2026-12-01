/**
 * Ticket 54, slice 15e, on the split layout with Preprod on: what CMO and
 * the rhythms read and write is Mainnet's schedule table, and the same bot's
 * rows in Preprod's table are never read and never written. A Cuso schedule
 * turn's rhythm key is found (it was null on the split layout while the read
 * went through the shared client), CMO's overview shows Mainnet's next run,
 * the monthly rhythm is told by Mainnet's row, the production sync points
 * Mainnet's rhythms at the runner, and the dream's watermark is Mainnet's
 * last completed run. The bot is the eval lane's Cuso and Soko Bot; the
 * Preprod rows are seeded here with other times and zones.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout } from "@/test/split-layout";

// Before any import: the database module reads the switch once, when it loads.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  if (isSplitLayout(process.env)) vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});
vi.mock("@vercel/blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/blob")>()),
  del: vi.fn(async () => undefined),
}));
vi.mock("@/lib/drive-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/drive-blob")>()),
  driveDel: vi.fn(async () => undefined),
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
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

import { SOKO_BOT_CMO_RHYTHMS } from "@sokosumi/soko-bot";
import { jsonInput } from "@/helpers/prisma-json";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { loadCmoMarketingContext } from "@/services/cmo-context.service";
import { cmoRunnerUserId, findCusoForBot } from "@/services/cmo-cuso.service";
import { getCmoOverview } from "@/services/cmo-overview.service";
import { syncCmoProduction } from "@/services/cmo-production.service";
import { cmoTurnSawNoCalendar } from "@/services/cmo-strategy.service";
import { changeRequestPlan } from "@/services/evals/eval-cmo-runner";
import {
  type EvalLaneRecord,
  ensureEvalLanes,
  resetEvalLaneForSokoBot,
} from "@/services/evals/eval-lanes.service";
import { dreaming } from "@/services/soko-bot-rhythms.service";
import { expectCoreLog } from "@/test/core-log";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres")) &&
  onSplitLayout;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const HOUR = 60 * 60 * 1_000;
const DAY = 24 * HOUR;
const DAILY = "cmo-daily-run";
const MONTHLY = "cmo-monthly-strategy";

describe.runIf(enabled)("CMO and the rhythms read Mainnet's schedules", () => {
  const mainnet = () => createNetworkScope("mainnet").networkDb;
  const preprod = () => createNetworkScope("preprod").networkDb;
  let lane: EvalLaneRecord;
  /** Preprod's rows of the lane's bots, by bot and key. */
  const preprodIds = new Map<string, string>();
  const mainnetId = new Map<string, string>();

  beforeAll(async () => {
    const [first] = await ensureEvalLanes(1);
    if (!first) throw new Error("Missing eval lane");
    lane = first;
    const rhythms = await mainnet().sokoBotSchedule.findMany({
      where: {
        sokoBotId: { in: [lane.cusoBotId, lane.sokoBotId] },
        systemKey: { not: null },
      },
    });
    for (const rhythm of rhythms) {
      mainnetId.set(`${rhythm.sokoBotId}:${rhythm.systemKey}`, rhythm.id);
      const copy = await preprod().sokoBotSchedule.create({
        data: {
          network: "preprod",
          sokoBotId: rhythm.sokoBotId,
          workspaceId: rhythm.workspaceId,
          name: rhythm.name,
          timezone: "Asia/Seoul",
          cronExpression: rhythm.cronExpression,
          prompt: rhythm.prompt,
          systemKey: rhythm.systemKey,
          nextRunAt: new Date(NOW.getTime() + 5 * HOUR),
        },
      });
      preprodIds.set(`${rhythm.sokoBotId}:${rhythm.systemKey}`, copy.id);
    }
    expect(preprodIds.has(`${lane.cusoBotId}:${DAILY}`)).toBe(true);
    await mainnet().sokoBotSchedule.update({
      where: { id: mainnetId.get(`${lane.cusoBotId}:${DAILY}`) },
      data: { nextRunAt: new Date(NOW.getTime() + HOUR), enabled: true },
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterAll(async () => {
    vi.useRealTimers();
    await preprod().sokoBotSchedule.deleteMany({
      where: { id: { in: [...preprodIds.values()] } },
    });
    await prisma.$disconnect();
  });

  const turn = (scheduleId: string) => ({
    source: "SCHEDULE" as const,
    clientTurnId: `schedule:${scheduleId}:2030-01-07T00:00:00.000Z`,
    message: "",
  });

  it("row 2: a Cuso schedule turn's rhythm key is read from Mainnet's table", async () => {
    const daily = await loadCmoMarketingContext(lane.cusoBotId, NOW, {
      turn: turn(mainnetId.get(`${lane.cusoBotId}:${DAILY}`) as string),
    });
    expect((daily?.organizer as { kind: string }).kind).toBe("daily");
    const monthly = await loadCmoMarketingContext(lane.cusoBotId, NOW, {
      turn: turn(mainnetId.get(`${lane.cusoBotId}:${MONTHLY}`) as string),
    });
    expect((monthly?.organizer as { kind: string }).kind).toBe("strategy");
    // Preprod's row of the same bot is not a rhythm Mainnet has.
    const other = await loadCmoMarketingContext(lane.cusoBotId, NOW, {
      turn: turn(preprodIds.get(`${lane.cusoBotId}:${DAILY}`) as string),
    });
    expect((other?.organizer as { kind: string }).kind).not.toBe("daily");
  });

  it("row 3: CMO's overview shows Mainnet's next run and zone", async () => {
    const overview = await getCmoOverview(
      { userId: lane.userId, projectId: lane.cusoProjectId },
      NOW,
    );
    const daily = overview?.routines.find((routine) => routine.key === DAILY);
    expect(daily?.nextRunAt).toEqual(new Date(NOW.getTime() + HOUR));
    expect(daily?.timezone).not.toBe("Asia/Seoul");
  });

  it("row 4: the monthly rhythm is told by Mainnet's row", async () => {
    const make = async (scheduleId: string) =>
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
    const monthly = await make(
      mainnetId.get(`${lane.cusoBotId}:${MONTHLY}`) as string,
    );
    const daily = await make(
      mainnetId.get(`${lane.cusoBotId}:${DAILY}`) as string,
    );
    const preprodMonthly = await make(
      preprodIds.get(`${lane.cusoBotId}:${MONTHLY}`) as string,
    );
    try {
      // Reads the calendar on demand, except in the monthly rhythm.
      expect(await cmoTurnSawNoCalendar(monthly)).toBe(false);
      expect(await cmoTurnSawNoCalendar(daily)).toBe(true);
      expect(await cmoTurnSawNoCalendar(preprodMonthly)).toBe(true);
    } finally {
      await prisma.sokoBotTurn.deleteMany({
        where: { id: { in: [monthly, daily, preprodMonthly] } },
      });
    }
  });

  it("row 5: the production sync points Mainnet's rhythms at the runner and leaves Preprod's", async () => {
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
      const runner = await cmoRunnerUserId(cuso);
      expect(runner).toBeTruthy();
      const keys = SOKO_BOT_CMO_RHYTHMS.map((rhythm) => rhythm.key);
      await mainnet().sokoBotSchedule.updateMany({
        where: { sokoBotId: lane.cusoBotId, systemKey: { in: keys } },
        data: { requestedByUserId: null },
      });
      await syncCmoProduction(() => true, NOW);
      const owners = async (client: ReturnType<typeof mainnet>) =>
        (
          await client.sokoBotSchedule.findMany({
            where: { sokoBotId: lane.cusoBotId, systemKey: { in: keys } },
            select: { requestedByUserId: true },
          })
        ).map((row) => row.requestedByUserId);
      const pointed = await owners(mainnet());
      expect(pointed.length).toBeGreaterThan(0);
      expect(new Set(pointed)).toEqual(new Set([runner]));
      expect(new Set(await owners(preprod()))).toEqual(new Set([null]));
    } finally {
      await prisma.marketingStrategy.delete({ where: { id: approved.id } });
    }
  });

  it("row 6: the dream's watermark is Mainnet's last completed run", async () => {
    const dreamKey = `${lane.sokoBotId}:dreaming`;
    const run = (scheduleId: string, ago: number) => ({
      scheduleId,
      scheduledFor: new Date(NOW.getTime() - ago),
      status: "COMPLETED" as const,
      attempt: 1,
      prompt: "Dream",
      completedAt: new Date(NOW.getTime() - ago),
    });
    await mainnet().sokoBotScheduleRun.create({
      data: run(mainnetId.get(dreamKey) as string, DAY),
    });
    // Preprod's newer run would leave the chat below out of the dream.
    await preprod().sokoBotScheduleRun.create({
      data: run(preprodIds.get(dreamKey) as string, 2 * HOUR),
    });
    const chat = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: lane.sokoBotId,
        requestedByUserId: lane.userId,
        workspaceId: lane.workspaceId,
        source: "CHAT",
        status: "COMPLETED",
        clientTurnId: `dream-chat-${NOW.getTime()}`,
        userMessage: "What did we decide?",
        capabilityNames: [],
        deadlineAt: new Date(NOW.getTime() + DAY),
        createdAt: new Date(NOW.getTime() - 12 * HOUR),
      },
    });
    try {
      const bot = await prisma.sokoBot.findUniqueOrThrow({
        where: { id: lane.sokoBotId },
      });
      expect((await dreaming(bot, NOW)).skip).toBe(false);
    } finally {
      await prisma.sokoBotTurn.delete({ where: { id: chat.id } });
    }
  });
  it("row 7: the lane's reset deletes Mainnet's custom schedules, keeps its rhythms and leaves Preprod's", async () => {
    const custom = (client: ReturnType<typeof mainnet>, network: string) =>
      client.sokoBotSchedule.create({
        data: {
          network,
          sokoBotId: lane.sokoBotId,
          workspaceId: lane.workspaceId,
          requestedByUserId: lane.userId,
          name: "A custom schedule",
          timezone: "UTC",
          cronExpression: "0 9 * * 1",
          prompt: "Check in.",
          nextRunAt: new Date(NOW.getTime() + DAY),
        },
        select: { id: true },
      });
    const own = await custom(mainnet(), "mainnet");
    const other = await custom(preprod(), "preprod");
    try {
      await resetEvalLaneForSokoBot(lane);
      const left = async (client: ReturnType<typeof mainnet>, id: string) =>
        client.sokoBotSchedule.count({ where: { id } });
      expect(await left(mainnet(), own.id)).toBe(0);
      expect(await left(preprod(), other.id)).toBe(1);
      expect(
        await mainnet().sokoBotSchedule.count({
          where: { sokoBotId: lane.sokoBotId, systemKey: { not: null } },
        }),
      ).toBeGreaterThanOrEqual(8);
    } finally {
      await preprod().sokoBotSchedule.deleteMany({ where: { id: other.id } });
    }
  });
});
