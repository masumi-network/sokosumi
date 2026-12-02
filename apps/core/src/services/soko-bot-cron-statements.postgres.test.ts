/**
 * Drive recovery, claim, settlement and purge paths through the real schedule
 * cron. PostgreSQL checks qualification on public and relation ownership on split;
 * business outcomes
 * below guard the work independently of the number or order of unrelated reads.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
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
import { DetachedNetworkRefusal } from "@/lib/soko-bot/detached-network";
import {
  attenuateForChildWork,
  mintTurnOwnerAuthority,
} from "@/lib/soko-bot/owner-authority";
import { expectCoreLog } from "@/test/core-log";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";

vi.mock("@/services/soko-bot-proactive.service", async (original) => ({
  ...(await original<object>()),
  proactiveGate: async () => ({ ok: true, usedToday: 0, limit: 1_000 }),
}));
/** Armed by a case: runs between a pick and its claim, once. */
const hooks = vi.hoisted(() => ({
  afterPick: undefined as (() => Promise<void>) | undefined,
  temporary: undefined as unknown,
  beatSkips: false,
}));
vi.mock("@/lib/soko-bot/schedule-resume", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/soko-bot/schedule-resume")>();
  return {
    ...actual,
    scheduleTurnProvenance: async (
      ...args: Parameters<typeof actual.scheduleTurnProvenance>
    ) => {
      const afterPick = hooks.afterPick;
      hooks.afterPick = undefined;
      await afterPick?.();
      return actual.scheduleTurnProvenance(...args);
    },
    isTemporaryScheduleRefusal: (
      ...args: Parameters<typeof actual.isTemporaryScheduleRefusal>
    ) =>
      args[1] === hooks.temporary || actual.isTemporaryScheduleRefusal(...args),
  };
});
vi.mock("@/services/soko-bot-scheduled-beat.service", () => ({
  buildScheduledSystemBeat: async () =>
    hooks.beatSkips
      ? { message: "", nudgeKeys: [], skip: true }
      : { message: "Beat.", nudgeKeys: [], skip: false },
}));

import {
  SokoBotBusyError,
  sokoBotControlPlane,
} from "./soko-bot-control-plane.service";
import {
  purgeSokoBotSchedules,
  SOKO_BOT_SCHEDULE_RETENTION_MS,
} from "./soko-bot-schedule.service";
import {
  type SokoBotScheduleSyncInput,
  sokoBotSchedulesSyncService,
} from "./soko-bot-schedules-sync.service";

// The adapter: the copy of this file that runs on `origin/main` calls
// `syncDueSchedules(input)` and `purgeSokoBotSchedules(now)`.
const tick = (input: SokoBotScheduleSyncInput) =>
  sokoBotSchedulesSyncService.syncDueSchedules(
    createNetworkScope("mainnet"),
    input,
  );
const purge = (now: Date) =>
  purgeSokoBotSchedules(createNetworkScope("mainnet"), now);

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const inspectStatements = networkStatementInspector();
const scheduleDb = () => createNetworkScope("mainnet").networkDb;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const HOUR = 60 * 60 * 1_000;
const PROMPT = "Check in.";

/** Record the caller, then check only relation ownership. */
async function recorded<T>(run: () => Promise<T>): Promise<T> {
  const recorder = recordStatements();
  let result: T;
  try {
    result = await run();
  } finally {
    recorder.restore();
  }
  await inspectStatements(recorder, "mainnet");
  return result;
}

