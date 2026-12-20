/**
 * Ticket 54, slice 15a: what a scheduled turn sends on today's layout, from
 * its start to its delivery, each path driven once through its real caller:
 * a start with the cron's reservation, an admin's bound replay and retry, a
 * settlement with no run, a completed run (with and without its stop rule
 * met), a failed one, a platform failure and a lost compare-and-set, a
 * delivery, and the reads of the bot's state, a rhythm, the stand-up check,
 * the automation checks and the console's turn lists. With
 * SCHEDULED_TURN_STATEMENTS_OUT set, every statement sent during a call is
 * written there with its bound values, one JSON file per call, so two
 * checkouts' outputs compare with `diff -r`. Ids become their order of first
 * appearance and times `<time>`; the application's clock is fixed. Imports
 * only what `origin/main` has, so the same file runs on both.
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

import { jsonInput } from "@/helpers/prisma-json";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { scheduleKeyOf } from "@/lib/soko-bot/context-map";
import type { ContextPacketBuilder } from "@/lib/soko-bot/context-packet";
import {
  attenuateForChildWork,
  mintTurnOwnerAuthority,
} from "@/lib/soko-bot/owner-authority";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";

/**
 * Every table a scope names for raw SQL. The split layout's statements name
 * the schedule tables through the scope; today's layout sends Prisma's and
 * names none.
 */
const named = vi.hoisted(() => [] as string[]);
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

import { SokoBotControlPlane } from "./soko-bot-control-plane.service";
import { deliverSokoBotDelivery } from "./soko-bot-delivery.service";
import { sokoBotIngestSyncService } from "./soko-bot-ingest.service";
import { getSokoBotState } from "./soko-bot-state.service";
import { sokoBotAutomationChecks } from "./soko-bot-stats.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  !onSplitLayout;
const OUT = process.env.SCHEDULED_TURN_STATEMENTS_OUT;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const HOUR = 60 * 60 * 1_000;
const PROMPT = "Check in.";
const TURN_LEASE = "turn-lease";
const RUN_LEASE = "run-lease";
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

/** Runs `run`, writing every statement it sent to OUT; returns its result. */
async function recorded<T>(name: string, run: () => Promise<T>): Promise<T> {
  const recorder = recordStatements();
  named.length = 0;
  let result: T;
  try {
    result = await run();
  } finally {
    recorder.restore();
  }
  // No statement of the split layout runs here.
  expect(
    named.filter((table) => table.startsWith("soko_bot_schedule")),
  ).toEqual([]);
  if (OUT) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `${name}.json`), `${canonical(recorder)}\n`);
  }
  return result;
}

