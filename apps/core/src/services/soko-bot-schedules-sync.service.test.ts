import {
  SOKO_BOT_SYSTEM_SCHEDULES,
  sokoBotSystemSchedulePrompt,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const {
  computeNextRunMock,
  dueScheduleFindFirstMock,
  getEnvMock,
  reconcileTurnMock,
  runCreateMock,
  runFindFirstMock,
  runUpdateManyMock,
  scheduleUpdateMock,
  scheduleUpdateManyMock,
  startTurnMock,
  transactionMock,
  turnFindUniqueMock,
  proactiveGateMock,
} = vi.hoisted(() => ({
  computeNextRunMock: vi.fn(),
  dueScheduleFindFirstMock: vi.fn(),
  getEnvMock: vi.fn(),
  reconcileTurnMock: vi.fn(),
  runCreateMock: vi.fn(),
  runFindFirstMock: vi.fn(),
  runUpdateManyMock: vi.fn(),
  scheduleUpdateMock: vi.fn(),
  scheduleUpdateManyMock: vi.fn(),
  startTurnMock: vi.fn(),
  transactionMock: vi.fn(),
  turnFindUniqueMock: vi.fn(),
  proactiveGateMock: vi.fn(),
}));

vi.mock("@/config/env", () => ({ getEnv: getEnvMock }));
const { beatDatabaseNow } = vi.hoisted(() => ({
  beatDatabaseNow: vi.fn(async () => new Date()),
}));
vi.mock("@/lib/db/database-now", () => ({ databaseNow: beatDatabaseNow }));
vi.mock("@/services/soko-bot-proactive.service", () => ({
  proactiveGate: proactiveGateMock,
  buildSystemBeatMessage: vi.fn(),
  stageSokoBotNudges: vi.fn(),
  isIdleSokoBot: vi.fn(async () => false),
}));
vi.mock("@/helpers/cron", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/cron")>()),
  computeNextRunWithMinimumInterval: computeNextRunMock,
}));
const { queryRawMock, runChangeFindManyMock } = vi.hoisted(() => ({
  queryRawMock: vi.fn(),
  runChangeFindManyMock: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: transactionMock,
    sokoBotSchedule: {
      findFirst: dueScheduleFindFirstMock,
      update: scheduleUpdateMock,
      updateMany: scheduleUpdateManyMock,
    },
    sokoBotScheduleRun: {
      findFirst: runFindFirstMock,
      update: vi.fn(),
      updateMany: runUpdateManyMock,
    },
    sokoBotTurn: { findUnique: turnFindUniqueMock },
    sokoBot: { findUnique: botFindUniqueMock },
    member: { findMany: memberFindManyMock },
    workspace: { findUnique: workspaceFindUniqueMock },
    chatRoom: { findMany: chatRoomFindManyMock },
  },
}));
const {
  botFindUniqueMock,
  memberFindManyMock,
  workspaceFindUniqueMock,
  chatRoomFindManyMock,
} = vi.hoisted(() => ({
  botFindUniqueMock: vi.fn(),
  memberFindManyMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  chatRoomFindManyMock: vi.fn(),
}));
vi.mock("@/services/soko-bot-control-plane.service", () => ({
  SokoBotBusyError: class SokoBotBusyError extends Error {},
  SokoBotNoDestinationError: class SokoBotNoDestinationError extends Error {},
  SokoBotNotFoundError: class SokoBotNotFoundError extends Error {},
  SokoBotRetryableStartError: class SokoBotRetryableStartError extends Error {},
  sokoBotControlPlane: {
    reconcileTurn: reconcileTurnMock,
    startTurn: startTurnMock,
  },
}));

import { conflict } from "@/helpers/error";
import { CONCURRENCY_CONFLICT_KIND } from "@/lib/db/transaction";
import { SokoBotRuntimeUnavailableError } from "@/lib/soko-bot/runtime-errors";
import { buildCustomSchedulePrompt } from "@/lib/soko-bot/schedule-novelty";
import { PERSON_SCHEDULE_CAPABILITIES } from "@/lib/soko-bot/system-routes";
import { SokoBotBillingAccessError } from "@/services/soko-bot-billing.service";
import {
  SokoBotBusyError,
  SokoBotNoDestinationError,
  SokoBotRetryableStartError,
} from "@/services/soko-bot-control-plane.service";
import { buildSystemBeatMessage } from "@/services/soko-bot-proactive.service";
import {
  isPlatformTurnFailure,
  MAX_CONSECUTIVE_SCHEDULE_FAILURES,
} from "@/services/soko-bot-schedule.service";
import {
  SokoBotSchedulesSyncService,
  scheduleRunPrompt,
  sokoBotScheduleClientTurnId,
} from "@/services/soko-bot-schedules-sync.service";
import { expectCoreLog } from "@/test/core-log";
import { testNetworkScope } from "@/test-fixtures/network-scope";

function continueFor(maxChecks: number) {
  let checks = 0;
  return () => checks++ < maxChecks;
}

const scheduledFor = new Date("2026-08-17T12:00:00.000Z");
const dueSchedule = {
  id: "01960001-0001-7001-8001-000000000001",
  requestedByUserId: "user_1",
  sokoBot: { userId: "user_1" as string | null },
  workspaceId: "01960001-0001-7001-8001-000000000002",
  // The schedule's own bot runs it: Joseph's schedules never reach a Cuso
  // that lives in the same workspace, and Cuso's never reach Joseph.
  sokoBotId: "01960001-0001-7001-8001-0000000000b0",
  cronExpression: "0 * * * * *",
  timezone: "UTC",
  name: "Hourly review",
  prompt: "Review active work",
  nextRunAt: scheduledFor,
  consecutiveFailures: 0,
  capabilityNames: [] as string[],
  systemKey: null as string | null,
  runOnce: false,
  taskId: null as string | null,
  jobId: null as string | null,
};
const personalBot = {
  userId: dueSchedule.requestedByUserId,
  createdByUserId: dueSchedule.requestedByUserId,
  workspace: { organizationId: null },
};
const claimedRun = {
  id: "01960001-0001-7001-8001-000000000003",
  attempt: 1,
  prompt: dueSchedule.prompt,
  turnId: null,
  leaseToken: "lease_1",
  leaseExpiresAt: new Date("2026-08-17T12:05:00.000Z"),
};

function expiredClaimedRun(overrides: Record<string, unknown> = {}) {
  return {
    id: claimedRun.id,
    attempt: 1,
    scheduledFor,
    prompt: dueSchedule.prompt,
    turnId: null,
    leaseToken: "expired-lease",
    leaseExpiresAt: new Date(0),
    status: "CLAIMED",
    scheduleId: dueSchedule.id,
    schedule: dueSchedule,
    ...overrides,
  };
}

describe("sokoBotScheduleClientTurnId", () => {
  it("is stable across retry attempts", () => {
    expect(sokoBotScheduleClientTurnId(dueSchedule.id, scheduledFor)).toBe(
      `schedule:${dueSchedule.id}:2026-08-17T12:00:00.000Z`,
    );
    expect(
      sokoBotScheduleClientTurnId(dueSchedule.id, scheduledFor),
    ).not.toContain("attempt");
  });
});

/** The alert a schedule that switched itself off raises, naming it. */
function expectScheduleDisabledAlert() {
  const alerts = expectCoreLog(
    "error",
    "A Soko Bot schedule switched itself off",
  );
  onTestFinished(() => {
    expect(alerts[0]?.event).toMatchObject({
      schedule: { id: dueSchedule.id, systemKey: dueSchedule.systemKey },
    });
  });
}

describe("isPlatformTurnFailure", () => {
  it("names provider, gateway and runtime failures, never the schedule's own", () => {
    for (const kind of [
      "GatewayInternalServerError",
      "AI_RetryError",
      "busy",
      "start_aborted",
      "runtime_start_failed",
      "runner_exited",
      "sandbox_launch_failed",
    ])
      expect(isPlatformTurnFailure(kind)).toBe(true);
    for (const kind of [null, "validation", "action_failed", "not_found"])
      expect(isPlatformTurnFailure(kind)).toBe(false);
  });
});

