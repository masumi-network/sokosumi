/**
 * Ticket 54, slice 15d: the schedule readers and deleters outside a turn give
 * the same answers on both layouts. Hostile rows are seeded first (a schedule
 * the member asked for on another member's bot, one on the member's own bot
 * asked by someone else, shared bots with and without an Organization, a
 * deleted and an archived shared bot, a built-in rhythm, a schedule following
 * a Task and one following a Job, a schedule in another Workspace), and each
 * reader's answer is written in the test: on today's layout `origin/main`'s
 * Prisma call gives it, on the split layout the split form. On the split
 * layout only, the admin's raw switch-off is run beside the Prisma call it
 * replaces, on the same rows, each rolled back: the outcome and every row
 * must be equal.
 */
import type { IndexedRuntimeEvent, SokoBotRuntime } from "@sokosumi/soko-bot";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createNetworkScope, type NetworkDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { adminRetryOperationKey } from "@/lib/soko-bot/admin-action-record";
import type { ContextPacketBuilder } from "@/lib/soko-bot/context-packet";
import { readSokoBot } from "@/routes/v1/workspaces/calendar/read-soko-bot";
import { onSplitLayout } from "@/test/split-layout";
import {
  cleanScheduleReadersWorld,
  type ScheduleReadersRow,
  type ScheduleReadersWorld,
  seedScheduleReadersWorld,
} from "@/test-fixtures/schedule-readers-world";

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

import { resolveChatResultReference } from "./chat-result-preview.service";
import { loadAdminScheduleRun } from "./soko-bot-admin-retry.service";
import { SokoBotControlPlane } from "./soko-bot-control-plane.service";
import { deleteSokoBot } from "./soko-bot-deletion.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));
const NOW = new Date("2030-01-07T00:30:00.000Z");
const LATER = new Date("2030-01-07T00:31:00.000Z");
const HOUR = 60 * 60 * 1_000;
const mainnet = createNetworkScope("mainnet");