/** The runtime accepts a start and has nothing after the cursor. */
function runtime(): SokoBotRuntime {
  return {
    createSession: async () => ({
      sessionId: "session-1",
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
        source: "SCHEDULE",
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

describe.skipIf(!enabled)("a scheduled turn's statements", () => {
  let userId: string;
  let workspaceId: string;
  let botId: string;
  let scheduleId: string;
  let slot: number;

  const plane = () => new SokoBotControlPlane(runtime(), contextBuilder);

  async function run(
    data: Partial<Prisma.SokoBotScheduleRunUncheckedCreateInput>,
  ) {
    slot += 1;
    return prisma.sokoBotScheduleRun.create({
      data: {
        scheduleId,
        scheduledFor: new Date(NOW.getTime() - slot * HOUR),
        status: "CLAIMED",
        attempt: 1,
        leaseToken: RUN_LEASE,
        prompt: PROMPT,
        ...data,
      },
    });
  }

  async function runningTurn(): Promise<string> {
    return (
      await prisma.sokoBotTurn.create({
        data: {
          network: "mainnet",
          sokoBotId: botId,
          requestedByUserId: userId,
          workspaceId,
          source: "SCHEDULE",
          status: "RUNNING",
          clientTurnId: `schedule:${scheduleId}:${randomUUID()}`,
          userMessage: PROMPT,
          capabilityNames: [],
          eveSessionId: "session-1",
          eveTurnId: "eve-turn-1",
          leaseToken: TURN_LEASE,
          leaseExpiresAt: new Date(NOW.getTime() + HOUR),
          deadlineAt: new Date(NOW.getTime() + HOUR),
          startedAt: NOW,
          costUsdMicros: 1_000_000n,
          contextSnapshot: {
            create: {
              generatedAt: NOW,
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
        },
      })
    ).id;
  }

  /** What a drain that died after persisting these events left behind. */
  async function persisted(
    turnId: string,
    events: { type: string; code?: string }[],
  ) {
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
        providerAt: NOW,
      })),
    });
    await prisma.sokoBotTurn.update({
      where: { id: turnId },
      data: { eveStreamIndex: events.length - 1 },
    });
  }

  function start(
    clientTurnId: string,
    reservation: Pick<
      Parameters<SokoBotControlPlane["startTurn"]>[0],
      "scheduleReservation" | "adminScheduleReservation"
    >,
  ) {
    return plane().startTurn({
      network: "mainnet",
      userId,
      workspaceId,
      sokoBotId: botId,
      clientTurnId,
      message: PROMPT,
      ...(reservation.scheduleReservation
        ? {
            source: "SCHEDULE" as const,
            ownScheduleId: scheduleId,
            ownerSchedule: { scheduleId, allowedRoomIds: [] },
          }
        : { source: "ADMIN_RETRY" as const }),
      presetRoute: {
        route: "DELEGATE_TASK",
        capabilities: ["web_fetch"],
        sandbox: true,
        reason: "Scheduled check",
      },
      ...reservation,
    });
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    slot = 0;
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
          nextRunAt: new Date(NOW.getTime() + HOUR),
          consecutiveFailures: 2,
          completedRuns: 2,
        },
      })
    ).id;
  });

  afterEach(async () => {
    while (background.length > 0)
      await Promise.allSettled(background.splice(0));
    beforeRunEnd.run = undefined;
    vi.restoreAllMocks();
    vi.useRealTimers();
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

  it("row 1: a start binds the cron's reservation", async () => {
    const reserved = await run({});
    const started = await recorded("row1-bind", () =>
      start(`schedule:${scheduleId}:row1`, {
        scheduleReservation: {
          runId: reserved.id,
          attempt: 1,
          leaseToken: RUN_LEASE,
        },
      }),
    );
    expect(
      await prisma.sokoBotScheduleRun.findUniqueOrThrow({
        where: { id: reserved.id },
        select: { turnId: true },
      }),
    ).toEqual({ turnId: started.turnId });
  });

  it("row 2: an admin's bound replay checks the run its turn holds", async () => {
    const failed = await run({
      status: "FAILED",
      leaseToken: null,
      errorKind: "provider_down",
      completedAt: NOW,
    });
    const clientTurnId = `admin-retry:${scheduleId}:row2`;
    const first = await start(clientTurnId, {
      adminScheduleReservation: {
        kind: "TERMINAL",
        runId: failed.id,
        expectedStatus: "FAILED",
        expectedAttempt: 1,
        previousTurnId: null,
        expectedPrompt: PROMPT,
      },
    });
    const replayed = await recorded("row2-bound-replay", () =>
      start(clientTurnId, {
        adminScheduleReservation: {
          kind: "BOUND_REPLAY",
          runId: failed.id,
          boundTurnId: first.turnId,
          attempt: 2,
        },
      }),
    );
    expect(replayed.turnId).toBe(first.turnId);
  });

  it("row 3: an admin's retry takes a finished run", async () => {
    const failed = await run({
      status: "FAILED",
      leaseToken: null,
      errorKind: "provider_down",
      completedAt: NOW,
    });
    const started = await recorded("row3-retry", () =>
      start(`admin-retry:${scheduleId}:row3`, {
        adminScheduleReservation: {
          kind: "TERMINAL",
          runId: failed.id,
          expectedStatus: "FAILED",
          expectedAttempt: 1,
          previousTurnId: null,
          expectedPrompt: PROMPT,
        },
      }),
    );
    expect(
      await prisma.sokoBotScheduleRun.findUniqueOrThrow({
        where: { id: failed.id },
        select: { turnId: true, status: true, attempt: true },
      }),
    ).toEqual({ turnId: started.turnId, status: "RUNNING", attempt: 2 });
  });

  it("row 4: a turn no schedule started settles", async () => {
    const turnId = await runningTurn();
    expect(
      await recorded("row4-no-run", () =>
        plane().expireTurn(turnId, TURN_LEASE),
      ),
    ).toBe(true);
  });

  it("row 5: a completed run counts", async () => {
    const turnId = await runningTurn();
    await run({ status: "RUNNING", turnId });
    await persisted(turnId, [
      { type: "turn.completed" },
      { type: "session.waiting" },
    ]);
    await recorded("row5-completed", () =>
      plane().reconcileTurn(turnId, new AbortController().signal, TURN_LEASE),
    );
    expect(
      await prisma.sokoBotSchedule.findUniqueOrThrow({
        where: { id: scheduleId },
        select: { completedRuns: true, consecutiveFailures: true },
      }),
    ).toEqual({ completedRuns: 3, consecutiveFailures: 0 });
  });

  it("row 5: a completed run meets its stop rule", async () => {
    const rootTurnId = randomUUID();
    await prisma.sokoBotSchedule.update({
      where: { id: scheduleId },
      data: {
        authority: jsonInput(
          attenuateForChildWork(
            mintTurnOwnerAuthority({
              turn: {
                id: rootTurnId,
                sokoBotId: botId,
                workspaceId,
                versionId: "v36",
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
              versionId: "v36",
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
    const turnId = await runningTurn();
    await run({ status: "RUNNING", turnId });
    const unstarted = await run({ status: "PENDING", leaseToken: null });
    await persisted(turnId, [
      { type: "turn.completed" },
      { type: "session.waiting" },
    ]);
    await recorded("row5-stop-rule", () =>
      plane().reconcileTurn(turnId, new AbortController().signal, TURN_LEASE),
    );
    expect(
      await prisma.sokoBotScheduleRun.findUniqueOrThrow({
        where: { id: unstarted.id },
        select: { status: true },
      }),
    ).toEqual({ status: "DEAD_LETTER" });
  });

  it("row 6: a failed run counts against its schedule", async () => {
    const turnId = await runningTurn();
    await run({ status: "RUNNING", turnId });
    await persisted(turnId, [
      { type: "session.failed", code: "provider_down" },
    ]);
    await recorded("row6-failed", () =>
      plane().reconcileTurn(turnId, new AbortController().signal, TURN_LEASE),
    );
    expect(
      await prisma.sokoBotSchedule.findUniqueOrThrow({
        where: { id: scheduleId },
        select: { consecutiveFailures: true },
      }),
    ).toEqual({ consecutiveFailures: 3 });
  });

  it("row 7: a platform failure leaves the schedule alone", async () => {
    const turnId = await runningTurn();
    await run({ status: "RUNNING", turnId });
    await recorded("row7-platform", () =>
      plane().expireTurn(turnId, TURN_LEASE),
    );
    expect(
      await prisma.sokoBotSchedule.findUniqueOrThrow({
        where: { id: scheduleId },
        select: { consecutiveFailures: true },
      }),
    ).toEqual({ consecutiveFailures: 2 });
  });

  it("row 8: a lost compare-and-set leaves the run", async () => {
    const turnId = await runningTurn();
    const bound = await run({ status: "RUNNING", turnId });
    beforeRunEnd.run = async (tx) => {
      await tx.sokoBotScheduleRun.update({
        where: { id: bound.id },
        data: { attempt: { increment: 1 } },
      });
    };
    await persisted(turnId, [
      { type: "session.failed", code: "provider_down" },
    ]);
    await recorded("row8-lost", () =>
      plane().reconcileTurn(turnId, new AbortController().signal, TURN_LEASE),
    );
    expect(
      await prisma.sokoBotScheduleRun.findUniqueOrThrow({
        where: { id: bound.id },
        select: { status: true },
      }),
    ).toEqual({ status: "RUNNING" });
  });

  it("row 11: a delivery reads its turn's schedule", async () => {
    const turnId = await runningTurn();
    await run({ status: "RUNNING", turnId });
    const delivery = await prisma.sokoBotDelivery.create({
      data: { turnId, nextAttemptAt: new Date(NOW.getTime() - HOUR) },
    });
    await recorded("row11-delivery", () => deliverSokoBotDelivery(delivery.id));
    expect(
      await prisma.sokoBotDelivery.findUniqueOrThrow({
        where: { id: delivery.id },
        select: { status: true },
      }),
    ).toEqual({ status: "SUPPRESSED" });
  });

  it("row 12: the turn's context and the console read the schedules", async () => {
    const turnId = await runningTurn();
    await run({ status: "RUNNING", turnId });
    const bot = await prisma.sokoBot.findUniqueOrThrow({
      where: { id: botId },
    });
    await recorded("row12-state", () => getSokoBotState(userId, workspaceId));
    await recorded("row12-rhythm", () =>
      scheduleKeyOf({
        source: "SCHEDULE",
        clientTurnId: `schedule:${scheduleId}:row12`,
      }),
    );
    await recorded("row12-standup", () =>
      sokoBotIngestSyncService["ingestBot"](
        {
          id: bot.id,
          userId: bot.userId,
          workspaceId: bot.workspaceId,
          ingestTimezone: bot.ingestTimezone,
          lastBriefingAt: bot.lastBriefingAt,
          mailAutoRead: bot.mailAutoRead,
          versionId: bot.versionId,
        },
        new AbortController().signal,
      ),
    );
    await recorded("row12-checks", () => sokoBotAutomationChecks(botId));
    const listed = await recorded("row12-turns", () =>
      plane().listTurns(userId, workspaceId),
    );
    expect(listed.turns[0]?.scheduleRun).toEqual({
      schedule: { name: "Hourly check", systemKey: null },
    });
    const read = await recorded("row12-turn", () =>
      plane().getTurn(userId, turnId),
    );
    expect(read.scheduleRun).toEqual({
      schedule: { name: "Hourly check", systemKey: null },
    });
  });
});