describe.skipIf(!enabled)("the schedule cron's statements", () => {
  let userId: string;
  let workspaceId: string;
  let botId: string;
  let starts: { status: string; errorKind?: string; throws?: unknown }[];

  function once() {
    let budget = 1;
    return { shouldContinue: () => budget-- > 0 };
  }

  async function schedule(
    data: Partial<Prisma.SokoBotScheduleUncheckedCreateInput> = {},
  ) {
    return scheduleDb().sokoBotSchedule.create({
      data: {
        sokoBotId: botId,
        requestedByUserId: userId,
        workspaceId,
        name: "Hourly check",
        timezone: "UTC",
        cronExpression: "0 * * * *",
        prompt: PROMPT,
        nextRunAt: new Date(NOW.getTime() - 60_000),
        ...data,
      },
    });
  }

  function stopRule(scheduleId: string) {
    const rootTurnId = randomUUID();
    return jsonInput(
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
    );
  }

  function runsOf(scheduleId: string) {
    return scheduleDb().sokoBotScheduleRun.findMany({
      where: { scheduleId },
      select: {
        status: true,
        attempt: true,
        errorKind: true,
        leaseToken: true,
      },
      orderBy: { scheduledFor: "asc" },
    });
  }

  function scheduleOf(id: string) {
    return scheduleDb().sokoBotSchedule.findUniqueOrThrow({
      where: { id },
      select: {
        enabled: true,
        consecutiveFailures: true,
        completedRuns: true,
        nextRunAt: true,
      },
    });
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    hooks.afterPick = undefined;
    hooks.temporary = undefined;
    hooks.beatSkips = false;
    starts = [];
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
    botId = (
      await prisma.sokoBot.create({
        data: {
          userId,
          workspaceId,
          versionId: "v36",
          proactiveDailyLimit: 10_000,
        },
      })
    ).id;
    // Each start takes the next outcome the case queued: a turn with that
    // status, or a thrown error.
    vi.spyOn(sokoBotControlPlane, "startTurn").mockImplementation(
      async (input) => {
        const outcome = starts.shift() ?? { status: "COMPLETED" };
        if (outcome.throws) throw outcome.throws;
        const turn = await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: botId,
            requestedByUserId: userId,
            workspaceId,
            source: "SCHEDULE",
            status: outcome.status as "COMPLETED",
            errorKind: outcome.errorKind ?? null,
            clientTurnId: input.clientTurnId,
            userMessage: input.message,
            capabilityNames: [],
            deadlineAt: new Date(NOW.getTime() + HOUR),
          },
        });
        // The real start binds the reservation to its turn.
        if (input.scheduleReservation)
          await scheduleDb().sokoBotScheduleRun.update({
            where: { id: input.scheduleReservation.runId },
            data: { turnId: turn.id },
          });
        return {
          turnId: turn.id,
          sokoBotId: botId,
          sessionId: "fixture",
          status: outcome.status as "COMPLETED",
          errorKind: outcome.errorKind,
          route: "DELEGATE_TASK",
          capabilities: [],
          duplicate: true,
        };
      },
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await scheduleDb().sokoBotSchedule.deleteMany({
      where: { sokoBotId: botId },
    });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("row 1 and 11: recovers a pending run and settles its completed turn", async () => {
    const due = await schedule({ nextRunAt: new Date(NOW.getTime() + HOUR) });
    await scheduleDb().sokoBotScheduleRun.create({
      data: {
        scheduleId: due.id,
        scheduledFor: new Date(NOW.getTime() - HOUR),
        prompt: PROMPT,
      },
    });
    await expect(recorded(() => tick(once()))).resolves.toMatchObject({
      claimed: 1,
      completed: 1,
    });
    expect(await runsOf(due.id)).toEqual([
      { status: "COMPLETED", attempt: 1, errorKind: null, leaseToken: null },
    ]);
    expect(await scheduleOf(due.id)).toMatchObject({ completedRuns: 1 });
  }, 20_000);

  it("row 2: a recovery whose run changed after the pick claims nothing", async () => {
    const due = await schedule({ nextRunAt: new Date(NOW.getTime() + HOUR) });
    const run = await scheduleDb().sokoBotScheduleRun.create({
      data: {
        scheduleId: due.id,
        scheduledFor: new Date(NOW.getTime() - HOUR),
        prompt: PROMPT,
      },
    });
    hooks.afterPick = async () => {
      await scheduleDb().sokoBotScheduleRun.update({
        where: { id: run.id },
        data: { attempt: 3 },
      });
    };
    await expect(recorded(() => tick(once()))).resolves.toMatchObject({
      claimed: 0,
    });
    expect(await runsOf(due.id)).toEqual([
      { status: "PENDING", attempt: 3, errorKind: null, leaseToken: null },
    ]);
  });

  it("row 3, 9 and 10: claims a due built-in rhythm, stamps its beat and links its running turn", async () => {
    const due = await schedule({ systemKey: "taskboard" });
    starts.push({ status: "RUNNING" });
    await expect(recorded(() => tick(once()))).resolves.toMatchObject({
      claimed: 1,
      deferred: 1,
    });
    expect(await runsOf(due.id)).toEqual([
      expect.objectContaining({ status: "RUNNING", attempt: 1 }),
    ]);
  });

  it("row 4, 9 and 11: claims a due custom schedule under its lock and counts its failed turn", async () => {
    const due = await schedule();
    await scheduleDb().sokoBotScheduleRunChange.create({
      data: {
        scheduleId: due.id,
        originalAt: new Date("2030-01-07T01:00:00.000Z"),
        scheduledAt: new Date("2030-01-07T01:30:00.000Z"),
      },
    });
    starts.push({ status: "FAILED", errorKind: "tool_failed" });
    await expect(recorded(() => tick(once()))).resolves.toMatchObject({
      claimed: 1,
      failed: 1,
    });
    expect(await runsOf(due.id)).toEqual([
      {
        status: "FAILED",
        attempt: 1,
        errorKind: "failed",
        leaseToken: null,
      },
    ]);
    expect(await scheduleOf(due.id)).toMatchObject({
      enabled: true,
      consecutiveFailures: 1,
      nextRunAt: new Date("2030-01-07T01:30:00.000Z"),
    });
  });

  it("row 5: switches off a schedule whose failure budget is spent, before the claim", async () => {
    const due = await schedule({ consecutiveFailures: 5 });
    expectCoreLog("error", "A Soko Bot schedule switched itself off");
    await recorded(() => tick(once()));
    expect(await scheduleOf(due.id)).toMatchObject({ enabled: false });
    expect(await runsOf(due.id)).toEqual([]);
  });

  it("row 5: switches off a schedule whose failure budget is spent, inside the claim", async () => {
    const due = await schedule({ consecutiveFailures: 4 });
    expectCoreLog("error", "A Soko Bot schedule switched itself off");
    hooks.afterPick = async () => {
      await scheduleDb().sokoBotSchedule.update({
        where: { id: due.id },
        data: { consecutiveFailures: 5 },
      });
    };
    await recorded(() => tick(once()));
    expect(await scheduleOf(due.id)).toMatchObject({ enabled: false });
    expect(await runsOf(due.id)).toEqual([]);
  });

  it("row 6: the count stop rule switches the schedule off and fences its unstarted runs", async () => {
    const due = await schedule({ completedRuns: 3 });
    await scheduleDb().sokoBotSchedule.update({
      where: { id: due.id },
      data: { authority: stopRule(due.id) },
    });
    await scheduleDb().sokoBotScheduleRun.create({
      data: {
        scheduleId: due.id,
        scheduledFor: new Date(NOW.getTime() + HOUR),
        status: "PENDING",
        leaseExpiresAt: new Date(NOW.getTime() + HOUR),
      },
    });
    await recorded(() => tick(once()));
    expect(await scheduleOf(due.id)).toMatchObject({ enabled: false });
    expect(await runsOf(due.id)).toEqual([
      expect.objectContaining({
        status: "DEAD_LETTER",
        errorKind: "schedule_stop_rule_met",
      }),
    ]);
  });

  it("row 6: the count stop rule met inside the claim claims nothing", async () => {
    const due = await schedule({ completedRuns: 2 });
    await scheduleDb().sokoBotSchedule.update({
      where: { id: due.id },
      data: { authority: stopRule(due.id) },
    });
    hooks.afterPick = async () => {
      await scheduleDb().sokoBotSchedule.update({
        where: { id: due.id },
        data: { completedRuns: 3 },
      });
    };
    await expect(recorded(() => tick(once()))).resolves.toMatchObject({
      claimed: 0,
    });
    expect(await scheduleOf(due.id)).toMatchObject({ enabled: false });
    expect(await runsOf(due.id)).toEqual([]);
  });

  it("row 7: switches off a schedule whose cron has no next time", async () => {
    const due = await schedule({ cronExpression: "0 0 30 2 *" });
    await recorded(() => tick(once()));
    expect(await scheduleOf(due.id)).toMatchObject({
      enabled: false,
      consecutiveFailures: 1,
    });
    expect(await runsOf(due.id)).toEqual([]);
  });

  it("row 8: an advance that lost its compare-and-set claims nothing", async () => {
    const due = await schedule({ systemKey: "taskboard" });
    hooks.afterPick = async () => {
      await scheduleDb().sokoBotSchedule.update({
        where: { id: due.id },
        data: { nextRunAt: new Date(NOW.getTime() + HOUR) },
      });
    };
    await expect(recorded(() => tick(once()))).resolves.toMatchObject({
      claimed: 0,
    });
    expect(await runsOf(due.id)).toEqual([]);
  });

  it("row 11: a beat with nothing to say completes without a turn", async () => {
    const due = await schedule({ systemKey: "taskboard" });
    hooks.beatSkips = true;
    await expect(recorded(() => tick(once()))).resolves.toMatchObject({
      claimed: 1,
      completed: 1,
    });
    expect(await runsOf(due.id)).toEqual([
      { status: "COMPLETED", attempt: 1, errorKind: null, leaseToken: null },
    ]);
    expect(sokoBotControlPlane.startTurn).not.toHaveBeenCalled();
  });

  it("row 12: a temporary refusal puts the run back", async () => {
    const due = await schedule();
    hooks.temporary = new Error("Refused for a while");
    starts.push({ status: "", throws: hooks.temporary });
    await recorded(() => tick(once()));
    expect(await runsOf(due.id)).toEqual([
      { status: "PENDING", attempt: 0, errorKind: null, leaseToken: null },
    ]);
  });

  it("row 13: a busy start backs off", async () => {
    const due = await schedule();
    starts.push({ status: "", throws: new SokoBotBusyError("Busy") });
    await recorded(() => tick(once()));
    expect(await runsOf(due.id)).toEqual([
      {
        status: "PENDING",
        attempt: 1,
        errorKind: "bot_busy",
        leaseToken: null,
      },
    ]);
    expect(await scheduleOf(due.id)).toMatchObject({ consecutiveFailures: 0 });
  });

  it("row 13: a failed start counts against its schedule", async () => {
    const due = await schedule();
    starts.push({ status: "", throws: new Error("Start failed") });
    await recorded(() => tick(once()));
    expect(await runsOf(due.id)).toEqual([
      {
        status: "FAILED",
        attempt: 1,
        errorKind: "schedule_failed",
        leaseToken: null,
      },
    ]);
    expect(await scheduleOf(due.id)).toMatchObject({ consecutiveFailures: 1 });
  });

  it("row 14: a stale schedule is switched off at its pick", async () => {
    const due = await schedule();
    expectCoreLog("warn", "Disabled a stale Soko Bot schedule");
    hooks.afterPick = async () => {
      throw new DetachedNetworkRefusal(
        CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
      );
    };
    await recorded(() => tick(once()));
    expect(await scheduleOf(due.id)).toMatchObject({ enabled: false });
  });

  it("row 14: a start refused as stale ends its run and its schedule", async () => {
    const due = await schedule();
    expectCoreLog("warn", "Disabled a stale Soko Bot schedule");
    starts.push({
      status: "",
      throws: new DetachedNetworkRefusal(
        CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
      ),
    });
    await recorded(() => tick(once()));
    expect(await scheduleOf(due.id)).toMatchObject({ enabled: false });
    expect(await runsOf(due.id)).toEqual([
      expect.objectContaining({
        status: "FAILED",
        errorKind: CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
      }),
    ]);
  });

  it("row 15: the purge takes each rule's schedules, old settled runs and spent changes", async () => {
    const old = new Date(NOW.getTime() - 2 * SOKO_BOT_SCHEDULE_RETENTION_MS);
    const done = await prisma.task.create({
      data: { workspaceId, name: "Done", status: "COMPLETED" },
    });
    const open = await prisma.task.create({
      data: { workspaceId, name: "Open", status: "READY" },
    });
    await schedule({
      name: "Spent reminder",
      runOnce: true,
      enabled: false,
      lastRunAt: old,
      updatedAt: old,
    });
    await schedule({ name: "Watches a done Task", taskId: done.id });
    await schedule({ name: "Watches an open Task", taskId: open.id });
    await schedule({
      name: "Failed recurring",
      enabled: false,
      consecutiveFailures: 5,
      updatedAt: old,
    });
    const kept = await schedule({ name: "Kept" });
    await scheduleDb().sokoBotScheduleRun.createMany({
      data: [
        { scheduleId: kept.id, scheduledFor: old, status: "COMPLETED" },
        {
          scheduleId: kept.id,
          scheduledFor: new Date(old.getTime() + HOUR),
          status: "RUNNING",
        },
      ],
    });
    await scheduleDb().sokoBotScheduleRunChange.create({
      data: { scheduleId: kept.id, originalAt: old, scheduledAt: null },
    });
    await expect(recorded(() => purge(NOW))).resolves.toEqual({
      spentOneTime: 1,
      watchedWorkFinished: 1,
      failedRecurring: 1,
      settledRuns: 1,
      runChanges: 1,
    });
    expect(
      await scheduleDb().sokoBotSchedule.findMany({
        where: { sokoBotId: botId },
        select: { name: true },
        orderBy: { name: "asc" },
      }),
    ).toEqual([{ name: "Kept" }, { name: "Watches an open Task" }]);
  });
});
