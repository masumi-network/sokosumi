/**
 * Ticket 54, slice 15d: what the readers and deleters of a Soko Bot's
 * schedules outside a turn send on today's layout, each driven once through
 * its real caller: the bot's deletion (deleted and tombstoned), an admin's
 * switch-off of a schedule, an admin's retry and bound replay of a schedule
 * run (and both refusals), the admin bot detail and fleet list, the Calendar,
 * a schedule card's preview (on the pool and inside a shared transaction) and
 * the account deletion's Job rules. With SCHEDULE_READERS_STATEMENTS_OUT set,
 * every statement sent during a call is written there with its bound values,
 * one JSON file per call, so two checkouts' outputs compare with `diff -r`.
 * Ids become their order of first appearance and times `<time>`; the
 * application's clock is fixed. Imports only what `origin/main` has, so the
 * same file runs on both.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Prisma } from "@sokosumi/database";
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

import { applyJobRules } from "@/helpers/user-deletion-crossing-rules";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { adminRetryOperationKey } from "@/lib/soko-bot/admin-action-record";
import type { ContextPacketBuilder } from "@/lib/soko-bot/context-packet";
import { readSokoBot } from "@/routes/v1/workspaces/calendar/read-soko-bot";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";

/**
 * Every schedule table named for raw SQL, through a scope or directly. On
 * today's layout only the account deletion's Job rule names one.
 */
const named = vi.hoisted(() => [] as string[]);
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
import { SokoBotControlPlane } from "./soko-bot-control-plane.service";
import { deleteSokoBot } from "./soko-bot-deletion.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  !onSplitLayout;
const OUT = process.env.SCHEDULE_READERS_STATEMENTS_OUT;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const HOUR = 60 * 60 * 1_000;
const PROMPT = "Check in.";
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
 * for raw SQL: the account deletion's Job rule is the one raw statement on a
 * schedule table today's layout sends.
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