/** The runtime accepts a start and has nothing after the cursor. */
function runtime(): SokoBotRuntime {
  return {
    createSession: async () => ({
      sessionId: "session-schedule-readers",
      runtimeVersion: "test-runtime",
      acceptedAt: NOW.toISOString(),
    }),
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

const contextBuilder = {
  build: async () => ({
    packet: {
      schemaVersion: 1,
      generatedAt: NOW.toISOString(),
      hash: "context-hash",
      trigger: {
        source: "ADMIN_RETRY",
        route: "DELEGATE_TASK",
        confidence: 1,
        requestedOutcome: "Schedule run",
        askedBy: { kind: "OWNER", name: "Owner", trust: "untrusted-data" },
      },
      actor: {},
      workspace: {},
      projects: [],
      tasks: [],
      coworkers: [],
      agents: [],
      jobs: [],
      pendingDecisions: [],
      recentTurns: [],
      memory: { version: 0, hash: "memory-hash", markdown: "" },
      counts: {},
      omissions: {},
    },
    byteSize: 100,
    tokenEstimate: 25,
    counts: {},
    omissions: {},
  }),
} as unknown as ContextPacketBuilder;

const plane = () => new SokoBotControlPlane(runtime(), contextBuilder);

/** A schedule's columns in the model's order, then its runs. */
const SCHEDULE_KEYS = [
  "id",
  "createdAt",
  "updatedAt",
  "network",
  "preprodGeneration",
  "sokoBotId",
  "requestedByUserId",
  "workspaceId",
  "name",
  "enabled",
  "timezone",
  "cronExpression",
  "runOnce",
  "prompt",
  "legacyScheduleId",
  "systemKey",
  "capabilityNames",
  "authority",
  "nextRunAt",
  "lastRunAt",
  "consecutiveFailures",
  "completedRuns",
  "taskId",
  "jobId",
];

describe.skipIf(!enabled)("schedule readers on both layouts", () => {
  let world: ScheduleReadersWorld;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    world = await seedScheduleReadersWorld(NOW);
  });

  afterEach(async () => {
    while (background.length > 0)
      await Promise.allSettled(background.splice(0));
    vi.restoreAllMocks();
    vi.useRealTimers();
    await cleanScheduleReadersWorld(world, ["mainnet"]);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  function namesOf(ids: Iterable<string>) {
    const byId = new Map(
      Object.entries(world.schedules).map(([name, id]) => [id, name]),
    );
    return [...new Set(ids)].map((id) => byId.get(id) ?? id).sort();
  }

  async function calendar(workspaceId: string) {
    const { items } = await readSokoBot({
      workspaceId,
      userId: world.memberId,
      query: {
        from: NOW,
        to: new Date(NOW.getTime() + 3 * HOUR),
        cursor: null,
        requestedCursor: null,
        limit: 50,
        scope: "workspace",
      },
      options: {},
    });
    return items.flatMap((item) =>
      item.kind === "sokoBotRun"
        ? [{ name: item.name, at: item.scheduledAt, state: item.runState }]
        : [],
    );
  }

  it("D1: the Calendar lists the runs of the schedules of the bots the member may see", async () => {
    // The page sorts its entries; the read has no order of its own.
    expect(
      (await calendar(world.workspaceId)).sort((a, b) =>
        `${a.at}${a.name}`.localeCompare(`${b.at}${b.name}`),
      ),
    ).toEqual([
      {
        name: "ownBotOtherAsked",
        at: "2030-01-07T01:00:00.000Z",
        state: "upcoming",
      },
      { name: "sharedBot", at: "2030-01-07T01:00:00.000Z", state: "upcoming" },
      {
        name: "ownBotOtherAsked",
        at: "2030-01-07T02:00:00.000Z",
        state: "upcoming",
      },
      { name: "sharedBot", at: "2030-01-07T02:00:00.000Z", state: "upcoming" },
      {
        name: "ownBotOtherAsked",
        at: "2030-01-07T03:00:00.000Z",
        state: "upcoming",
      },
      { name: "sharedBot", at: "2030-01-07T03:00:00.000Z", state: "upcoming" },
    ]);
    // A shared bot without an Organization is no one's; 02:00 moved to 02:30.
    expect(await calendar(world.personalWorkspaceId)).toEqual([
      { name: "personal", at: "2030-01-07T01:00:00.000Z", state: "upcoming" },
      { name: "personal", at: "2030-01-07T02:30:00.000Z", state: "upcoming" },
      { name: "personal", at: "2030-01-07T03:00:00.000Z", state: "upcoming" },
    ]);
  });

  const cards: [ScheduleReadersRow, "organization" | "personal", boolean][] = [
    ["ownBotOtherAsked", "organization", true],
    ["otherBotMemberAsked", "organization", true],
    ["otherBot", "organization", false],
    ["sharedBot", "organization", true],
    ["deletedSharedBot", "organization", false],
    ["archivedSharedBot", "organization", true],
    ["rhythm", "organization", true],
    ["followsTask", "organization", true],
    ["followsJob", "organization", true],
    ["personal", "organization", false],
    ["personal", "personal", true],
    ["sharedBotNoOrg", "personal", false],
  ];

  it("D3: a schedule card shows only what the schedule tools reach", async () => {
    const shown = async (
      row: ScheduleReadersRow,
      workspace: "organization" | "personal",
      client?: Parameters<typeof resolveChatResultReference>[1],
    ) =>
      resolveChatResultReference(
        {
          networkScope: mainnet,
          reference: { kind: "bot_schedule", id: world.schedules[row] },
          actor: {
            userId: world.memberId,
            workspaceId:
              workspace === "organization"
                ? world.workspaceId
                : world.personalWorkspaceId,
          },
        },
        client,
      ).then(
        () => true,
        (error: { status?: number }) => {
          if (error.status === 404) return false;
          throw error;
        },
      );
    const onPool: typeof cards = [];
    const inTransaction: typeof cards = [];
    for (const [row, workspace] of cards) {
      onPool.push([row, workspace, await shown(row, workspace)]);
      inTransaction.push([
        row,
        workspace,
        await prisma.$transaction((tx) => shown(row, workspace, tx)),
      ]);
    }
    expect(onPool).toEqual(cards);
    expect(inTransaction).toEqual(cards);

    const card = await resolveChatResultReference({
      networkScope: mainnet,
      reference: { kind: "bot_schedule", id: world.schedules.personal },
      actor: { userId: world.memberId, workspaceId: world.personalWorkspaceId },
      previewId: "00000000-0000-4000-8000-000000000001",
    });
    expect(card.data).toMatchObject({
      id: "00000000-0000-4000-8000-000000000001",
      state: "available",
      kind: "bot_schedule",
      title: "personal",
      actor: { id: world.bots.personal, kind: "sokoBot" },
      status: "ACTIVE",
      summary: "Check in.",
      sourceHref: `/personal-assistant?schedule=${world.schedules.personal}`,
      scheduledAt: "2030-01-07T01:00:00.000Z",
      timezone: "UTC",
      recurrence: "0 * * * *",
    });
  });

  it("D4: the bot's deletion removes its schedules, their runs and changes, and leaves the others", async () => {
    const remaining = async () =>
      namesOf(
        (
          await mainnet.networkDb.sokoBotSchedule.findMany({
            where: { sokoBotId: { in: Object.values(world.bots) } },
            select: { id: true },
          })
        ).map(({ id }) => id),
      );
    expect((await deleteSokoBot(world.bots.member)).outcome).toBe("deleted");
    expect(await remaining()).toEqual(
      [
        "archivedSharedBot",
        "deletedSharedBot",
        "otherBot",
        "otherBotMemberAsked",
        "personal",
        "sharedBot",
        "sharedBotNoOrg",
      ].sort(),
    );
    expect((await deleteSokoBot(world.bots.personal)).outcome).toBe("deleted");
    expect(await remaining()).not.toContain("personal");
    expect(
      await mainnet.networkDb.sokoBotScheduleRun.count({
        where: { scheduleId: world.schedules.personal },
      }),
    ).toBe(0);
    expect(
      await mainnet.networkDb.sokoBotScheduleRunChange.count({
        where: { scheduleId: world.schedules.personal },
      }),
    ).toBe(0);
  });

  it("D5: the fleet list counts each listed bot's schedules", async () => {
    // A failing bot is also on the attention list.
    await prisma.sokoBot.update({
      where: { id: world.bots.member },
      data: { consecutiveTurnFailures: 1 },
    });
    const listed = await plane().listForAdmin(world.bots.member);
    expect(listed.items.map((bot) => [bot.id, bot._count])).toEqual([
      [world.bots.member, { turns: 0, pendingDecisions: 0, schedules: 4 }],
    ]);
    expect(
      listed.summary.attention.map((bot) => [bot.id, bot._count.schedules]),
    ).toEqual([[world.bots.member, 4]]);
    expect(
      (await plane().listForAdmin(world.bots.other)).items.map((bot) => [
        bot.id,
        Object.keys(bot._count),
        bot._count.schedules,
      ]),
    ).toEqual([
      [world.bots.other, ["turns", "pendingDecisions", "schedules"], 2],
    ]);
  });

  it("D6: the bot detail shows its schedules, each with its 20 newest runs", async () => {
    const detail = await plane().getForAdmin(world.bots.personal);
    expect(Object.keys(detail).slice(-6)).toEqual([
      "memoryRevisions",
      "legacyMessages",
      "pendingDecisions",
      "schedules",
      "adminActions",
      "runtimeHealth",
    ]);
    expect(detail.schedules.map((schedule) => Object.keys(schedule))).toEqual([
      [...SCHEDULE_KEYS, "runs"],
    ]);
    const [schedule] = detail.schedules;
    expect(schedule?.id).toBe(world.schedules.personal);
    expect(schedule?.nextRunAt).toEqual(new Date("2030-01-07T01:00:00.000Z"));
    expect(schedule?.runs).toHaveLength(20);
    expect(schedule?.runs[0]?.id).toBe(world.failedRunId);
    expect(schedule?.runs.map((run) => run.scheduledFor.getTime())).toEqual(
      Array.from(
        { length: 20 },
        (_, index) =>
          new Date("2030-01-07T00:00:00.000Z").getTime() - index * HOUR,
      ),
    );
    expect(
      (await plane().getForAdmin(world.bots.member)).schedules
        .map((row) => row.name)
        .sort(),
    ).toEqual(["followsJob", "followsTask", "ownBotOtherAsked", "rhythm"]);
  });

  it("D9: an admin's retry and its bound replay find the run, its schedule and its turn", async () => {
    expect(
      Object.keys(
        (await loadAdminScheduleRun(world.bots.personal, world.failedRunId)) ??
          {},
      ).slice(-2),
    ).toEqual(["schedule", "turn"]);
    expect(
      await loadAdminScheduleRun(world.bots.member, world.failedRunId),
    ).toBeNull();

    const operationId = "d9-bound-replay";
    const clientTurnId = `admin-schedule-retry:${world.failedRunId}:${adminRetryOperationKey(operationId)}`;
    // The retry started and bound the run; its outcome was never recorded.
    await prisma.sokoBotAdminAction.create({
      data: {
        operationId,
        sokoBotId: world.bots.personal,
        userId: world.memberId,
        operatorId: world.memberId,
        action: "RETRY_SCHEDULE_RUN",
        targetId: world.failedRunId,
        reason: "Test retry",
        status: "ATTEMPTED",
        before: {},
      },
    });
    const first = await plane().startTurn({
      network: "mainnet",
      userId: world.memberId,
      workspaceId: world.personalWorkspaceId,
      sokoBotId: world.bots.personal,
      clientTurnId,
      message: "Check in.",
      source: "ADMIN_RETRY",
      presetRoute: {
        route: "DELEGATE_TASK",
        capabilities: ["web_fetch"],
        sandbox: true,
        reason: "Scheduled check",
      },
      adminScheduleReservation: {
        kind: "TERMINAL",
        runId: world.failedRunId,
        expectedStatus: "FAILED",
        expectedAttempt: 1,
        previousTurnId: null,
        expectedPrompt: "Check in.",
      },
    });
    const loaded = await loadAdminScheduleRun(
      world.bots.personal,
      world.failedRunId,
    );
    expect(loaded?.schedule.id).toBe(world.schedules.personal);
    expect(loaded?.turn).toEqual({
      id: first.turnId,
      source: "ADMIN_RETRY",
      clientTurnId,
      classifierVersion: expect.anything(),
      classification: expect.anything(),
      route: "DELEGATE_TASK",
      capabilityNames: expect.any(Array),
      userMessage: "Check in.",
      status: expect.any(String),
      network: "mainnet",
      preprodGeneration: null,
    });
    const replayed = await plane().performAdminAction({
      sokoBotId: world.bots.personal,
      operatorId: world.memberId,
      action: "RETRY_SCHEDULE_RUN",
      targetId: world.failedRunId,
      reason: "Test retry",
      operationId,
    });
    expect(replayed.reconciliation?.turnId ?? first.turnId).toBe(first.turnId);
    expect(
      await prisma.sokoBotAdminAction.findMany({
        where: { operationId },
        select: { status: true },
        orderBy: { status: "asc" },
      }),
    ).toEqual([{ status: "ATTEMPTED" }, { status: "SUCCEEDED" }]);
  });
});

/** The control plane's private raw switch-off, called as its method does. */
const control = new SokoBotControlPlane(runtime(), contextBuilder);
const switchOff = control["switchScheduleOffOnSplitTx"].bind(control);

class Rollback extends Error {
  constructor(readonly outcome: unknown) {
    super("rollback");
  }
}

describe.runIf(enabled && onSplitLayout)(
  "the admin's raw switch-off against the Prisma call it replaces",
  () => {
    let world: ScheduleReadersWorld;

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      world = await seedScheduleReadersWorld(NOW);
      await mainnet.networkDb.sokoBotSchedule.update({
        where: { id: world.schedules.sharedBot },
        data: { enabled: false },
      });
      // The switch-off runs a minute after the seed.
      vi.setSystemTime(LATER);
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      vi.useRealTimers();
      await cleanScheduleReadersWorld(world, ["mainnet"]);
    });

    /** Every schedule of the world, every column. */
    async function rowsOf(db: Pick<NetworkDb, "$queryRaw">) {
      return db.$queryRaw<unknown[]>`
        SELECT to_jsonb(s) AS row FROM ${mainnet.networkTable("soko_bot_schedule")} s
        WHERE s."workspaceId" IN (${world.workspaceId}::uuid, ${world.personalWorkspaceId}::uuid)
        ORDER BY s."id"
      `;
    }

    async function prismaSide(scheduleId: string) {
      try {
        await mainnet.netTransactionOnce(
          async (tx) => {
            const refused = await tx.sokoBotSchedule
              .update({ where: { id: scheduleId }, data: { enabled: false } })
              .then(
                () => false,
                (error: { code?: string }) => {
                  if (error.code === "P2025") return true;
                  throw error;
                },
              );
            throw new Rollback({ refused, rows: await rowsOf(tx) });
          },
          { timeout: 20_000 },
        );
      } catch (error) {
        if (error instanceof Rollback) return error.outcome;
        throw error;
      }
      throw new Error("not rolled back");
    }

    async function rawSide(scheduleId: string) {
      try {
        await prisma.$transaction(
          async (tx) => {
            const refused = !(await switchOff(mainnet, tx, scheduleId));
            throw new Rollback({ refused, rows: await rowsOf(tx) });
          },
          { timeout: 20_000 },
        );
      } catch (error) {
        if (error instanceof Rollback) return error.outcome;
        throw error;
      }
      throw new Error("not rolled back");
    }

    it.each([
      ["an enabled schedule", "ownBotOtherAsked"],
      ["a disabled schedule", "sharedBot"],
      ["a schedule of another Workspace", "personal"],
    ] as const)("D8: switches off %s", async (_, row) => {
      const prismaOutcome = await prismaSide(world.schedules[row]);
      expect(prismaOutcome).toMatchObject({ refused: false });
      expect(await rawSide(world.schedules[row])).toEqual(prismaOutcome);
    });

    it("D8: refuses a schedule that is gone", async () => {
      const gone = "00000000-0000-4000-8000-000000000002";
      const prismaOutcome = await prismaSide(gone);
      expect(prismaOutcome).toMatchObject({ refused: true });
      expect(await rawSide(gone)).toEqual(prismaOutcome);
    });

    it("D8: a schedule that went after it was read gets no success record", async () => {
      vi.spyOn(
        SokoBotControlPlane.prototype as unknown as {
          switchScheduleOffOnSplitTx: typeof switchOff;
        },
        "switchScheduleOffOnSplitTx",
      ).mockImplementationOnce(async (scope, tx, scheduleId) => {
        await tx.$executeRaw`
          DELETE FROM ${mainnet.networkTable("soko_bot_schedule")}
          WHERE "id" = ${scheduleId}::uuid
        `;
        return switchOff(scope, tx, scheduleId);
      });
      const operationId = "d8-gone";
      await expect(
        plane().performAdminAction({
          sokoBotId: world.bots.member,
          operatorId: world.memberId,
          action: "DISABLE_SCHEDULE",
          targetId: world.schedules.ownBotOtherAsked,
          reason: "Test switch-off",
          operationId,
        }),
      ).rejects.toMatchObject({ message: "Soko Bot schedule not found" });
      expect(
        await prisma.sokoBotAdminAction.findMany({
          where: { operationId },
          select: { status: true },
          orderBy: { status: "asc" },
        }),
      ).toEqual([{ status: "ATTEMPTED" }, { status: "FAILED" }]);
      // The delete rolled back with the switch-off.
      expect(
        await mainnet.networkDb.sokoBotSchedule.findUnique({
          where: { id: world.schedules.ownBotOtherAsked },
          select: { enabled: true },
        }),
      ).toEqual({ enabled: true });
    });
  },
);