describe("SokoBotSchedulesSyncService", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: true });
    proactiveGateMock.mockResolvedValue({ ok: true, usedToday: 0, limit: 20 });
    runFindFirstMock.mockResolvedValue(null);
    dueScheduleFindFirstMock.mockResolvedValue(dueSchedule);
    computeNextRunMock.mockReturnValue(new Date("2026-08-17T13:00:00.000Z"));
    scheduleUpdateManyMock.mockResolvedValue({ count: 1 });
    scheduleUpdateMock.mockResolvedValue({});
    runCreateMock.mockResolvedValue(claimedRun);
    runUpdateManyMock.mockResolvedValue({ count: 1 });
    transactionMock.mockImplementation(
      async (operation: ((tx: unknown) => unknown) | Promise<unknown>[]) =>
        Array.isArray(operation)
          ? Promise.all(operation)
          : operation({
              $queryRaw: queryRawMock,
              sokoBotScheduleRunChange: { findMany: runChangeFindManyMock },
              sokoBotSchedule: {
                findFirst: dueScheduleFindFirstMock,
                update: scheduleUpdateMock,
                updateMany: scheduleUpdateManyMock,
              },
              sokoBotScheduleRun: {
                create: runCreateMock,
                updateMany: runUpdateManyMock,
              },
              workspace: {
                findFirst: vi.fn().mockResolvedValue({
                  id: dueSchedule.workspaceId,
                  organizationId: null,
                }),
              },
            }),
    );
    startTurnMock.mockResolvedValue({ turnId: "turn_1", status: "RUNNING" });
    botFindUniqueMock.mockResolvedValue(personalBot);
    runChangeFindManyMock.mockResolvedValue([]);
  });

  it("walks on past runs skipped or moved from the Calendar, under the schedule lock", async () => {
    // Every minute: 12:01 is skipped, 12:03 moved to 12:01:30.
    const dateNow = vi
      .spyOn(Date, "now")
      .mockReturnValue(new Date("2026-08-17T12:00:30.000Z").getTime());
    computeNextRunMock.mockReturnValue(new Date("2026-08-17T12:01:00.000Z"));
    runChangeFindManyMock.mockResolvedValue([
      { originalAt: new Date("2026-08-17T12:01:00.000Z"), scheduledAt: null },
      {
        originalAt: new Date("2026-08-17T12:03:00.000Z"),
        scheduledAt: new Date("2026-08-17T12:01:30.000Z"),
      },
    ]);

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(queryRawMock.mock.invocationCallOrder[0]).toBeLessThan(
      runChangeFindManyMock.mock.invocationCallOrder[0] ?? 0,
    );
    expect(runChangeFindManyMock).toHaveBeenCalledWith({
      where: { scheduleId: dueSchedule.id },
      select: { originalAt: true, scheduledAt: true },
    });
    expect(scheduleUpdateManyMock).toHaveBeenCalledWith({
      where: { id: dueSchedule.id, enabled: true, nextRunAt: scheduledFor },
      data: {
        nextRunAt: new Date("2026-08-17T12:01:30.000Z"),
        lastRunAt: scheduledFor,
      },
    });
    dateNow.mockRestore();
  });

  it("keeps a moved run whose time passed before a late claim", async () => {
    // Claimed at 12:05 for 12:00; 14:00 was moved to 12:01, already due.
    const dateNow = vi
      .spyOn(Date, "now")
      .mockReturnValue(new Date("2026-08-17T12:05:00.000Z").getTime());
    runChangeFindManyMock.mockResolvedValue([
      {
        originalAt: new Date("2026-08-17T14:00:00.000Z"),
        scheduledAt: new Date("2026-08-17T12:01:00.000Z"),
      },
    ]);

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(scheduleUpdateManyMock).toHaveBeenCalledWith({
      where: { id: dueSchedule.id, enabled: true, nextRunAt: scheduledFor },
      data: {
        nextRunAt: new Date("2026-08-17T12:01:00.000Z"),
        lastRunAt: scheduledFor,
      },
    });
    dateNow.mockRestore();
  });

  it("takes no Calendar lock for a built-in rhythm, which has no run changes", async () => {
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      systemKey: "standup",
    });
    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );
    // Claimed all the same, without the lock.
    expect(scheduleUpdateManyMock).toHaveBeenCalled();
    expect(queryRawMock).not.toHaveBeenCalled();
    expect(runChangeFindManyMock).not.toHaveBeenCalled();
  });

  it("omits ownerSchedule for built-in rhythms, system-origin custom schedules, and shared bots", async () => {
    botFindUniqueMock.mockResolvedValue({
      id: dueSchedule.sokoBotId,
      userId: dueSchedule.requestedByUserId,
      workspaceId: dueSchedule.workspaceId,
      ingestTimezone: "UTC",
      followWholeBoard: true,
    });
    vi.mocked(buildSystemBeatMessage).mockResolvedValue({
      message: "Stand-up.",
      nudgeKeys: [],
      skip: false,
    });
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      systemKey: "standup",
    });
    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );
    expect(startTurnMock).toHaveBeenCalledTimes(1);
    expect(startTurnMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "ownerSchedule",
    );

    startTurnMock.mockClear();
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      authority: {
        version: 1,
        grantId: "grant-sys",
        origin: "system",
        sokoBotId: dueSchedule.sokoBotId,
        workspaceId: dueSchedule.workspaceId,
        ownerUserId: null,
        rootTurnId: null,
        scheduleId: dueSchedule.id,
        targetScope: { kind: "workspace" },
        scope: "read_only",
        socialMode: "none",
        stopRule: { mode: "never" },
      },
    });
    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );
    expect(startTurnMock).toHaveBeenCalledTimes(1);
    expect(startTurnMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "ownerSchedule",
    );

    startTurnMock.mockClear();
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      sokoBot: { userId: null },
    });
    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );
    expect(startTurnMock).toHaveBeenCalledTimes(1);
    expect(startTurnMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "ownerSchedule",
    );
  });

  it("pins verified ownerSchedule policy and destination room IDs for owner_ui custom schedules", async () => {
    const everyoneRoomId = "01960001-0001-7001-8001-000000000101";
    const financeRoomId = "01960001-0001-7001-8001-000000000102";
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
    chatRoomFindManyMock.mockResolvedValue([
      {
        id: everyoneRoomId,
        name: "Everyone",
        slug: "everyone",
        kind: "channel",
        discoverability: "public",
        sokoBotMembers: [{ sokoBotId: dueSchedule.sokoBotId }],
      },
      {
        id: financeRoomId,
        name: "Finance",
        slug: "finance",
        kind: "channel",
        discoverability: "private",
        sokoBotMembers: [{ sokoBotId: dueSchedule.sokoBotId }],
      },
    ]);
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      prompt: "Read #Finance and post today's PR roundup to #Everyone.",
      authority: {
        version: 1,
        grantId: "grant-owner-ui",
        origin: "owner_ui",
        sokoBotId: dueSchedule.sokoBotId,
        workspaceId: dueSchedule.workspaceId,
        ownerUserId: dueSchedule.requestedByUserId,
        rootTurnId: null,
        scheduleId: dueSchedule.id,
        targetScope: { kind: "workspace" },
        scope: "owner_writes",
        socialMode: "draft_only",
        stopRule: { mode: "never" },
      },
    });
    runCreateMock.mockResolvedValue({
      ...claimedRun,
      prompt: "Read #Finance and post today's PR roundup to #Everyone.",
    });

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(startTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "SCHEDULE",
        ownerSchedule: {
          scheduleId: dueSchedule.id,
          allowedRoomIds: [everyoneRoomId],
        },
      }),
    );
  });

  it("withholds room delivery and does not overwrite a historical null prompt on pending-run recovery", async () => {
    const financeRoomId = "01960000-0000-7000-8000-000000000022";
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
    chatRoomFindManyMock.mockResolvedValue([
      {
        id: financeRoomId,
        name: "Finance",
        slug: "finance",
        kind: "channel",
        discoverability: "private",
        sokoBotMembers: [{ sokoBotId: dueSchedule.sokoBotId }],
      },
    ]);
    const historicalRun = expiredClaimedRun({
      prompt: null,
      turnId: null,
      schedule: {
        ...dueSchedule,
        prompt: "Later edit: post the roundup to #Finance.",
        authority: {
          version: 1,
          grantId: "grant-owner-ui",
          origin: "owner_ui",
          sokoBotId: dueSchedule.sokoBotId,
          workspaceId: dueSchedule.workspaceId,
          ownerUserId: dueSchedule.requestedByUserId,
          rootTurnId: null,
          scheduleId: dueSchedule.id,
          targetScope: { kind: "workspace" },
          scope: "owner_writes",
          socialMode: "draft_only",
          stopRule: { mode: "never" },
        },
      },
    });
    runFindFirstMock.mockResolvedValue(historicalRun);
    dueScheduleFindFirstMock.mockResolvedValue(null);

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    // Pending-run recovery must not copy the live edited prompt into the historical row.
    const updateCall = runUpdateManyMock.mock.calls[0]?.[0];
    expect(updateCall?.data).not.toHaveProperty("prompt");
    // Room delivery is strictly withheld for the historical occurrence, and
    // scheduleReservation explicitly carries `expectedPrompt: null` so
    // `bindScheduleReservation` matches the legacy null prompt row instead of
    // throwing a lease-replaced error against the execution message.
    expect(startTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "SCHEDULE",
        ownerSchedule: {
          scheduleId: dueSchedule.id,
          allowedRoomIds: [],
        },
        scheduleReservation: expect.objectContaining({
          runId: historicalRun.id,
          expectedPrompt: null,
        }),
      }),
    );

    // A historical pending run created BEFORE a later owner restoration's
    // `authority.issuedAt` stays non-owner (omits `ownerSchedule`).
    startTurnMock.mockClear();
    const olderThanAuthority = expiredClaimedRun({
      prompt: "Post roundup to #Finance.",
      turnId: null,
      createdAt: new Date("2026-11-28T10:00:00.000Z"),
      schedule: {
        ...dueSchedule,
        prompt: "Post roundup to #Finance.",
        authority: {
          version: 1,
          grantId: "grant-owner-ui",
          origin: "owner_ui",
          sokoBotId: dueSchedule.sokoBotId,
          workspaceId: dueSchedule.workspaceId,
          ownerUserId: dueSchedule.requestedByUserId,
          rootTurnId: null,
          scheduleId: dueSchedule.id,
          targetScope: { kind: "workspace" },
          scope: "owner_writes",
          socialMode: "draft_only",
          stopRule: { mode: "never" },
          issuedAt: "2026-11-29T10:00:00.000Z",
        },
      },
    });
    runFindFirstMock.mockResolvedValue(olderThanAuthority);
    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );
    expect(startTurnMock).toHaveBeenCalledTimes(1);
    expect(startTurnMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "ownerSchedule",
    );
  });

  it("immediately enqueues a fresh turn for reconciliation", async () => {
    const enqueueReconciliation = vi.fn();
    startTurnMock.mockResolvedValue({
      turnId: "turn_1",
      status: "RUNNING",
      reconciliationLeaseToken: "turn-lease-1",
    });
    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
        enqueueReconciliation,
      },
    );

    expect(result).toEqual({
      claimed: 1,
      runIds: [expect.any(String)],
      completed: 0,
      failed: 0,
      deferred: 1,
    });
    // Legacy null-authority schedule fails closed and omits ownerSchedule (Codex #2).
    expect(startTurnMock).toHaveBeenCalledWith({
      network: "mainnet",
      userId: dueSchedule.requestedByUserId,
      workspaceId: dueSchedule.workspaceId,
      sokoBotId: dueSchedule.sokoBotId,
      clientTurnId: sokoBotScheduleClientTurnId(dueSchedule.id, scheduledFor),
      message: buildCustomSchedulePrompt({
        schedulePrompt: dueSchedule.prompt,
        lastDelivered: null,
      }),
      source: "SCHEDULE",
      ownScheduleId: dueSchedule.id,
      presetRoute: expect.objectContaining({
        route: "DELEGATE_TASK",
        capabilities: PERSON_SCHEDULE_CAPABILITIES,
      }),
      scheduleReservation: {
        runId: claimedRun.id,
        attempt: claimedRun.attempt,
        leaseToken: expect.any(String),
      },
    });
    expect(enqueueReconciliation).toHaveBeenCalledWith({
      turnId: "turn_1",
      leaseToken: "turn-lease-1",
    });
    expect(runUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: claimedRun.id,
        status: "CLAIMED",
        attempt: claimedRun.attempt,
        leaseToken: expect.any(String),
        turnId: "turn_1",
      },
      data: { status: "RUNNING" },
    });
  });

  it("links a scheduled duplicate without enqueueing a drain", async () => {
    const enqueueReconciliation = vi.fn();
    startTurnMock.mockResolvedValue({
      turnId: "turn_1",
      status: "RUNNING",
      duplicate: true,
    });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
        enqueueReconciliation,
      },
    );

    expect(result).toMatchObject({ deferred: 1, failed: 0 });
    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "RUNNING" } }),
    );
    expect(enqueueReconciliation).not.toHaveBeenCalled();
  });

  it("runs a follow-up the bot wrote with its writing turn's tools", async () => {
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      capabilityNames: ["create_table", "write_table_rows", "bash"],
    });
    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );
    expect(startTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        presetRoute: expect.objectContaining({
          capabilities: ["create_table", "write_table_rows", "bash"],
          sandbox: true,
        }),
      }),
    );
  });

  it.each([null, "meeting-prep"])(
    "runs a shared bot's %s schedule for nobody, whoever asked for it",
    async (systemKey) => {
      botFindUniqueMock.mockResolvedValue({
        id: "bot_1",
        name: "Team bot",
        userId: null,
        createdByUserId: "creator_1",
        workspaceId: dueSchedule.workspaceId,
        ingestTimezone: "UTC",
        followWholeBoard: false,
        workspace: { organizationId: "org_1" },
      });
      vi.mocked(buildSystemBeatMessage).mockResolvedValue({
        message: "Meeting prep.",
        nudgeKeys: [],
        skip: false,
      });
      dueScheduleFindFirstMock.mockResolvedValue({
        ...dueSchedule,
        sokoBotId: "bot_1",
        sokoBot: { userId: null },
        systemKey,
      });

      await new SokoBotSchedulesSyncService().syncDueSchedules(
        testNetworkScope(),
        {
          shouldContinue: continueFor(1),
        },
      );

      expect(startTurnMock).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: null,
          sokoBotId: "bot_1",
          source: "SCHEDULE",
        }),
      );
    },
  );

  it("runs a Cuso rhythm with his own registry prompt, his dream included", async () => {
    const databaseTime = new Date("2026-08-17T12:01:23.000Z");
    beatDatabaseNow.mockResolvedValueOnce(databaseTime);
    botFindUniqueMock.mockResolvedValue({
      id: "bot_1",
      name: "Cuso",
      userId: null,
      createdByUserId: "creator_1",
      workspaceId: dueSchedule.workspaceId,
      ingestTimezone: "UTC",
      followWholeBoard: false,
      versionId: "cmo-v1",
      workspace: { organizationId: "org_1" },
    });
    vi.mocked(buildSystemBeatMessage).mockResolvedValue({
      message: "Dreaming.",
      nudgeKeys: [],
      skip: false,
    });
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      sokoBotId: "bot_1",
      sokoBot: { userId: null },
      systemKey: "dreaming",
      prompt: "An old stored prompt",
    });

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    const [beat] = vi.mocked(buildSystemBeatMessage).mock.calls[0] ?? [];
    expect(beat?.prompt).toContain("your daily run does that");
    expect(beat?.prompt).not.toContain("stand-up");
    expect(beat?.now).toEqual(databaseTime);
  });

  it("completes a quiet built-in rhythm without starting a turn", async () => {
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      sokoBotId: "bot_1",
      systemKey: "meeting-prep",
    });
    botFindUniqueMock.mockResolvedValue({
      id: "bot_1",
      userId: "user_1",
      workspaceId: dueSchedule.workspaceId,
      ingestTimezone: "UTC",
      followWholeBoard: true,
    });
    vi.mocked(buildSystemBeatMessage).mockResolvedValue({
      message: "Meeting prep.",
      nudgeKeys: [],
      skip: true,
    });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(startTurnMock).not.toHaveBeenCalled();
    expect(proactiveGateMock).not.toHaveBeenCalled();
    expect(result.completed).toBe(1);
    expect(vi.mocked(buildSystemBeatMessage).mock.calls[0]?.[0].now).toEqual(
      scheduledFor,
    );
  });

  it.each([
    { userId: "user_1", shared: false },
    { userId: null, shared: true },
  ])(
    "briefs a built-in rhythm with its own prompt (shared: $shared)",
    async ({ userId, shared }) => {
      dueScheduleFindFirstMock.mockResolvedValue({
        ...dueSchedule,
        sokoBotId: "bot_1",
        systemKey: "standup",
      });
      botFindUniqueMock.mockResolvedValue({
        id: "bot_1",
        userId,
        projectId: null,
        workspaceId: dueSchedule.workspaceId,
        ingestTimezone: "UTC",
        followWholeBoard: false,
      });
      vi.mocked(buildSystemBeatMessage).mockResolvedValue({
        message: "Standup.",
        nudgeKeys: [],
        skip: true,
      });

      await new SokoBotSchedulesSyncService().syncDueSchedules(
        testNetworkScope(),
        {
          shouldContinue: continueFor(1),
        },
      );

      const standup = SOKO_BOT_SYSTEM_SCHEDULES.find(
        (schedule) => schedule.key === "standup",
      );
      if (!standup) throw new Error("no stand-up rhythm");
      expect(vi.mocked(buildSystemBeatMessage).mock.calls[0]?.[0].prompt).toBe(
        sokoBotSystemSchedulePrompt(standup, shared),
      );
    },
  );

  it("snapshots the occurrence prompt when claiming a due schedule", async () => {
    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(runCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        prompt: scheduleRunPrompt(dueSchedule, {
          ownerAuthorization: { kind: "standard" },
        }),
      }),
    });
  });

  it("tells a run which schedule it is, and keeps legacy null-authority schedules running until an owner opts in", () => {
    // Recurring work keeps its schedule: only the owner ends it.
    expect(scheduleRunPrompt(dueSchedule)).toBe(
      `[Schedule "Hourly review" (scheduleId ${dueSchedule.id}). It repeats (cron "0 * * * * *", UTC) and keeps running: only the owner ends it. Never delete or switch it off; if it looks done or outdated, say so and let the owner decide.]\n\nReview active work`,
    );
    // Legacy null-authority schedule keeps running even when its prompt text
    // mentions removal; the owner must opt in with a typed stop rule.
    expect(
      scheduleRunPrompt({
        ...dueSchedule,
        prompt: "Check SOK-12. Delete this schedule once Mira is done.",
      }),
    ).toContain("keeps running: only the owner ends it");
    expect(
      scheduleRunPrompt({ ...dueSchedule, runOnce: true, taskId: "task-9" }),
    ).toContain(
      "It runs once; Core removes it after this run. It watches Task task-9; Core removes it once that Task finishes.]",
    );
    expect(scheduleRunPrompt({ ...dueSchedule, systemKey: "standup" })).toBe(
      "Review active work",
    );
  });

  it("describes persisted OwnerAuthority stop rules instead of parsing the prompt text", () => {
    const baseAuthority = {
      version: 1 as const,
      grantId: "grant-1",
      origin: "owner_chat" as const,
      sokoBotId: dueSchedule.sokoBotId,
      workspaceId: dueSchedule.workspaceId,
      ownerUserId: dueSchedule.requestedByUserId,
      rootTurnId: "turn-root",
      targetScope: { kind: "workspace" as const },
      scheduleId: dueSchedule.id,
      scope: "owner_writes" as const,
      socialMode: "draft_only" as const,
    };

    // Persisted stopRule: never overrides English removal text in the prompt.
    expect(
      scheduleRunPrompt({
        ...dueSchedule,
        prompt: "Check SOK-12. Delete this schedule once Mira is done.",
        authority: { ...baseAuthority, stopRule: { mode: "never" } },
      }),
    ).toContain("keeps running: only the owner ends it");

    // Typed ends_after_runs stops automatically on successful settlement.
    expect(
      scheduleRunPrompt({
        ...dueSchedule,
        prompt: "Vérifie le statut chaque lundi.",
        authority: {
          ...baseAuthority,
          stopRule: {
            mode: "ends_after_runs",
            scheduleId: dueSchedule.id,
            maxRuns: 3,
          },
        },
      }),
    ).toContain(
      "Its owner stop rule ends it automatically after 3 successful runs; do not delete or switch it off yourself.",
    );

    // Typed ends_on and when_target_settled render cleanly.
    expect(
      scheduleRunPrompt({
        ...dueSchedule,
        authority: {
          ...baseAuthority,
          stopRule: {
            mode: "ends_on",
            scheduleId: dueSchedule.id,
            endsOn: "2026-12-01T00:00:00.000Z",
          },
        },
      }),
    ).toContain(
      `Its owner stop rule allows ending it on or after 2026-12-01T00:00:00.000Z`,
    );
    expect(
      scheduleRunPrompt({
        ...dueSchedule,
        authority: {
          ...baseAuthority,
          stopRule: {
            mode: "when_target_settled",
            scheduleId: dueSchedule.id,
            targetKind: "task",
            targetId: "task-9",
          },
        },
      }),
    ).toContain(
      `Its owner stop rule allows ending it once Task task-9 is settled`,
    );

    // Unverifiable owner_authorized_stop and malformed non-null authority fail closed.
    expect(
      scheduleRunPrompt({
        ...dueSchedule,
        prompt: "Delete this schedule once done.",
        authority: {
          ...baseAuthority,
          stopRule: {
            mode: "owner_authorized_stop",
            scheduleId: dueSchedule.id,
            condition: "When invoice paid",
          },
        },
      }),
    ).toContain("keeps running: only the owner ends it");
    expect(
      scheduleRunPrompt({
        ...dueSchedule,
        prompt: "Delete this schedule once done.",
        authority: { malformed: true },
      }),
    ).toContain("keeps running: only the owner ends it");
  });

  it("settles a run when startTurn returns an already-terminal duplicate", async () => {
    startTurnMock.mockResolvedValue({ turnId: "turn_1", status: "COMPLETED" });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result.completed).toBe(1);
    expect(result.failed).toBe(0);
    expect(reconcileTurnMock).not.toHaveBeenCalled();
  });

  it("backs off a transient terminal duplicate instead of consuming it as a successful start", async () => {
    startTurnMock.mockResolvedValue({
      turnId: "turn_1",
      status: "FAILED",
      duplicate: true,
      errorKind: "runtime_start_ambiguous",
    });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ failed: 0, deferred: 1 });
    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "CLAIMED",
          attempt: claimedRun.attempt,
        }),
        data: expect.objectContaining({
          status: "PENDING",
          errorKind: "runtime_transient",
          leaseExpiresAt: expect.any(Date),
        }),
      }),
    );
  });

  it("atomically resets failures when a reclaimed duplicate already completed", async () => {
    const expired = expiredClaimedRun({
      schedule: { ...dueSchedule, consecutiveFailures: 3 },
    });
    runFindFirstMock.mockResolvedValue(expired);
    dueScheduleFindFirstMock.mockResolvedValue(null);
    runUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    startTurnMock.mockResolvedValue({
      turnId: "turn_duplicate",
      status: "COMPLETED",
      duplicate: true,
    });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ completed: 1, failed: 0, deferred: 0 });
    expect(runUpdateManyMock).toHaveBeenNthCalledWith(3, {
      where: {
        id: expired.id,
        status: "CLAIMED",
        attempt: 2,
        leaseToken: expect.any(String),
      },
      data: expect.objectContaining({
        status: "COMPLETED",
        turnId: "turn_duplicate",
        leaseToken: null,
        leaseExpiresAt: null,
      }),
    });
    expect(scheduleUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: dueSchedule.id },
        data: {
          consecutiveFailures: 0,
          completedRuns: { increment: 1 },
        },
      }),
    );
  });

  it("stops an ends_after_runs schedule only on successful settlement: a failed final occurrence stays enabled until its retry succeeds, and monthly runs survive the 7-day purge", async () => {
    const monthlyAuthority = {
      version: 1 as const,
      grantId: "grant-monthly",
      origin: "owner_chat" as const,
      sokoBotId: dueSchedule.sokoBotId,
      workspaceId: dueSchedule.workspaceId,
      ownerUserId: dueSchedule.requestedByUserId,
      rootTurnId: "turn-root",
      targetScope: { kind: "workspace" as const },
      scheduleId: dueSchedule.id,
      scope: "owner_writes" as const,
      socialMode: "draft_only" as const,
      stopRule: {
        mode: "ends_after_runs" as const,
        scheduleId: dueSchedule.id,
        maxRuns: 2,
      },
    };
    const state = {
      id: dueSchedule.id,
      sokoBotId: dueSchedule.sokoBotId,
      workspaceId: dueSchedule.workspaceId,
      enabled: true,
      consecutiveFailures: 0,
      completedRuns: 0,
      authority: monthlyAuthority,
      sokoBot: {
        userId: "user_1" as string | null,
        archivedAt: null as Date | null,
        status: "RUNNING",
        adminPausedAt: null as Date | null,
        projectId: null as string | null,
        versionId: "v39" as string | null,
      },
    };
    scheduleUpdateMock.mockImplementation(
      async ({
        data,
      }: {
        data: {
          enabled?: boolean;
          consecutiveFailures?: number | { increment: number };
          completedRuns?: { increment: number };
        };
      }) => {
        if (data.enabled !== undefined) state.enabled = data.enabled;
        if (typeof data.consecutiveFailures === "number") {
          state.consecutiveFailures = data.consecutiveFailures;
        } else if (data.consecutiveFailures?.increment) {
          state.consecutiveFailures += data.consecutiveFailures.increment;
        }
        if (data.completedRuns?.increment) {
          state.completedRuns += data.completedRuns.increment;
        }
        return { ...state };
      },
    );

    // Month 1 settles COMPLETED: completedRuns becomes 1 (< 2), schedule stays enabled.
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      authority: monthlyAuthority,
    });
    startTurnMock.mockResolvedValueOnce({
      turnId: "turn_month_1",
      status: "COMPLETED",
    });
    const month1 = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );
    expect(month1.completed).toBe(1);
    expect(state.completedRuns).toBe(1);
    expect(state.enabled).toBe(true);

    // After 7 days the run retention purge deletes month 1's SokoBotScheduleRun
    // rows, leaving zero prior run rows; durable state.completedRuns stays 1.
    // Month 2 attempt 1 FAILS: completedRuns does NOT increment and schedule stays enabled.
    startTurnMock.mockResolvedValueOnce({
      turnId: "turn_month_2_fail",
      status: "FAILED",
    });
    const month2Fail = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      { shouldContinue: continueFor(1) },
    );
    expect(month2Fail.failed).toBe(1);
    expect(state.completedRuns).toBe(1);
    expect(state.enabled).toBe(true);

    // Month 2 retry settles COMPLETED: durable completedRuns reaches 2 >= maxRuns
    // (surviving the 7-day purge of month 1's run row) and disables the schedule atomically.
    startTurnMock.mockResolvedValueOnce({
      turnId: "turn_month_2_retry",
      status: "COMPLETED",
    });
    const month2Retry =
      await new SokoBotSchedulesSyncService().syncDueSchedules(
        testNetworkScope(),
        {
          shouldContinue: continueFor(1),
        },
      );
    expect(month2Retry.completed).toBe(1);
    expect(state.completedRuns).toBe(2);
    expect(state.enabled).toBe(false);
    // Settlement fences any unstarted PENDING/CLAIMED occurrence queued while the final run ran.
    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          scheduleId: dueSchedule.id,
          status: { in: ["PENDING", "CLAIMED"] },
          turnId: null,
        },
        data: expect.objectContaining({
          status: "DEAD_LETTER",
          errorKind: "schedule_stop_rule_met",
        }),
      }),
    );
    // Recovery only reclaims unstarted runs on enabled or one-time schedules.
    expect(runFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            {
              OR: [
                { turnId: { not: null } },
                { schedule: { enabled: true } },
                { schedule: { runOnce: true } },
              ],
            },
          ]),
        }),
      }),
    );
  });

  it("atomically disables after reclaimed duplicate terminal failure exhausts budget", async () => {
    expectScheduleDisabledAlert();
    const expired = expiredClaimedRun({
      schedule: {
        ...dueSchedule,
        consecutiveFailures: MAX_CONSECUTIVE_SCHEDULE_FAILURES - 1,
      },
    });
    runFindFirstMock.mockResolvedValue(expired);
    dueScheduleFindFirstMock.mockResolvedValue(null);
    runUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    startTurnMock.mockResolvedValue({
      turnId: "turn_duplicate",
      status: "FAILED",
      duplicate: true,
    });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ completed: 0, failed: 1, deferred: 0 });
    expect(scheduleUpdateMock).toHaveBeenCalledWith({
      where: { id: dueSchedule.id },
      data: {
        consecutiveFailures: { increment: 1 },
        enabled: false,
      },
    });
  });

  it.each([
    "runner_exited",
    "sandbox_launch_failed",
    "GatewayInternalServerError",
    "AI_StreamProviderError",
    "turn_deadline_exceeded",
    "runtime_stream_interrupted",
  ])(
    "does not count a turn the platform failed (%s) toward switching the schedule off",
    async (errorKind) => {
      runFindFirstMock.mockResolvedValue(
        expiredClaimedRun({
          schedule: {
            ...dueSchedule,
            consecutiveFailures: MAX_CONSECUTIVE_SCHEDULE_FAILURES - 1,
          },
        }),
      );
      dueScheduleFindFirstMock.mockResolvedValue(null);
      startTurnMock.mockResolvedValue({
        turnId: "turn_failed",
        status: "FAILED",
        errorKind,
      });

      const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
        testNetworkScope(),
        {
          shouldContinue: continueFor(1),
        },
      );

      expect(result).toMatchObject({ failed: 1 });
      expect(scheduleUpdateMock).not.toHaveBeenCalled();
    },
  );

  it("does not account a reclaimed duplicate when terminal settlement CAS loses", async () => {
    runFindFirstMock.mockResolvedValue(expiredClaimedRun());
    dueScheduleFindFirstMock.mockResolvedValue(null);
    runUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    startTurnMock.mockResolvedValue({
      turnId: "turn_duplicate",
      status: "FAILED",
      duplicate: true,
    });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ completed: 0, failed: 0, deferred: 1 });
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
  });

  it("does not fail or account an occurrence after its lease was reclaimed", async () => {
    runFindFirstMock.mockResolvedValue(expiredClaimedRun());
    dueScheduleFindFirstMock.mockResolvedValue(null);
    runUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    startTurnMock.mockRejectedValue(new Error("old worker failed"));

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ failed: 0, deferred: 1 });
    expect(runUpdateManyMock).toHaveBeenNthCalledWith(3, {
      where: {
        id: claimedRun.id,
        status: "CLAIMED",
        attempt: 2,
        leaseToken: expect.any(String),
      },
      data: expect.objectContaining({ status: "FAILED" }),
    });
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
  });

  it.each([1, 5])(
    "records missing destination distinctly at attempt %s without disabling the schedule",
    async (attempt) => {
      if (attempt > 1) {
        runFindFirstMock.mockResolvedValue(
          expiredClaimedRun({
            attempt: attempt - 1,
            schedule: {
              ...dueSchedule,
              consecutiveFailures: MAX_CONSECUTIVE_SCHEDULE_FAILURES - 1,
            },
          }),
        );
        dueScheduleFindFirstMock.mockResolvedValue(null);
      }
      startTurnMock.mockRejectedValue(
        new SokoBotNoDestinationError(
          "Restore an authorized conversation to resume delivery",
        ),
      );
      const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
        testNetworkScope(),
        {
          shouldContinue: continueFor(1),
        },
      );
      expect(result).toMatchObject(
        attempt < 5 ? { deferred: 1, failed: 0 } : { failed: 1, deferred: 0 },
      );
      expect(runUpdateManyMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: attempt < 5 ? "PENDING" : "DEAD_LETTER",
            errorKind: "no_destination",
            leaseToken: null,
            leaseExpiresAt: attempt < 5 ? expect.any(Date) : null,
          }),
        }),
      );
      expect(scheduleUpdateMock).not.toHaveBeenCalled();
      expect(scheduleUpdateManyMock).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: { enabled: false } }),
      );
    },
  );

  it("spends a one-time schedule on its claim instead of computing a next run", async () => {
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      runOnce: true,
    });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result.claimed).toBe(1);
    expect(computeNextRunMock).not.toHaveBeenCalled();
    expect(scheduleUpdateManyMock).toHaveBeenCalledWith({
      where: { id: dueSchedule.id, enabled: true, nextRunAt: scheduledFor },
      data: { enabled: false, lastRunAt: scheduledFor },
    });
    expect(startTurnMock).toHaveBeenCalledTimes(1);
  });

  it("advances an overdue schedule from now instead of replaying missed ticks", async () => {
    const now = new Date("2026-08-18T15:30:00.000Z");
    const dateNow = vi.spyOn(Date, "now").mockReturnValue(now.getTime());

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(computeNextRunMock).toHaveBeenCalledWith(
      {
        cron: dueSchedule.cronExpression,
        timezone: dueSchedule.timezone,
        from: now,
      },
      60_000,
    );
    dateNow.mockRestore();
  });

  it("reclaims an expired CLAIMED occurrence under compare-and-set", async () => {
    const expired = expiredClaimedRun();
    runFindFirstMock.mockResolvedValue(expired);
    dueScheduleFindFirstMock.mockResolvedValue(null);

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result.claimed).toBe(1);
    expect(runUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: expired.id,
        status: "CLAIMED",
        attempt: 1,
        leaseToken: "expired-lease",
        leaseExpiresAt: expired.leaseExpiresAt,
      },
      data: {
        status: "CLAIMED",
        attempt: { increment: 1 },
        prompt: dueSchedule.prompt,
        leaseToken: expect.any(String),
        leaseExpiresAt: expect.any(Date),
      },
    });
    expect(startTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        clientTurnId: sokoBotScheduleClientTurnId(dueSchedule.id, scheduledFor),
      }),
    );
  });

  it("does not reclaim when another worker wins the compare-and-set", async () => {
    runFindFirstMock.mockResolvedValue(expiredClaimedRun());
    runUpdateManyMock.mockResolvedValue({ count: 0 });
    dueScheduleFindFirstMock.mockResolvedValue(null);

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(2),
      },
    );

    expect(result.claimed).toBe(0);
    expect(startTurnMock).not.toHaveBeenCalled();
  });

  it("recovers a disabled occurrence with its prompt after the schedule was edited", async () => {
    const occurrence = expiredClaimedRun({
      prompt: "Original occurrence prompt",
      schedule: {
        ...dueSchedule,
        enabled: false,
        prompt: "Edited future prompt",
      },
    });
    runFindFirstMock.mockImplementation(async ({ where }) =>
      where.turn ? null : where.schedule?.enabled === true ? null : occurrence,
    );
    dueScheduleFindFirstMock.mockResolvedValue(null);

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result.claimed).toBe(1);
    expect(startTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: buildCustomSchedulePrompt({
          schedulePrompt: "Original occurrence prompt",
          lastDelivered: null,
        }),
      }),
    );
  });

  it("binds the same clientTurnId when retrying after a crash before turnId link", async () => {
    runFindFirstMock.mockResolvedValue(expiredClaimedRun({ turnId: null }));
    dueScheduleFindFirstMock.mockResolvedValue(null);
    startTurnMock.mockResolvedValue({
      turnId: "turn_dup",
      status: "RUNNING",
      duplicate: true,
    });

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(startTurnMock).toHaveBeenCalledTimes(1);
    expect(startTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        clientTurnId: sokoBotScheduleClientTurnId(dueSchedule.id, scheduledFor),
      }),
    );
    expect(runUpdateManyMock).toHaveBeenNthCalledWith(3, {
      where: {
        id: claimedRun.id,
        status: "CLAIMED",
        attempt: 2,
        leaseToken: expect.any(String),
        turnId: "turn_dup",
      },
      data: { status: "RUNNING" },
    });
  });

  it("reuses a linked turn instead of starting again after reclaim", async () => {
    runFindFirstMock.mockResolvedValue(
      expiredClaimedRun({ turnId: "turn_existing" }),
    );
    dueScheduleFindFirstMock.mockResolvedValue(null);
    turnFindUniqueMock.mockResolvedValue({
      id: "turn_existing",
      status: "RUNNING",
    });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result.deferred).toBe(1);
    expect(startTurnMock).not.toHaveBeenCalled();
    expect(runUpdateManyMock).toHaveBeenNthCalledWith(2, {
      where: {
        id: claimedRun.id,
        status: "CLAIMED",
        attempt: 2,
        leaseToken: expect.any(String),
        turnId: "turn_existing",
      },
      data: { status: "RUNNING" },
    });
  });

  it("starts claimed occurrences concurrently", async () => {
    const secondRun = expiredClaimedRun({
      id: "01960001-0001-7001-8001-000000000004",
      scheduledFor: new Date("2026-08-17T13:00:00.000Z"),
    });
    runFindFirstMock
      .mockResolvedValueOnce(expiredClaimedRun())
      .mockResolvedValueOnce(secondRun)
      .mockResolvedValue(null);
    dueScheduleFindFirstMock.mockResolvedValue(null);

    let inFlight = 0;
    let maxInFlight = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    startTurnMock.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await gate;
      inFlight -= 1;
      return { turnId: `turn_${inFlight}`, status: "RUNNING" };
    });

    const pending = new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(3),
      },
    );
    await vi.waitFor(() => expect(startTurnMock).toHaveBeenCalledTimes(2));
    expect(maxInFlight).toBe(2);
    release();
    const result = await pending;

    expect(result.claimed).toBe(2);
    expect(result.deferred).toBe(2);
    expect(reconcileTurnMock).not.toHaveBeenCalled();
  });

  it("dead-letters a busy occurrence after its bounded retry budget, without counting it against the schedule", async () => {
    runFindFirstMock.mockResolvedValue(expiredClaimedRun({ attempt: 4 }));
    dueScheduleFindFirstMock.mockResolvedValue(null);
    startTurnMock.mockRejectedValue(new SokoBotBusyError("Bot busy"));

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toEqual({
      claimed: 1,
      runIds: [expect.any(String)],
      completed: 0,
      failed: 1,
      deferred: 0,
    });
    expect(runUpdateManyMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        where: expect.objectContaining({
          id: claimedRun.id,
          status: "CLAIMED",
          attempt: 5,
          leaseToken: expect.any(String),
        }),
        data: expect.objectContaining({
          status: "DEAD_LETTER",
          errorKind: "bot_busy",
          leaseToken: null,
          leaseExpiresAt: null,
        }),
      }),
    );
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
  });

  it("backs off a transient Eve failure without counting schedule failure", async () => {
    startTurnMock.mockRejectedValue(
      new SokoBotRuntimeUnavailableError("Soko Bot runtime is unavailable"),
    );

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ failed: 0, deferred: 1 });
    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PENDING",
          errorKind: "runtime_transient",
          leaseToken: null,
          leaseExpiresAt: expect.any(Date),
        }),
      }),
    );
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
  });

  it("backs off a turn refused by the daily credit limit without counting schedule failure", async () => {
    startTurnMock.mockRejectedValue(
      new SokoBotBillingAccessError("Daily credit limit used up", "daily_cap"),
    );

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ failed: 0, deferred: 1 });
    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PENDING",
          errorKind: "runtime_transient",
          leaseExpiresAt: expect.any(Date),
        }),
      }),
    );
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
  });

  it("ends a paused Cuso's run without counting it, so his schedules are on when he is paid for", async () => {
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      consecutiveFailures: MAX_CONSECUTIVE_SCHEDULE_FAILURES - 1,
    });
    startTurnMock.mockRejectedValue(
      new SokoBotBillingAccessError("Cuso is paused", "cmo_paused"),
    );

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      { shouldContinue: continueFor(1) },
    );

    expect(result).toMatchObject({ failed: 1, deferred: 0 });
    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          errorKind: "cmo_paused",
          leaseExpiresAt: null,
        }),
      }),
    );
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
  });

  it("backs off a scheduled classifier failure for retry", async () => {
    startTurnMock.mockRejectedValue(
      new SokoBotRetryableStartError("Classifier unavailable"),
    );

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ failed: 0, deferred: 1 });
    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PENDING",
          errorKind: "runtime_transient",
          leaseExpiresAt: expect.any(Date),
        }),
      }),
    );
  });

  it("backs off a serializable concurrency conflict without accounting failure", async () => {
    startTurnMock.mockRejectedValue(
      conflict("Soko Bot turn collided", {
        kind: CONCURRENCY_CONFLICT_KIND,
      }),
    );

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ failed: 0, deferred: 1 });
    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PENDING",
          errorKind: "runtime_transient",
          leaseExpiresAt: expect.any(Date),
        }),
      }),
    );
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
  });

  it("retries when no pool connection was free for a transaction (P2028)", async () => {
    startTurnMock.mockRejectedValue(
      Object.assign(
        new Error("Unable to start a transaction in the given time."),
        {
          code: "P2028",
        },
      ),
    );

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ failed: 0, deferred: 1 });
    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PENDING",
          errorKind: "runtime_transient",
        }),
      }),
    );
  });

  it("dead-letters a transient Eve failure after bounded attempts", async () => {
    runFindFirstMock.mockResolvedValue(expiredClaimedRun({ attempt: 4 }));
    dueScheduleFindFirstMock.mockResolvedValue(null);
    startTurnMock.mockRejectedValue(
      new SokoBotRuntimeUnavailableError("Soko Bot runtime is unavailable"),
    );

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result).toMatchObject({ failed: 1, deferred: 0 });
    expect(runUpdateManyMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        data: expect.objectContaining({
          status: "DEAD_LETTER",
          errorKind: "runtime_transient",
          leaseToken: null,
          leaseExpiresAt: null,
        }),
      }),
    );
  });

  it("increments consecutive failures without disabling below the budget", async () => {
    runFindFirstMock.mockResolvedValue(
      expiredClaimedRun({
        schedule: { ...dueSchedule, consecutiveFailures: 3 },
      }),
    );
    dueScheduleFindFirstMock.mockResolvedValue(null);
    startTurnMock.mockRejectedValue(new Error("runtime start failed"));

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result.failed).toBe(1);
    expect(scheduleUpdateMock).toHaveBeenCalledWith({
      where: { id: dueSchedule.id },
      data: { consecutiveFailures: { increment: 1 } },
    });
  });

  it("redacts sensitive failure detail before persisting it", async () => {
    const secret = "redis://:hunter2@cache.example.com:6379/0";
    startTurnMock.mockRejectedValue(
      new Error(`Runtime could not connect to ${secret}`),
    );

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(runUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          errorDetail: "[Sensitive value removed]",
        }),
      }),
    );
    expect(JSON.stringify(runUpdateManyMock.mock.calls)).not.toContain(secret);
  });

  it("caps failure detail by UTF-8 bytes", async () => {
    startTurnMock.mockRejectedValue(new Error("🧯".repeat(1_000)));

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    const errorDetail =
      runUpdateManyMock.mock.calls.at(-1)?.[0]?.data?.errorDetail;
    expect(typeof errorDetail).toBe("string");
    expect(Buffer.byteLength(errorDetail, "utf8")).toBeLessThanOrEqual(1_000);
    expect(errorDetail).not.toContain("�");
  });

  it("disables the schedule after MAX_CONSECUTIVE_SCHEDULE_FAILURES start failures", async () => {
    expectScheduleDisabledAlert();
    expect(MAX_CONSECUTIVE_SCHEDULE_FAILURES).toBe(5);
    runFindFirstMock.mockResolvedValue(
      expiredClaimedRun({
        schedule: {
          ...dueSchedule,
          consecutiveFailures: MAX_CONSECUTIVE_SCHEDULE_FAILURES - 1,
        },
      }),
    );
    dueScheduleFindFirstMock.mockResolvedValue(null);
    startTurnMock.mockRejectedValue(new Error("runtime start failed"));

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(result.failed).toBe(1);
    expect(runUpdateManyMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          errorKind: "schedule_failed",
          errorDetail: "runtime start failed",
        }),
      }),
    );
    expect(scheduleUpdateMock).toHaveBeenCalledWith({
      where: { id: dueSchedule.id },
      data: {
        consecutiveFailures: { increment: 1 },
        enabled: false,
      },
    });
  });

  it("disables a due schedule already at the failure budget instead of claiming a new run", async () => {
    expectScheduleDisabledAlert();
    runFindFirstMock.mockResolvedValue(null);
    dueScheduleFindFirstMock.mockResolvedValue({
      ...dueSchedule,
      consecutiveFailures: MAX_CONSECUTIVE_SCHEDULE_FAILURES,
    });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(2),
      },
    );

    expect(result.claimed).toBe(0);
    expect(startTurnMock).not.toHaveBeenCalled();
    expect(scheduleUpdateManyMock).toHaveBeenCalledWith({
      where: { id: dueSchedule.id, enabled: true },
      data: { enabled: false },
    });
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
  });

  it("intersects persisted OwnerAuthority on fired schedule routes for draft_only, schedule_posts, expired, and malformed grants", async () => {
    const storedCaps = [
      "list_social_posts",
      "create_task",
      "create_social_post",
      "update_social_post",
      "schedule_social_post",
      "publish_social_post",
      "cancel_social_post",
    ];
    const baseAuth = {
      version: 1,
      grantId: "grant-sync-1",
      origin: "owner_chat",
      sokoBotId: dueSchedule.sokoBotId,
      workspaceId: dueSchedule.workspaceId,
      ownerUserId: dueSchedule.requestedByUserId,
      rootTurnId: "turn-root-1",
      targetScope: { kind: "workspace" },
      scheduleId: dueSchedule.id,
      scope: "owner_writes",
      socialMode: "draft_only",
      stopRule: { mode: "never" },
    };

    const fireWithAuthority = async (authority: unknown) => {
      startTurnMock.mockClear();
      runFindFirstMock.mockResolvedValue(null);
      dueScheduleFindFirstMock.mockResolvedValue({
        ...dueSchedule,
        capabilityNames: storedCaps,
        authority,
        sokoBot: {
          userId: dueSchedule.requestedByUserId,
          projectId: null,
          versionId: "v36",
        },
      });
      await new SokoBotSchedulesSyncService().syncDueSchedules(
        testNetworkScope(),
        {
          shouldContinue: continueFor(1),
        },
      );
      return startTurnMock.mock.calls[0]?.[0]?.presetRoute as {
        capabilities?: string[];
        sandbox?: boolean;
      };
    };

    const draftOnlyRoute = await fireWithAuthority(baseAuth);
    expect(draftOnlyRoute.capabilities).toEqual([
      "list_social_posts",
      "create_task",
      "create_social_post",
    ]);

    const schedulePostsRoute = await fireWithAuthority({
      ...baseAuth,
      socialMode: "schedule_posts",
    });
    expect(schedulePostsRoute.capabilities).toEqual([
      "list_social_posts",
      "create_task",
      "create_social_post",
      "update_social_post",
      "schedule_social_post",
    ]);

    const expiredRoute = await fireWithAuthority({
      ...baseAuth,
      socialMode: "schedule_posts",
      expiresAt: "2020-01-01T00:00:00.000Z",
    });
    expect(expiredRoute.capabilities).toEqual(["list_social_posts"]);
    expect(expiredRoute.sandbox).toBe(false);

    const malformedRoute = await fireWithAuthority({ invalid: true });
    expect(malformedRoute.capabilities).toEqual(["list_social_posts"]);
    expect(malformedRoute.sandbox).toBe(false);
  });

  it("re-reads prompt and authority from the locked schedule row on claim and stamps claim-time authorization onto the occurrence prompt", async () => {
    const stalePreLock = {
      ...dueSchedule,
      prompt: "Post stale secret summary to #Finance.",
      authority: null,
    };
    const ownerGrantId = "grant-locked-owner-1";
    const freshLocked = {
      ...dueSchedule,
      prompt: "Post approved roundup to #Everyone.",
      authority: {
        version: 1 as const,
        grantId: ownerGrantId,
        origin: "owner_ui" as const,
        sokoBotId: dueSchedule.sokoBotId,
        workspaceId: dueSchedule.workspaceId,
        ownerUserId: dueSchedule.requestedByUserId,
        rootTurnId: null,
        targetScope: { kind: "workspace" as const },
        scheduleId: dueSchedule.id,
        scope: "owner_writes" as const,
        socialMode: "draft_only" as const,
        stopRule: { mode: "never" as const },
        issuedAt: "2026-08-17T11:59:00.000Z",
      },
      sokoBot: {
        userId: dueSchedule.requestedByUserId,
        projectId: null,
        versionId: "v36",
      },
    };
    const lockedPrompt = scheduleRunPrompt(freshLocked, {
      ownerAuthorization: { kind: "owner", grantId: ownerGrantId },
    });
    dueScheduleFindFirstMock
      .mockResolvedValueOnce(stalePreLock) // pre-tx due scan
      .mockResolvedValueOnce(freshLocked); // locked re-read inside claim tx
    runCreateMock.mockResolvedValueOnce({
      ...claimedRun,
      prompt: lockedPrompt,
    });
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
    chatRoomFindManyMock.mockResolvedValue([
      {
        id: "01960001-0001-7001-8001-000000000101",
        name: "Everyone",
        slug: "everyone",
        kind: "channel",
        discoverability: "public",
        sokoBotMembers: [{ sokoBotId: dueSchedule.sokoBotId }],
      },
      {
        id: "01960001-0001-7001-8001-000000000102",
        name: "Finance",
        slug: "finance",
        kind: "channel",
        discoverability: "private",
        sokoBotMembers: [{ sokoBotId: dueSchedule.sokoBotId }],
      },
    ]);

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );

    expect(queryRawMock).toHaveBeenCalled();
    expect(runCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({ prompt: lockedPrompt }),
    });
    expect(startTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: buildCustomSchedulePrompt({
          schedulePrompt: lockedPrompt,
          lastDelivered: null,
        }),
        ownerSchedule: {
          scheduleId: dueSchedule.id,
          allowedRoomIds: ["01960001-0001-7001-8001-000000000101"],
        },
      }),
    );

    // Recovery of an occurrence claimed as `; standard` stays non-owner even
    // after the owner later approves a replacement grant on the live schedule.
    startTurnMock.mockClear();
    const standardClaimedPrompt = scheduleRunPrompt(stalePreLock, {
      ownerAuthorization: { kind: "standard" },
    });
    runFindFirstMock.mockResolvedValueOnce(
      expiredClaimedRun({
        prompt: standardClaimedPrompt,
        createdAt: new Date("2026-08-17T12:00:00.000Z"),
        schedule: freshLocked,
      }),
    );
    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      {
        shouldContinue: continueFor(1),
      },
    );
    expect(startTurnMock).toHaveBeenCalledTimes(1);
    expect(startTurnMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "ownerSchedule",
    );
  });

  it("wraps custom schedules with silence rules and last delivered update without expanding owner room permissions", async () => {
    const everyoneRoomId = "01960001-0001-7001-8001-000000000101";
    const financeRoomId = "01960001-0001-7001-8001-000000000102";
    const lastSentAt = new Date("2026-08-17T11:40:00.000Z");
    const lastSentText =
      "Arvemo check: posted previous summary to #Finance; still waiting on budget.";
    const ownerScheduleRow = {
      ...dueSchedule,
      prompt: "Post approved roundup to #Everyone.",
      authority: {
        version: 1,
        grantId: "grant-owner-custom-1",
        origin: "owner_ui",
        sokoBotId: dueSchedule.sokoBotId,
        workspaceId: dueSchedule.workspaceId,
        ownerUserId: dueSchedule.requestedByUserId,
        rootTurnId: null,
        scheduleId: dueSchedule.id,
        targetScope: { kind: "workspace" },
        scope: "owner_writes",
        socialMode: "draft_only",
        stopRule: { mode: "never" },
      },
    };
    const baseRunPrompt = scheduleRunPrompt(ownerScheduleRow, {
      ownerAuthorization: { kind: "owner", grantId: "grant-owner-custom-1" },
    });
    const expectedWrapped = buildCustomSchedulePrompt({
      schedulePrompt: baseRunPrompt,
      lastDelivered: { scheduledFor: lastSentAt, text: lastSentText },
    });

    dueScheduleFindFirstMock.mockResolvedValue(ownerScheduleRow);
    runCreateMock.mockImplementation(async ({ data }) => ({
      ...claimedRun,
      prompt: data.prompt,
    }));
    runFindFirstMock.mockImplementation(async ({ where }) =>
      where.turn
        ? {
            scheduledFor: lastSentAt,
            turnId: "01960001-0001-7001-8001-000000000099",
          }
        : null,
    );
    turnFindUniqueMock.mockResolvedValue({ finalAnswer: lastSentText });
    workspaceFindUniqueMock.mockResolvedValue({ organizationId: "org_1" });
    chatRoomFindManyMock.mockResolvedValue([
      {
        id: everyoneRoomId,
        name: "Everyone",
        slug: "everyone",
        kind: "channel",
        discoverability: "public",
        sokoBotMembers: [{ sokoBotId: dueSchedule.sokoBotId }],
      },
      {
        id: financeRoomId,
        name: "Finance",
        slug: "finance",
        kind: "channel",
        discoverability: "private",
        sokoBotMembers: [{ sokoBotId: dueSchedule.sokoBotId }],
      },
    ]);

    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      { shouldContinue: continueFor(1) },
    );

    expect(runUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: claimedRun.id,
        status: "CLAIMED",
        attempt: claimedRun.attempt,
        leaseToken: expect.any(String),
      },
      data: { prompt: expectedWrapped },
    });
    expect(startTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expectedWrapped,
        ownerSchedule: {
          scheduleId: dueSchedule.id,
          allowedRoomIds: [everyoneRoomId],
        },
      }),
    );
    expect(scheduleUpdateMock).not.toHaveBeenCalled();

    // Recovering an already-wrapped occurrence does not double-wrap or let
    // the previous update's "#Finance" mention expand allowedRoomIds.
    startTurnMock.mockClear();
    runFindFirstMock.mockImplementation(async ({ where }) =>
      where.turn
        ? {
            scheduledFor: lastSentAt,
            turnId: "01960001-0001-7001-8001-000000000099",
          }
        : expiredClaimedRun({
            prompt: expectedWrapped,
            schedule: ownerScheduleRow,
          }),
    );
    dueScheduleFindFirstMock.mockResolvedValue(null);
    await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      { shouldContinue: continueFor(1) },
    );
    expect(startTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expectedWrapped,
        ownerSchedule: {
          scheduleId: dueSchedule.id,
          allowedRoomIds: [everyoneRoomId],
        },
      }),
    );
  });

  it("defers without starting a turn when the lease-fenced custom prompt update loses its lease", async () => {
    runUpdateManyMock.mockResolvedValueOnce({ count: 0 });

    const result = await new SokoBotSchedulesSyncService().syncDueSchedules(
      testNetworkScope(),
      { shouldContinue: continueFor(1) },
    );

    expect(result).toMatchObject({
      claimed: 1,
      completed: 0,
      failed: 0,
      deferred: 1,
    });
    expect(runUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: claimedRun.id,
        status: "CLAIMED",
        attempt: claimedRun.attempt,
        leaseToken: expect.any(String),
      },
      data: { prompt: expect.any(String) },
    });
    expect(startTurnMock).not.toHaveBeenCalled();
    expect(scheduleUpdateMock).not.toHaveBeenCalled();
  });
});