describe.skipIf(!enabled)("the schedule readers' statements", () => {
  let userId: string;
  let workspaceId: string;
  let botId: string;
  let scheduleId: string;
  let runId: string;

  const plane = () => new SokoBotControlPlane(runtime(), contextBuilder);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    userId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        name: "Schedule owner",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
    workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
    const mainnet = createNetworkScope("mainnet").networkDb;
    const grant = await mainnet.transaction.create({
      data: { userId, amount: 100_000n * 10_000_000_000n },
    });
    await mainnet.creditBucket.create({
      data: { userId, amount: grant.amount, sourceTransactionId: grant.id },
    });
    botId = (
      await prisma.sokoBot.create({
        data: {
          userId,
          workspaceId,
          versionId: "v36",
          status: "RUNNING",
          proactiveDailyLimit: 10_000,
        },
      })
    ).id;
    scheduleId = (
      await prisma.sokoBotSchedule.create({
        data: {
          sokoBotId: botId,
          requestedByUserId: userId,
          workspaceId,
          name: "Hourly check",
          timezone: "UTC",
          cronExpression: "0 * * * *",
          prompt: PROMPT,
          nextRunAt: new Date(NOW.getTime() + HOUR / 2),
        },
      })
    ).id;
    runId = (
      await prisma.sokoBotScheduleRun.create({
        data: {
          scheduleId,
          scheduledFor: new Date(NOW.getTime() - HOUR),
          status: "FAILED",
          attempt: 1,
          prompt: PROMPT,
          errorKind: "provider_down",
          completedAt: new Date(NOW.getTime() - HOUR / 2),
        },
      })
    ).id;
    await prisma.sokoBotScheduleRunChange.create({
      data: {
        scheduleId,
        originalAt: new Date(NOW.getTime() + HOUR + HOUR / 2),
        scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
      },
    });
  });

  afterEach(async () => {
    while (background.length > 0)
      await Promise.allSettled(background.splice(0));
    vi.restoreAllMocks();
    vi.useRealTimers();
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
    await prisma.chatRoom.deleteMany({ where: { createdByUserId: userId } });
    const mainnet = createNetworkScope("mainnet").networkDb;
    await mainnet.sokoBotUsage.deleteMany({ where: { userId } });
    await mainnet.creditBucket.deleteMany({ where: { userId } });
    await mainnet.transaction.deleteMany({ where: { userId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function scheduleRows() {
    return {
      schedules: await prisma.sokoBotSchedule.count({
        where: { sokoBotId: botId },
      }),
      runs: await prisma.sokoBotScheduleRun.count({ where: { scheduleId } }),
      changes: await prisma.sokoBotScheduleRunChange.count({
        where: { scheduleId },
      }),
    };
  }

  it("row 1: the bot's deletion deletes its schedules, and the row goes", async () => {
    const { value } = await recorded("row1-deleted", () =>
      deleteSokoBot(botId),
    );
    expect(value?.outcome).toBe("deleted");
    expect(await scheduleRows()).toEqual({ schedules: 0, runs: 0, changes: 0 });
  });

  it("row 2: the bot's deletion deletes its schedules, and a tombstone stays", async () => {
    await prisma.task.create({
      data: {
        workspaceId,
        ownerId: userId,
        name: "Bot's task",
        creatorSokoBotId: botId,
      },
    });
    const { value } = await recorded("row2-tombstoned", () =>
      deleteSokoBot(botId),
    );
    expect(value?.outcome).toBe("tombstoned");
    expect(await scheduleRows()).toEqual({ schedules: 0, runs: 0, changes: 0 });
  });

  it("row 5: an admin switches a schedule off", async () => {
    const { error } = await recorded("row5-disable", () =>
      plane().performAdminAction({
        sokoBotId: botId,
        operatorId: userId,
        action: "DISABLE_SCHEDULE",
        targetId: scheduleId,
        reason: "Test switch-off",
        operationId: "row5-disable",
      }),
    );
    expect(error).toBeUndefined();
    expect(
      await prisma.sokoBotSchedule.findUniqueOrThrow({
        where: { id: scheduleId },
        select: { enabled: true },
      }),
    ).toEqual({ enabled: false });
  });

  it("row 5: an admin's switch-off of a schedule the bot does not have is refused", async () => {
    const { error } = await recorded("row5-disable-missing", () =>
      plane().performAdminAction({
        sokoBotId: botId,
        operatorId: userId,
        action: "DISABLE_SCHEDULE",
        targetId: randomUUID(),
        reason: "Test switch-off",
        operationId: "row5-disable-missing",
      }),
    );
    expect(error).toMatchObject({ message: "Soko Bot schedule not found" });
  });

  it("row 7: an admin retries a failed run", async () => {
    const { error } = await recorded("row7-retry", () =>
      plane().performAdminAction({
        sokoBotId: botId,
        operatorId: userId,
        action: "RETRY_SCHEDULE_RUN",
        targetId: runId,
        reason: "Test retry",
        operationId: "row7-retry",
      }),
    );
    expect(error).toBeUndefined();
    expect(
      await prisma.sokoBotScheduleRun.findUniqueOrThrow({
        where: { id: runId },
        select: { status: true, attempt: true },
      }),
    ).toEqual({ status: "RUNNING", attempt: 2 });
  });

  it("row 7: an admin replays a retry whose turn the run holds", async () => {
    const operationId = "row7-bound-replay";
    const clientTurnId = `admin-schedule-retry:${runId}:${adminRetryOperationKey(operationId)}`;
    // The retry started and bound the run; its outcome was never recorded.
    await prisma.sokoBotAdminAction.create({
      data: {
        operationId,
        sokoBotId: botId,
        userId,
        operatorId: userId,
        action: "RETRY_SCHEDULE_RUN",
        targetId: runId,
        reason: "Test retry",
        status: "ATTEMPTED",
        before: {},
      },
    });
    const first = await plane().startTurn({
      network: "mainnet",
      userId,
      workspaceId,
      sokoBotId: botId,
      clientTurnId,
      message: PROMPT,
      source: "ADMIN_RETRY",
      presetRoute: {
        route: "DELEGATE_TASK",
        capabilities: ["web_fetch"],
        sandbox: true,
        reason: "Scheduled check",
      },
      adminScheduleReservation: {
        kind: "TERMINAL",
        runId,
        expectedStatus: "FAILED",
        expectedAttempt: 1,
        previousTurnId: null,
        expectedPrompt: PROMPT,
      },
    });
    const { error } = await recorded("row7-bound-replay", () =>
      plane().performAdminAction({
        sokoBotId: botId,
        operatorId: userId,
        action: "RETRY_SCHEDULE_RUN",
        targetId: runId,
        reason: "Test retry",
        operationId,
      }),
    );
    expect(error).toBeUndefined();
    expect(
      await prisma.sokoBotScheduleRun.findUniqueOrThrow({
        where: { id: runId },
        select: { turnId: true },
      }),
    ).toEqual({ turnId: first.turnId });
  });

  it("row 7: an admin's retry of a run the bot does not have is refused", async () => {
    const { error } = await recorded("row7-retry-missing", () =>
      plane().performAdminAction({
        sokoBotId: botId,
        operatorId: userId,
        action: "RETRY_SCHEDULE_RUN",
        targetId: randomUUID(),
        reason: "Test retry",
        operationId: "row7-retry-missing",
      }),
    );
    expect(error).toMatchObject({
      message: "Recoverable Soko Bot schedule run not found",
    });
  });

  it("row 9: an admin reads the bot with its schedules and runs", async () => {
    const { value } = await recorded("row9-detail", () =>
      plane().getForAdmin(botId),
    );
    expect(
      value?.schedules.map((schedule) => ({
        id: schedule.id,
        runs: schedule.runs.map((run) => run.id),
      })),
    ).toEqual([{ id: scheduleId, runs: [runId] }]);
  });

  it("row 10: an admin lists the fleet with each bot's schedule count", async () => {
    // A failing bot is also on the attention list.
    await prisma.sokoBot.update({
      where: { id: botId },
      data: { consecutiveTurnFailures: 1 },
    });
    const { value } = await recorded("row10-fleet", () =>
      plane().listForAdmin(botId),
    );
    expect(value?.items.map((bot) => [bot.id, bot._count.schedules])).toEqual([
      [botId, 1],
    ]);
    expect(
      value?.summary.attention.map((bot) => [bot.id, bot._count.schedules]),
    ).toEqual([[botId, 1]]);
  });

  it("row 11: the Calendar reads a Workspace's bot runs", async () => {
    const { value } = await recorded("row11-calendar", () =>
      readSokoBot({
        workspaceId,
        userId,
        query: {
          from: new Date(NOW.getTime() - 2 * HOUR),
          to: new Date(NOW.getTime() + 4 * HOUR),
          cursor: null,
          requestedCursor: null,
          limit: 20,
          scope: "workspace",
        },
        options: {},
      }),
    );
    expect(
      value?.items.map((item) => [
        item.scheduledAt,
        item.kind === "sokoBotRun" && item.runState,
      ]),
    ).toEqual([
      // 01:00 runs, 02:00 was moved to 02:30.
      ["2030-01-06T23:30:00.000Z", "failed"],
      ["2030-01-07T01:00:00.000Z", "upcoming"],
      ["2030-01-07T02:30:00.000Z", "upcoming"],
      ["2030-01-07T03:00:00.000Z", "upcoming"],
      ["2030-01-07T04:00:00.000Z", "upcoming"],
    ]);
  });

  it("row 12: a schedule card's preview reads the schedule", async () => {
    const input = {
      networkScope: createNetworkScope("mainnet"),
      reference: { kind: "bot_schedule" as const, id: scheduleId },
      actor: { userId, workspaceId },
      previewId: "00000000-0000-4000-8000-000000000001",
    };
    const onPool = await recorded("row12-preview", () =>
      resolveChatResultReference(input),
    );
    expect(onPool.error).toBeUndefined();
    expect(onPool.value?.data).toMatchObject({
      title: "Hourly check",
      status: "ACTIVE",
    });
    const inTransaction = await recorded("row12-preview-transaction", () =>
      prisma.$transaction((tx) => resolveChatResultReference(input, tx)),
    );
    expect(inTransaction.value?.data).toEqual(onPool.value?.data);
    const missing = await recorded("row12-preview-missing", () =>
      resolveChatResultReference({
        ...input,
        reference: { kind: "bot_schedule", id: randomUUID() },
      }),
    );
    expect(missing.error).toMatchObject({ status: 404 });
  });

  it("row 13: an account deletion deletes the schedules of the Jobs it removed", async () => {
    const { value } = await recorded(
      "row13-job-rules",
      () =>
        prisma.$transaction((tx: Prisma.TransactionClient) =>
          applyJobRules(tx, "mainnet", [randomUUID()]),
        ),
      // The Job rule is raw SQL on both layouts; its table is named either way.
      { guard: false },
    );
    expect(value).toMatchObject({ "soko_bot_schedule.jobId": 0 });
  });
});
