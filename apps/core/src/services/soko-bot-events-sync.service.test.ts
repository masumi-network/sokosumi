import {
  parseOwnerAuthority,
  sokoBotFollowUpAllowsSchema,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deriveDelegationAuthority } from "@/lib/soko-bot/owner-authority";

const {
  metadataUpsertMock,
  metadataUpdateMock,
  taskEventFindManyMock,
  inboxFindManyMock,
  delegationFindManyMock,
  delegationUpdateMock,
  getEnvMock,
  proactiveGateMock,
  reconcileTurnMock,
  startTurnMock,
  botFindUniqueMock,
  memberFindManyMock,
  toolCallFindFirstMock,
  turnFindManyMock,
  scheduleFindManyMock,
} = vi.hoisted(() => ({
  toolCallFindFirstMock: vi.fn(),
  turnFindManyMock: vi.fn(),
  scheduleFindManyMock: vi.fn(),
  botFindUniqueMock: vi.fn(),
  memberFindManyMock: vi.fn(),
  metadataUpsertMock: vi.fn(),
  metadataUpdateMock: vi.fn(),
  taskEventFindManyMock: vi.fn(),
  inboxFindManyMock: vi.fn(),
  delegationFindManyMock: vi.fn(),
  delegationUpdateMock: vi.fn(),
  getEnvMock: vi.fn(),
  reconcileTurnMock: vi.fn(),
  startTurnMock: vi.fn(),
  proactiveGateMock: vi.fn(),
}));

vi.mock("@/config/env", () => ({ getEnv: getEnvMock }));
const { taskCreditsChargedMock } = vi.hoisted(() => ({
  taskCreditsChargedMock: vi.fn(async () => new Map<string, number>()),
}));
vi.mock("@/lib/soko-bot/task-charges", () => ({
  taskCreditsCharged: taskCreditsChargedMock,
  roundCredits: (credits: number) => Math.round(credits * 100) / 100,
}));
vi.mock("@/services/soko-bot-proactive.service", () => ({
  proactiveGate: proactiveGateMock,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    syncMetadata: { upsert: metadataUpsertMock, update: metadataUpdateMock },
    sokoBotEventInbox: { findMany: inboxFindManyMock },
    taskEvent: { findMany: taskEventFindManyMock },
    sokoBot: { findUnique: botFindUniqueMock },
    member: { findMany: memberFindManyMock },
    sokoBotToolCall: { findFirst: toolCallFindFirstMock },
    sokoBotTurn: { findMany: turnFindManyMock },
    sokoBotSchedule: { findMany: scheduleFindManyMock },
    sokoBotDelegation: {
      findMany: delegationFindManyMock,
      update: delegationUpdateMock,
    },
  },
}));
vi.mock("@/services/soko-bot-control-plane.service", () => ({
  SokoBotBusyError: class SokoBotBusyError extends Error {},
  SokoBotNotFoundError: class SokoBotNotFoundError extends Error {},
  sokoBotControlPlane: {
    reconcileTurn: reconcileTurnMock,
    startTurn: startTurnMock,
  },
}));

import { computeJobStatus } from "@sokosumi/database/helpers";
import { digestJob } from "@/helpers/job-digest";
import { SokoBotBillingAccessError } from "@/services/soko-bot-billing.service";
import { SokoBotBusyError } from "@/services/soko-bot-control-plane.service";

import {
  buildEventMessage,
  delegationBatchRequiresWakeModel,
  followUpPlans,
  SokoBotEventsSyncService,
  sokoBotEventClientTurnId,
} from "./soko-bot-events-sync.service";

const turn = {
  sokoBotId: "bot_1",
  requestedByUserId: "user_1",
  workspaceId: "ws_1",
  parentTurnId: null as string | null,
  status: "COMPLETED",
};
const input = {
  abortSignal: new AbortController().signal,
  shouldContinue: () => true,
};

function taskDelegation(
  id: string,
  lastSeenStatus: string | null,
  status: string,
) {
  return {
    id,
    kind: "TASK",
    lastSeenStatus,
    task: {
      id: `task_${id}`,
      name: `Task ${id}`,
      visibility: "PUBLIC",
      ownerId: "user_1",
      workspaceId: "ws_1",
      archivedAt: null,
      status,
      events: [] as {
        id: string;
        comment: string;
        createdAt: Date;
        userId?: string;
        sokoBotId?: string;
      }[],
    },
    jobLink: null,
    turn,
    followUp: null as string | null,
    followUpTurnId: null as string | null,
  };
}

function plannedDelegation(
  id: string,
  status: string,
  followUp: string,
  followUpTurnId: string | null = null,
) {
  const delegation = taskDelegation(id, "READY", status);
  delegation.task.id = "task_shared";
  delegation.task.events = [
    {
      id: `event_${status}`,
      comment: "Findings: A, B, C.",
      createdAt: new Date("2026-10-23T10:00:00Z"),
      userId: "user_2",
    },
  ];
  return { ...delegation, followUp, followUpTurnId };
}

describe("SokoBotEventsSyncService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    metadataUpsertMock.mockResolvedValue({
      key: "soko-events-v2",
      createdAt: new Date(0),
      cursorId: null,
    });
    metadataUpdateMock.mockResolvedValue({});
    inboxFindManyMock.mockResolvedValue([]);
    taskEventFindManyMock.mockResolvedValue([]);
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: true });
    proactiveGateMock.mockResolvedValue({ ok: true, usedToday: 0, limit: 20 });
    delegationUpdateMock.mockResolvedValue({});
    reconcileTurnMock.mockResolvedValue(undefined);
    startTurnMock.mockResolvedValue({
      turnId: "turn_event",
      status: "RUNNING",
      reconciliationLeaseToken: "lease",
    });
    botFindUniqueMock.mockResolvedValue({
      userId: "user_1",
      createdByUserId: "user_1",
      workspace: { organizationId: null },
    });
    memberFindManyMock.mockReset().mockResolvedValue([]);
    toolCallFindFirstMock.mockReset().mockResolvedValue(null);
    turnFindManyMock.mockReset().mockResolvedValue([]);
  });

  it("bounds each pass and resumes its persisted cursor without starving older delegations", async () => {
    const page = Array.from({ length: 500 }, (_, i) =>
      taskDelegation(`d${i}`, "READY", "FAILED"),
    );
    delegationFindManyMock
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce([taskDelegation("older", "READY", "FAILED")]);
    const service = new SokoBotEventsSyncService();
    expect((await service.syncDelegatedWork(input)).scanned).toBe(500);
    expect(delegationFindManyMock).toHaveBeenCalledTimes(1);
    expect(metadataUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cursorId: "d499" }),
      }),
    );
    metadataUpsertMock.mockResolvedValue({
      key: "soko-events-v2",
      createdAt: new Date(0),
      cursorId: "d499",
    });
    expect((await service.syncDelegatedWork(input)).scanned).toBe(1);
    expect(delegationFindManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { gt: "d499" },
          // A comment alone does not make the bot part of the Task.
          action: { not: "reply_to_task" },
        }),
      }),
    );
    expect(metadataUpdateMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cursorId: null }),
      }),
    );
  });

  it("scans one bot's delegations from the start without moving the shared cursor", async () => {
    metadataUpsertMock.mockResolvedValue({
      key: "soko-events-v2",
      createdAt: new Date(0),
      cursorId: "d499",
    });
    delegationFindManyMock.mockResolvedValue([]);
    await new SokoBotEventsSyncService().syncDelegatedWork({
      ...input,
      sokoBotId: "bot_fixture",
    });
    const [query] = delegationFindManyMock.mock.calls[0] as [
      { where: Record<string, unknown> },
    ];
    expect(query.where.id).toBeUndefined();
    expect(query.where.turn).toEqual(
      expect.objectContaining({ sokoBotId: "bot_fixture" }),
    );
    expect(metadataUpdateMock).not.toHaveBeenCalled();
  });

  it("reads every page of a scoped scan, delegation 501 included", async () => {
    const page = Array.from({ length: 500 }, (_, i) =>
      taskDelegation(`d${i}`, "READY", "READY"),
    );
    delegationFindManyMock
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce([taskDelegation("d500", "READY", "FAILED")]);
    const result = await new SokoBotEventsSyncService().syncDelegatedWork({
      ...input,
      sokoBotId: "bot_fixture",
    });
    expect(result.scanned).toBe(501);
    expect(delegationFindManyMock).toHaveBeenCalledTimes(2);
    expect(delegationFindManyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { gt: "d499" } }),
      }),
    );
    expect(result.woken).toBe(1);
    expect(metadataUpdateMock).not.toHaveBeenCalled();
  });

  it("baselines historical actionable events before the persisted cutover", async () => {
    metadataUpsertMock.mockResolvedValue({
      key: "soko-events-v2",
      createdAt: new Date("2026-09-26"),
      cursorId: null,
    });
    const old = taskDelegation("old", null, "INPUT_REQUIRED");
    old.task.events = [
      {
        id: "old-event",
        comment: "Old question",
        createdAt: new Date("2026-01-01"),
      },
    ];
    delegationFindManyMock.mockResolvedValue([old]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    expect(startTurnMock).not.toHaveBeenCalled();
    expect(delegationUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ lastSeenEventId: "old-event" }),
      }),
    );
  });

  it("preserves earlier pending occurrences when a later same-timestamp event was already consumed", async () => {
    const at = new Date("2026-09-25T12:00:00Z");
    const delegation = {
      ...taskDelegation("a", "INPUT_REQUIRED", "INPUT_REQUIRED"),
      lastSeenEventAt: at,
      lastSeenEventId: "event-0",
    };
    delegation.task.events = [
      { id: "event-2", comment: "new question", createdAt: at },
    ];
    delegationFindManyMock.mockResolvedValue([delegation]);
    taskEventFindManyMock.mockResolvedValue([
      {
        id: "event-1",
        createdAt: at,
        status: "INPUT_REQUIRED",
        comment: "first question",
      },
      {
        id: "event-2",
        createdAt: at,
        status: "INPUT_REQUIRED",
        comment: "second question",
      },
    ]);
    inboxFindManyMock.mockResolvedValue([
      { eventId: "event-2", purpose: "TASK_EVENT" },
    ]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    expect(taskEventFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          taskId: "task_a",
          OR: [
            { createdAt: { gt: at } },
            { createdAt: at, id: { gt: "event-0" } },
          ],
        },
      }),
    );
    expect(delegationUpdateMock).not.toHaveBeenCalled();
    expect(startTurnMock.mock.calls[0][0].eventBatch).toEqual([
      expect.objectContaining({ eventId: "event-1" }),
    ]);
    expect(startTurnMock.mock.calls[0][0].message).toContain("first question");
    // The bot that delegated hears back, not whichever bot the owner has.
    expect(startTurnMock.mock.calls[0][0].sokoBotId).toBe("bot_1");
  });

  it("does not disclose formerly delegated tasks after privacy or workspace changes", async () => {
    const privateTask = taskDelegation("private", "READY", "FAILED");
    privateTask.task.visibility = "PRIVATE";
    privateTask.task.ownerId = "other-owner";
    const movedTask = taskDelegation("moved", "READY", "FAILED");
    movedTask.task.workspaceId = "other-workspace";
    delegationFindManyMock.mockResolvedValue([privateTask, movedTask]);
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );
    expect(result.woken).toBe(0);
    expect(startTurnMock).not.toHaveBeenCalled();
  });

  it("does not wake a bot that has spent its daily allowance", async () => {
    // EVENT turns bill the owner like any other. Without this a bot that
    // comments on its own Task wakes itself every cron minute forever.
    proactiveGateMock.mockResolvedValue({
      ok: false,
      usedToday: 20,
      limit: 20,
      reason: "daily-limit",
    });
    delegationFindManyMock.mockResolvedValue([
      taskDelegation("a", "READY", "COMPLETED"),
    ]);

    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result.woken).toBe(0);
    expect(startTurnMock).not.toHaveBeenCalled();
  });

  it("wakes the bot once for all changed delegations and marks them seen", async () => {
    delegationFindManyMock.mockResolvedValue([
      taskDelegation("a", "READY", "COMPLETED"),
      taskDelegation("b", "DRAFT", "DRAFT"),
      taskDelegation("c", "READY", "FAILED"),
    ]);
    taskCreditsChargedMock.mockResolvedValueOnce(new Map([["task_a", 190.6]]));
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result).toEqual({ scanned: 3, woken: 1, deferred: 0, failed: 0 });
    expect(taskCreditsChargedMock).toHaveBeenCalledWith(
      expect.arrayContaining(["task_a", "task_c"]),
    );
    expect(startTurnMock).toHaveBeenCalledTimes(1);
    const call = startTurnMock.mock.calls[0]?.[0];
    expect(call).toMatchObject({
      userId: "user_1",
      workspaceId: "ws_1",
      source: "EVENT",
    });
    expect(call.message).toContain(
      'Task "Task a" (id task_a) is now COMPLETED (was READY). Charged 190.6 credits.',
    );
    expect(call.message).toContain("is now FAILED");
    expect(call.eventBatch).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entityId: "task_a",
          status: "COMPLETED",
          delegationIds: ["a"],
        }),
      ]),
    );
    expect(delegationUpdateMock).not.toHaveBeenCalled();
    expect(reconcileTurnMock).toHaveBeenCalledWith(
      "turn_event",
      input.abortSignal,
      "lease",
    );
  });

  // Another sync started the turn for the same completion first: it drains
  // it under its own lease. This duplicate observes the existing turn.
  it("leaves a duplicate start to the sync that won it", async () => {
    delegationFindManyMock.mockResolvedValue([
      taskDelegation("a", "READY", "COMPLETED"),
    ]);
    startTurnMock.mockResolvedValueOnce({
      turnId: "turn_event",
      status: "RUNNING",
      duplicate: true,
    });

    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result).toMatchObject({ woken: 1, failed: 0 });
    expect(reconcileTurnMock).not.toHaveBeenCalled();
  });

  // Its own resume or recovery acknowledged the start, so its start result
  // carries the grant this sync uses to drain the turn it has just recovered.
  it("drains a duplicate start this call acknowledged itself", async () => {
    delegationFindManyMock.mockResolvedValue([
      taskDelegation("a", "READY", "COMPLETED"),
    ]);
    startTurnMock.mockResolvedValueOnce({
      turnId: "turn_event",
      status: "RUNNING",
      duplicate: true,
      reconciliationLeaseToken: "lease",
    });

    await new SokoBotEventsSyncService().syncDelegatedWork(input);

    expect(reconcileTurnMock).toHaveBeenCalledWith(
      "turn_event",
      input.abortSignal,
      "lease",
    );
  });

  it("leaves a running background run's own Tasks to the run", async () => {
    delegationFindManyMock.mockResolvedValue([
      {
        ...taskDelegation("a", "READY", "COMPLETED"),
        turn: { ...turn, parentTurnId: "chat_turn", status: "RUNNING" },
      },
    ]);
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result.woken).toBe(0);
    expect(startTurnMock).not.toHaveBeenCalled();
    // Left unseen, so a run that fails before reading it does not lose it.
    expect(delegationUpdateMock).not.toHaveBeenCalled();
  });

  describe("a background run's Coworker Task with a follow-up", () => {
    const runTurn = { ...turn, parentTurnId: "chat_turn", status: "RUNNING" };
    function runDelegation() {
      const delegation = plannedDelegation(
        "d1",
        "COMPLETED",
        "Use the review in the owner's draft.",
      );
      return { ...delegation, turnId: "run_turn", turn: runTurn };
    }
    const sync = () => new SokoBotEventsSyncService().syncDelegatedWork(input);

    beforeEach(() => {
      runTurn.status = "RUNNING";
    });

    it("hands the follow-up on when the Task completed before the run failed", async () => {
      delegationFindManyMock.mockResolvedValue([runDelegation()]);
      expect((await sync()).woken).toBe(0);
      expect(delegationUpdateMock).not.toHaveBeenCalled();

      runTurn.status = "FAILED";
      expect((await sync()).woken).toBe(1);
      const call = startTurnMock.mock.calls[0]![0];
      expect(call.message).toContain(
        'Your plan: "Use the review in the owner\'s draft."',
      );
      expect(call.eventBatch[0].followUpDelegationIds).toEqual(["d1"]);
    });

    it("hands the follow-up on when the Task completed after the run failed", async () => {
      runTurn.status = "FAILED";
      delegationFindManyMock.mockResolvedValue([runDelegation()]);
      expect((await sync()).woken).toBe(1);
      expect(
        startTurnMock.mock.calls[0]![0].eventBatch[0].followUpDelegationIds,
      ).toEqual(["d1"]);
    });

    it("wakes nobody when the finished run read the result itself", async () => {
      runTurn.status = "COMPLETED";
      toolCallFindFirstMock.mockResolvedValue({ id: "read" });
      delegationFindManyMock.mockResolvedValue([runDelegation()]);
      expect((await sync()).woken).toBe(0);
      expect(toolCallFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            turnId: "run_turn",
            capability: "get_task_status",
            input: { path: ["taskId"], equals: "task_shared" },
            // Only a read that returned the change counts.
            result: { path: ["status"], equals: "COMPLETED" },
            updatedAt: { gte: new Date("2026-10-23T10:00:00Z") },
          }),
        }),
      );
      expect(delegationUpdateMock).toHaveBeenCalledOnce();
    });

    describe("a hired Agent's Job the run read", () => {
      const at = new Date("2026-10-23T10:00:00Z");
      type Where = Record<string, unknown>;
      /** The stored-read filter, applied to one saved get_job_status result. */
      function matches(where: Where, result: unknown): boolean {
        if (Array.isArray(where.OR))
          return where.OR.some((part: Where) => matches(part, result));
        const filter = where.result as
          | { path: string[]; equals: string }
          | undefined;
        if (!filter) return true;
        const value = filter.path.reduce<unknown>(
          (node, key) => (node as Record<string, unknown> | null)?.[key],
          result,
        );
        return value === filter.equals;
      }
      function jobDelegation(status: string, eventId: string) {
        return {
          id: "d1",
          turnId: "run_turn",
          kind: "JOB",
          lastSeenStatus: "INITIATED",
          lastSeenEventId: null,
          lastSeenEventAt: null,
          task: null,
          jobLink: {
            job: {
              id: "job_1",
              name: "Market scan",
              ownerId: "user_1",
              workspaceId: "ws_1",
              task: null,
              events: [{ id: eventId, status, createdAt: at }],
            },
          },
          turn: runTurn,
          followUp: "Draft the post from the scan.",
          followUpTurnId: null,
        };
      }
      async function wakesAfterRead(
        delegation: ReturnType<typeof jobDelegation>,
        saved: unknown,
      ) {
        runTurn.status = "COMPLETED";
        toolCallFindFirstMock.mockImplementation(
          async ({ where }: { where: Where }) =>
            matches(where, saved) ? { id: "read" } : null,
        );
        delegationFindManyMock.mockResolvedValue([delegation]);
        return (await sync()).woken;
      }

      it("counts a read of a completed Job in the Job's own words", async () => {
        const status = computeJobStatus({
          jobType: "FREE",
          events: [{ status: "COMPLETED", input: null, createdAt: at }],
        } as never);
        expect(status).toBe("completed");
        expect(
          await wakesAfterRead(jobDelegation("COMPLETED", "done"), { status }),
        ).toBe(0);
      });

      it("counts a read of a refunded paid Job", async () => {
        const status = computeJobStatus({
          jobType: "PAID",
          refundedTransactionId: "refund",
          events: [{ status: "COMPLETED", input: null, createdAt: at }],
        } as never);
        expect(status).toBe("refund_resolved");
        expect(
          await wakesAfterRead(jobDelegation("COMPLETED", "done"), { status }),
        ).toBe(0);
      });

      it("wakes for a second input request the read did not see", async () => {
        // The read saw the first request, req_1; the Agent then asked again.
        const saved = digestJob({
          status: "input_required",
          input: null,
          inputSchema: null,
          result: null,
          events: [
            {
              id: "req_1",
              status: "AWAITING_INPUT",
              inputSchema: null,
              result: null,
              blobs: [],
              links: [],
            },
          ],
        } as never);
        expect(saved.inputRequest?.eventId).toBe("req_1");
        expect(
          await wakesAfterRead(jobDelegation("AWAITING_INPUT", "req_2"), saved),
        ).toBe(1);
        startTurnMock.mockClear();
        expect(
          await wakesAfterRead(jobDelegation("AWAITING_INPUT", "req_1"), saved),
        ).toBe(0);
      });
    });

    it("does not count a read saved after the change that still returned RUNNING", async () => {
      runTurn.status = "COMPLETED";
      const reads = [
        {
          turnId: "run_turn",
          capability: "get_task_status",
          status: "COMPLETED",
          input: { taskId: "task_shared" },
          // Started a moment before the Task completed, saved after it.
          result: { status: "RUNNING" },
          updatedAt: new Date("2026-10-23T10:00:00.002Z"),
        },
      ];
      toolCallFindFirstMock.mockImplementation(
        async ({
          where,
        }: {
          where: {
            turnId: string;
            capability: string;
            input: { equals: string };
            result: { equals: string };
            updatedAt: { gte: Date };
          };
        }) =>
          reads.find(
            (read) =>
              read.turnId === where.turnId &&
              read.capability === where.capability &&
              read.input.taskId === where.input.equals &&
              read.result.status === where.result.equals &&
              read.updatedAt >= where.updatedAt.gte,
          ) ?? null,
      );
      delegationFindManyMock.mockResolvedValue([runDelegation()]);
      expect((await sync()).woken).toBe(1);
      expect(
        startTurnMock.mock.calls[0]![0].eventBatch[0].followUpDelegationIds,
      ).toEqual(["d1"]);
    });

    it("hands the follow-up on when the run read the result and then failed", async () => {
      runTurn.status = "FAILED";
      toolCallFindFirstMock.mockResolvedValue({ id: "read" });
      delegationFindManyMock.mockResolvedValue([runDelegation()]);
      expect((await sync()).woken).toBe(1);
      expect(
        startTurnMock.mock.calls[0]![0].eventBatch[0].followUpDelegationIds,
      ).toEqual(["d1"]);
    });

    it("never restarts a plan the owner stopped with the run", async () => {
      runTurn.status = "CANCEL_REQUESTED";
      delegationFindManyMock.mockResolvedValue([runDelegation()]);
      expect((await sync()).woken).toBe(0);
      runTurn.status = "CANCELLED";
      expect((await sync()).woken).toBe(0);
      expect(startTurnMock).not.toHaveBeenCalled();
      expect(delegationUpdateMock).toHaveBeenCalledOnce();
    });

    it("carries the follow-up out once, however often the scan replays", async () => {
      runTurn.status = "FAILED";
      const delegation = runDelegation();
      delegationFindManyMock.mockResolvedValue([delegation]);
      // What Core records when it starts the wake: the change is seen and
      // the plan is claimed by that turn.
      startTurnMock.mockImplementation(async () => {
        Object.assign(delegation, {
          lastSeenStatus: "COMPLETED",
          lastSeenEventId: delegation.task.events[0]!.id,
          lastSeenEventAt: delegation.task.events[0]!.createdAt,
          followUpTurnId: "turn_event",
        });
        return {
          turnId: "turn_event",
          status: "RUNNING",
          reconciliationLeaseToken: "lease",
        };
      });
      expect((await sync()).woken).toBe(1);
      expect((await sync()).woken).toBe(0);
      expect(startTurnMock).toHaveBeenCalledOnce();
    });
  });

  it("does not wake the bot for a status change it made itself", async () => {
    const delegation = taskDelegation("a", "DRAFT", "COMPLETED");
    delegation.task.events = [
      {
        id: "event-1",
        comment: "Closed at the owner's request",
        createdAt: new Date(),
        sokoBotId: turn.sokoBotId,
      },
    ];
    delegationFindManyMock.mockResolvedValue([delegation]);
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result.woken).toBe(0);
    expect(startTurnMock).not.toHaveBeenCalled();
    expect(delegationUpdateMock).toHaveBeenCalledOnce();
  });

  it("wakes the bot for a Task whose background run has ended", async () => {
    delegationFindManyMock.mockResolvedValue([
      {
        ...taskDelegation("a", "READY", "COMPLETED"),
        turn: { ...turn, parentTurnId: "chat_turn", status: "FAILED" },
      },
    ]);
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result.woken).toBe(1);
  });

  it("runs a shared bot's event turn for its Requester, not the TaskEvent's author", async () => {
    const delegation = taskDelegation("a", "READY", "COMPLETED");
    delegation.task.events = [
      {
        id: "ev_a",
        comment: "Done",
        createdAt: new Date(1),
        userId: "member_2",
      },
    ];
    delegationFindManyMock.mockResolvedValue([delegation]);
    botFindUniqueMock.mockResolvedValue({
      userId: null,
      createdByUserId: "creator_1",
      workspace: { organizationId: "org_1" },
    });

    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result.woken).toBe(1);
    expect(memberFindManyMock).not.toHaveBeenCalled();
    expect(startTurnMock.mock.calls[0]?.[0]).toMatchObject({
      userId: "user_1",
      sokoBotId: "bot_1",
      workspaceId: "ws_1",
      source: "EVENT",
    });
  });

  it("runs a shared bot's self-started work for nobody", async () => {
    delegationFindManyMock.mockResolvedValue([
      {
        ...taskDelegation("a", "READY", "COMPLETED"),
        turn: { ...turn, requestedByUserId: null, sokoBot: { userId: null } },
      },
    ]);
    botFindUniqueMock.mockResolvedValue({
      userId: null,
      createdByUserId: null,
      workspace: { organizationId: "org_1" },
    });

    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result).toMatchObject({ woken: 1, failed: 0 });
    expect(startTurnMock.mock.calls[0]?.[0]).toMatchObject({
      userId: null,
      sokoBotId: "bot_1",
    });
  });

  it("wakes a shared bot once per asking member, never one member for another", async () => {
    delegationFindManyMock.mockResolvedValue([
      {
        ...taskDelegation("a", "READY", "COMPLETED"),
        turn: {
          ...turn,
          requestedByUserId: "member_1",
          sokoBot: { userId: null },
        },
      },
      {
        ...taskDelegation("b", "READY", "COMPLETED"),
        turn: {
          ...turn,
          requestedByUserId: "member_2",
          sokoBot: { userId: null },
        },
      },
    ]);
    botFindUniqueMock.mockResolvedValue({
      userId: null,
      createdByUserId: null,
      workspace: { organizationId: "org_1" },
    });

    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result).toMatchObject({ woken: 2, failed: 0 });
    expect(
      startTurnMock.mock.calls.map(([call]) => [
        call.userId,
        call.eventBatch.map(({ entityId }: { entityId: string }) => entityId),
      ]),
    ).toEqual([
      ["member_1", ["task_a"]],
      ["member_2", ["task_b"]],
    ]);
  });

  it("baselines first observations and silent statuses without waking", async () => {
    delegationFindManyMock.mockResolvedValue([
      taskDelegation("new", null, "COMPLETED"),
      taskDelegation("running", "READY", "RUNNING"),
    ]);
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result.woken).toBe(0);
    expect(startTurnMock).not.toHaveBeenCalled();
    expect(delegationUpdateMock).toHaveBeenCalledTimes(2);
  });

  it("leaves the change unseen when the bot is busy so the next tick retries", async () => {
    delegationFindManyMock.mockResolvedValue([
      taskDelegation("a", "READY", "COMPLETED"),
    ]);
    startTurnMock.mockRejectedValue(new SokoBotBusyError("busy"));
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );

    expect(result).toEqual({ scanned: 1, woken: 0, deferred: 1, failed: 0 });
    expect(delegationUpdateMock).not.toHaveBeenCalled();
  });

  it.each(["credits", "seat", "cmo_paused", "daily_cap"] as const)(
    "leaves the change unseen without a failure when billing refuses the turn: %s",
    async (reason) => {
      delegationFindManyMock.mockResolvedValue([
        taskDelegation("a", "READY", "COMPLETED"),
      ]);
      startTurnMock.mockRejectedValue(
        new SokoBotBillingAccessError("refused", reason),
      );
      const result = await new SokoBotEventsSyncService().syncDelegatedWork(
        input,
      );

      expect(result).toEqual({ scanned: 1, woken: 0, deferred: 1, failed: 0 });
      expect(delegationUpdateMock).not.toHaveBeenCalled();
    },
  );

  it("wakes on job completion via the latest job event", async () => {
    delegationFindManyMock.mockResolvedValue([
      {
        id: "j",
        kind: "JOB",
        lastSeenStatus: "RUNNING",
        task: null,
        jobLink: {
          job: {
            id: "job_1",
            name: null,
            workspaceId: "ws_1",
            ownerId: "user_1",
            task: null,
            events: [{ status: "COMPLETED" }],
          },
        },
        turn,
      },
    ]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    const message = startTurnMock.mock.calls[0]?.[0].message;
    expect(message).toContain('Job "Agent job" (id job_1) is now COMPLETED');
    expect(message).toContain("Read each Job with get_job_status");
    expect(message).toContain("provide_job_input");
    expect(message).not.toContain("Read each Task");
  });

  it.each([
    { label: "no parent Task", task: null },
    {
      label: "a parent Task someone else owns",
      task: { visibility: "PUBLIC", ownerId: "other_owner" },
    },
  ])(
    "runs a shared bot's Job wake for the hiring member with $label",
    async ({ task }) => {
      delegationFindManyMock.mockResolvedValue([
        {
          id: "j",
          kind: "JOB",
          lastSeenStatus: "RUNNING",
          task: null,
          jobLink: {
            job: {
              id: "job_1",
              name: null,
              workspaceId: "ws_1",
              ownerId: "user_1",
              task,
              events: [{ status: "COMPLETED" }],
            },
          },
          turn,
        },
      ]);
      botFindUniqueMock.mockResolvedValue({
        userId: null,
        createdByUserId: "creator_1",
        workspace: { organizationId: "org_1" },
      });
      const live = ["user_1", "other_owner", "creator_1", "owner_1"];
      memberFindManyMock.mockImplementation(
        async (args: { where: { userId?: { in: string[] }; role?: string } }) =>
          live
            .filter((id) =>
              args.where.role
                ? id === "owner_1"
                : args.where.userId?.in.includes(id),
            )
            .map((id) => ({
              userId: id,
              user: { banned: false, banExpires: null },
            })),
      );

      await new SokoBotEventsSyncService().syncDelegatedWork(input);

      expect(startTurnMock.mock.calls[0]?.[0]).toMatchObject({
        userId: "user_1",
        sokoBotId: "bot_1",
      });
    },
  );

  it("does nothing while Soko Bot is disabled", async () => {
    getEnvMock.mockReturnValue({ SOKO_BOT_ENABLED: false });
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );
    expect(result.scanned).toBe(0);
    expect(delegationFindManyMock).not.toHaveBeenCalled();
  });

  it("formats the wake-up message as a checklist", () => {
    const message = buildEventMessage([
      {
        delegationId: "d",
        kind: "TASK",
        entityId: "t1",
        name: "Brief",
        from: null,
        to: "COMPLETED",
        note: null,
      },
    ]);
    expect(
      message.startsWith(
        'Delegated work changed status:\n- Task "Brief" (id t1) is now COMPLETED.',
      ),
    ).toBe(true);
  });
  it("tells the bot what a finished Task charged, so it can compare with the approval", () => {
    const message = buildEventMessage([
      {
        delegationId: "d",
        kind: "TASK",
        entityId: "t1",
        name: "Pricing research",
        from: "READY",
        to: "COMPLETED",
        note: null,
        creditsCharged: 421.31,
      },
    ]);
    expect(message).toContain(
      '- Task "Pricing research" (id t1) is now COMPLETED (was READY). Charged 421.31 credits.',
    );
    expect(message).toContain("say plainly if it went over");
  });

  it("tells the bot not to re-assign or re-create a Task when a Coworker declined or is at capacity", () => {
    const message = buildEventMessage([
      {
        delegationId: "d",
        kind: "TASK",
        entityId: "t1",
        name: "Daily summary",
        from: "READY",
        to: "FAILED",
        note: "At capacity until next week.",
      },
    ]);
    expect(message).toContain(
      "If the Coworker declined or is at capacity, never restart it with reply_to_task READY, re-assign, or re-create the same Task for them; report plainly to the owner and offer options.",
    );
  });

  it("retains overflow beyond eight changes and queues only the selected occurrences", async () => {
    delegationFindManyMock.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) =>
        taskDelegation(String(i), "READY", "FAILED"),
      ),
    );
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    expect(startTurnMock.mock.calls[0][0].eventBatch).toHaveLength(8);
    expect(delegationUpdateMock).not.toHaveBeenCalled();
  });

  it("wakes first actionable observations and repeated statuses with a new event", async () => {
    delegationFindManyMock.mockResolvedValue([
      {
        ...taskDelegation("a", "INPUT_REQUIRED", "INPUT_REQUIRED"),
        lastSeenEventId: "event-one",
        task: {
          ...taskDelegation("a", "INPUT_REQUIRED", "INPUT_REQUIRED").task,
          id: "task_a",
          name: "Task a",
          status: "INPUT_REQUIRED",
          events: [
            { id: "event-two", comment: "Please clarify the new requirement" },
          ],
        },
      },
      {
        ...taskDelegation("b", null, "INPUT_REQUIRED"),
        task: {
          ...taskDelegation("b", null, "INPUT_REQUIRED").task,
          events: [{ id: "fresh", comment: "new", createdAt: new Date() }],
        },
      },
    ]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    expect(startTurnMock.mock.calls[0][0].message).toContain(
      "Please clarify the new requirement",
    );
    expect(startTurnMock.mock.calls[0][0].eventBatch).toHaveLength(2);
  });

  it("preserves the deployed Mainnet turn IDs, including mixed batches and status-only Jobs", () => {
    const job = {
      delegationId: "d",
      kind: "JOB" as const,
      entityId: "job-A",
      eventId: "evt-2",
      to: "COMPLETED",
      name: "job",
      from: null,
      note: null,
    };
    const task = {
      ...job,
      kind: "TASK" as const,
      entityId: "task-B",
      eventId: "evt-1",
    };
    const batches = [
      [job],
      [task],
      [job, task],
      [{ ...job, eventId: null }, job, task],
    ];
    expect(
      batches.map((batch) => sokoBotEventClientTurnId(batch, "mainnet")),
    ).toEqual([
      "event:a5637970a508ef2171b7437651bab62d60c4205d46f1515b450c701b8875584b",
      "event:879eaf8dba977ad16f1677c40a70c4e0a52ed513272df9fc585ab64afd7c6045",
      "event:db7562d831e3daef72210c64ee7b24f2e66cc6c7b4a5ae3b512cd6a6926c33a0",
      "event:9e767efbaecf83e803795507038d9910274cdac52c757020086d726bf380cf91",
    ]);
  });

  it("hashes full canonical occurrence identities without prefix collisions", () => {
    const change = {
      delegationId: "x".repeat(150),
      kind: "TASK" as const,
      entityId: "task",
      name: "task",
      from: "READY",
      to: "INPUT_REQUIRED",
      note: null,
      eventId: "event-one",
    };
    expect(sokoBotEventClientTurnId([change], "mainnet")).not.toBe(
      sokoBotEventClientTurnId(
        [{ ...change, eventId: "event-two" }],
        "mainnet",
      ),
    );
    expect(sokoBotEventClientTurnId([change], "mainnet")).toHaveLength(70);
  });

  it("hands a follow-up plan over on the wake that reports completion", async () => {
    delegationFindManyMock.mockResolvedValue([
      plannedDelegation("d1", "COMPLETED", "Give the findings to Alex."),
    ]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    const call = startTurnMock.mock.calls[0]![0];
    expect(call.message).toContain(
      "Follow-up plans you attached to this work:",
    );
    expect(call.message).toContain('Your plan: "Give the findings to Alex."');
    expect(call.message).toContain("Latest comment: Findings: A, B, C.");
    expect(call.eventBatch[0].followUpDelegationIds).toEqual(["d1"]);
  });

  it("shows a plan as pending, without claiming it, while the work waits", async () => {
    delegationFindManyMock.mockResolvedValue([
      plannedDelegation("d1", "INPUT_REQUIRED", "Give the findings to Alex."),
    ]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    const call = startTurnMock.mock.calls[0]![0];
    expect(call.message).toContain("Your plan for when it completes");
    expect(call.eventBatch[0].followUpDelegationIds).toBeUndefined();
  });

  describe("a follow-up the owner asked for in their chat", () => {
    const ownerChat = {
      ...turn,
      source: "CHAT",
      chainDepth: 0,
      askedByUserId: null as string | null,
      capabilityNames: [
        "create_task",
        "create_social_post",
        "generate_image",
        "publish_social_post",
        "schedule_social_post",
      ],
    };
    const draftPlan =
      "Draft an X post from the review on Padierfind's @padierfind account, with the images, for the owner's approval.";
    const capabilitiesOfWake = () =>
      startTurnMock.mock.calls[0]![0].presetRoute.capabilities as
        | string[]
        | undefined;

    it("wakes with the drafting tools that request had, never publishing", async () => {
      delegationFindManyMock.mockResolvedValue([
        { ...plannedDelegation("d1", "COMPLETED", draftPlan), turn: ownerChat },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      const capabilities = capabilitiesOfWake();
      expect(capabilities).toEqual(
        expect.arrayContaining([
          "create_social_post",
          "generate_image",
          // The event route's own tools stay.
          "create_task",
          "reply_to_task",
        ]),
      );
      expect(capabilities).not.toContain("publish_social_post");
      expect(capabilities).not.toContain("schedule_social_post");
      expect(startTurnMock.mock.calls[0]![0].message).toContain(
        "left for their approval",
      );
    });

    it("does the same for a background run the owner started in chat, not one Core started", async () => {
      const run = {
        ...ownerChat,
        parentTurnId: "chat_turn",
        status: "FAILED",
      };
      delegationFindManyMock.mockResolvedValue([
        {
          ...plannedDelegation("d1", "COMPLETED", draftPlan),
          turnId: "run_turn",
          turn: { ...run, parentTurn: { ...ownerChat, source: "CHAT" } },
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toContain("create_social_post");

      startTurnMock.mockClear();
      delegationFindManyMock.mockResolvedValue([
        {
          ...plannedDelegation("d1", "COMPLETED", draftPlan),
          turnId: "run_turn",
          turn: { ...run, parentTurn: { ...ownerChat, source: "INGEST" } },
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toBeUndefined();
    });

    it("does the same for a delegation the owner's daily schedule made", async () => {
      delegationFindManyMock.mockResolvedValue([
        {
          ...plannedDelegation("d1", "COMPLETED", draftPlan),
          turn: { ...ownerChat, source: "SCHEDULE" },
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      const capabilities = capabilitiesOfWake();
      expect(capabilities).toContain("create_social_post");
      expect(capabilities).not.toContain("publish_social_post");
    });

    it("keeps the event route while the plan is not due yet", async () => {
      delegationFindManyMock.mockResolvedValue([
        {
          ...plannedDelegation("d1", "INPUT_REQUIRED", draftPlan),
          turn: ownerChat,
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toBeUndefined();
    });

    it("keeps the event route on a redelivery after another turn carried the plan out", async () => {
      delegationFindManyMock.mockResolvedValue([
        {
          ...plannedDelegation("d1", "COMPLETED", draftPlan, "turn_before"),
          turn: ownerChat,
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toBeUndefined();
    });

    it("keeps the event route for work the owner did not ask for", async () => {
      delegationFindManyMock.mockResolvedValue([
        {
          ...plannedDelegation("d1", "COMPLETED", draftPlan),
          turn: { ...ownerChat, source: "EVENT", chainDepth: 1 },
        },
        {
          ...plannedDelegation("d2", "COMPLETED", draftPlan),
          turn: { ...ownerChat, askedByUserId: "teammate" },
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toBeUndefined();
    });

    it("preserves follow-up capabilities for matching project-scoped delegations and Project Cuso handoffs, and drops mismatched Projects", async () => {
      const projectAuthority = {
        version: 1,
        grantId: "grant-proj-1",
        origin: "owner_chat",
        sokoBotId: "bot_1",
        workspaceId: "ws_1",
        ownerUserId: "user_1",
        rootTurnId: "turn_1",
        targetScope: { kind: "project", projectId: "proj_1" },
        scope: "draft_and_workspace",
        socialMode: "draft_only",
        stopRule: { mode: "never" },
      };
      const base = plannedDelegation("d1", "COMPLETED", draftPlan);
      // Personal bot delegation scoped to proj_1 on a Task in proj_1 -> keeps drafting/media tools.
      delegationFindManyMock.mockResolvedValue([
        {
          ...base,
          authority: projectAuthority,
          task: { ...base.task, projectId: "proj_1" },
          turn: ownerChat,
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toEqual(
        expect.arrayContaining(["create_social_post", "generate_image"]),
      );

      // Same authority attached to a Task in a different Project -> drops inherited tools.
      startTurnMock.mockClear();
      delegationFindManyMock.mockResolvedValue([
        {
          ...base,
          authority: projectAuthority,
          task: { ...base.task, projectId: "proj_other" },
          turn: ownerChat,
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toBeUndefined();

      // Project Cuso shared bot (`userId: null`, `projectId: "proj_cmo"`) handoff keeps tools.
      startTurnMock.mockClear();
      delegationFindManyMock.mockResolvedValue([
        {
          ...base,
          authority: {
            ...projectAuthority,
            targetScope: { kind: "project", projectId: "proj_cmo" },
            socialMode: "full",
          },
          task: { ...base.task, projectId: null },
          turn: {
            ...ownerChat,
            versionId: "cmo-v24",
            sokoBot: { userId: null, projectId: "proj_cmo" },
          },
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toEqual(
        expect.arrayContaining(["create_social_post", "generate_image"]),
      );
    });

    it("preserves public fractional followUpAllows (e.g. 5.5 credits) through authority derivation and wake preparation", async () => {
      const publicAllows = sokoBotFollowUpAllowsSchema.parse({
        images: 2,
        maxCredits: 5.5,
      });
      const derivedAuthority = await deriveDelegationAuthority(
        {
          id: "turn_1",
          sokoBotId: "bot_1",
          workspaceId: "ws_1",
          versionId: "v36",
          source: "CHAT",
          parentTurnId: null,
          askedByUserId: null,
          requestedByUserId: "user_1",
          actingUserId: "user_1",
          chainDepth: 0,
        },
        { followUpAllows: publicAllows },
      );
      expect(derivedAuthority.limits?.maxMediaCredits).toBe(5.5);

      const base = plannedDelegation("d_frac", "COMPLETED", draftPlan);
      // 1. Persisted authority with fractional 5.5-credit cap wakes cleanly.
      delegationFindManyMock.mockResolvedValue([
        {
          ...base,
          followUpAllows: publicAllows,
          authority: derivedAuthority,
          turn: ownerChat,
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toEqual(
        expect.arrayContaining(["create_social_post", "generate_image"]),
      );
      expect(startTurnMock.mock.calls[0]![0].message).toContain(
        "at most 2 images and 5.5 credits on media",
      );

      // 2. Legacy pre-migration row (`authority: null`) with 5.5 credits also wakes cleanly.
      startTurnMock.mockClear();
      delegationFindManyMock.mockResolvedValue([
        {
          ...base,
          followUpAllows: publicAllows,
          authority: null,
          turn: ownerChat,
        },
      ]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(capabilitiesOfWake()).toEqual(
        expect.arrayContaining(["create_social_post", "generate_image"]),
      );
      expect(startTurnMock.mock.calls[0]![0].message).toContain(
        "at most 2 images and 5.5 credits on media",
      );
    });
  });

  it("never repeats a plan another turn already carried out", async () => {
    delegationFindManyMock.mockResolvedValue([
      plannedDelegation("d1", "COMPLETED", "Give it to Alex.", "turn_before"),
    ]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    const call = startTurnMock.mock.calls[0]![0];
    expect(call.message).not.toContain("Give it to Alex.");
    expect(call.eventBatch[0].followUpDelegationIds).toBeUndefined();
  });

  describe("a follow-up whose turn failed", () => {
    function seenDelegation() {
      const delegation = plannedDelegation(
        "d1",
        "COMPLETED",
        "Give the findings to Alex.",
        "turn_failed",
      );
      // The failed turn's start marked the completion seen.
      return {
        ...delegation,
        lastSeenStatus: "COMPLETED",
        lastSeenEventId: "event_COMPLETED",
        lastSeenEventAt: delegation.task.events[0]!.createdAt,
      };
    }

    it("hands the plan over once more, taking it from the failed turn", async () => {
      turnFindManyMock.mockResolvedValue([
        {
          id: "turn_failed",
          eventInbox: [{ eventId: "event_COMPLETED", entityId: "task_shared" }],
        },
      ]);
      delegationFindManyMock.mockResolvedValue([seenDelegation()]);
      const result = await new SokoBotEventsSyncService().syncDelegatedWork(
        input,
      );
      expect(result.woken).toBe(1);
      const call = startTurnMock.mock.calls[0]![0];
      expect(call.message).toContain('Your plan: "Give the findings to Alex."');
      expect(call.eventBatch[0]).toMatchObject({
        eventId: "event_COMPLETED:follow-up-retry",
        followUpDelegationIds: ["d1"],
        followUpRetryOfTurnId: "turn_failed",
      });
      expect(turnFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ["turn_failed"] }, status: "FAILED" },
        }),
      );
    });

    it("leaves a plan alone whose retry failed too", async () => {
      turnFindManyMock.mockResolvedValue([
        {
          id: "turn_failed",
          eventInbox: [
            {
              eventId: "event_COMPLETED:follow-up-retry",
              entityId: "task_shared",
            },
          ],
        },
      ]);
      delegationFindManyMock.mockResolvedValue([seenDelegation()]);
      const result = await new SokoBotEventsSyncService().syncDelegatedWork(
        input,
      );
      expect(result.woken).toBe(0);
    });

    it("keeps another Task's first retry when the failed turn also carried this one's", async () => {
      // One failed wake held Task A's retry and Task B's first hand-over.
      turnFindManyMock.mockResolvedValue([
        {
          id: "turn_failed",
          eventInbox: [
            {
              eventId: "event_COMPLETED:follow-up-retry",
              entityId: "task_shared",
            },
            { eventId: "event_b_COMPLETED", entityId: "task_b" },
          ],
        },
      ]);
      const taskB = seenDelegation();
      delegationFindManyMock.mockResolvedValue([
        seenDelegation(),
        {
          ...taskB,
          id: "d2",
          followUp: "Send Hannah's summary to the owner.",
          lastSeenEventId: "event_b_COMPLETED",
          task: {
            ...taskB.task,
            id: "task_b",
            name: "Task b",
            events: [{ ...taskB.task.events[0]!, id: "event_b_COMPLETED" }],
          },
        },
      ]);
      const result = await new SokoBotEventsSyncService().syncDelegatedWork(
        input,
      );
      expect(result.woken).toBe(1);
      const call = startTurnMock.mock.calls[0]![0];
      expect(call.eventBatch).toHaveLength(1);
      expect(call.eventBatch[0]).toMatchObject({
        entityId: "task_b",
        eventId: "event_b_COMPLETED:follow-up-retry",
        followUpDelegationIds: ["d2"],
        followUpRetryOfTurnId: "turn_failed",
      });
      expect(call.message).not.toContain("Give the findings to Alex.");
    });

    it("leaves a plan alone whose turn did not fail", async () => {
      delegationFindManyMock.mockResolvedValue([seenDelegation()]);
      const result = await new SokoBotEventsSyncService().syncDelegatedWork(
        input,
      );
      expect(result.woken).toBe(0);
    });
  });

  it("wakes for a hired Agent's Job that finished before the first scan, when a plan waits on it", async () => {
    delegationFindManyMock.mockResolvedValue([
      {
        id: "d1",
        kind: "JOB",
        lastSeenStatus: null,
        lastSeenEventId: null,
        lastSeenEventAt: null,
        task: null,
        jobLink: {
          job: {
            id: "job_1",
            name: "Market scan",
            ownerId: "user_1",
            workspaceId: "ws_1",
            task: null,
            events: [
              {
                id: "job_event_done",
                status: "COMPLETED",
                createdAt: new Date(),
              },
            ],
          },
        },
        turn,
        followUp:
          "Draft a LinkedIn post from the scan for the owner's approval.",
        followUpTurnId: null,
      },
    ]);
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );
    expect(result.woken).toBe(1);
    expect(
      startTurnMock.mock.calls[0]![0].eventBatch[0].followUpDelegationIds,
    ).toEqual(["d1"]);
  });

  it("claims plans of every delegation on the Task once, on one occurrence", async () => {
    delegationFindManyMock.mockResolvedValue([
      plannedDelegation("d1", "COMPLETED", "Give it to Alex."),
      plannedDelegation("d2", "COMPLETED", "Tell the owner."),
    ]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    const call = startTurnMock.mock.calls[0]![0];
    const claims = call.eventBatch.flatMap(
      (occurrence: { followUpDelegationIds?: string[] }) =>
        occurrence.followUpDelegationIds ?? [],
    );
    expect(claims.sort()).toEqual(["d1", "d2"]);
    expect(call.message).toContain('"Give it to Alex." and "Tell the owner."');
  });

  it("defers, rather than fails, when another turn took the plan first", async () => {
    delegationFindManyMock.mockResolvedValue([
      plannedDelegation("d1", "COMPLETED", "Give it to Alex."),
    ]);
    startTurnMock.mockRejectedValue(new SokoBotBusyError("handed over"));
    const result = await new SokoBotEventsSyncService().syncDelegatedWork(
      input,
    );
    expect(result).toMatchObject({ woken: 0, deferred: 1, failed: 0 });
  });

  it("settles plans by kind: a failed Task can still be restarted, a failed Job cannot", () => {
    const base = {
      delegationId: "d1",
      entityId: "e1",
      name: "Work",
      from: "READY",
      note: null,
      followUp: "Next step.",
    };
    const plan = (kind: "TASK" | "JOB", to: string) =>
      followUpPlans([{ ...base, kind, to }])[0];
    expect(plan("TASK", "COMPLETED").due).toBe(true);
    expect(plan("TASK", "CANCELED").due).toBe(true);
    expect(plan("TASK", "FAILED").due).toBe(false);
    expect(plan("JOB", "FAILED").due).toBe(true);
    expect(plan("JOB", "AWAITING_INPUT").due).toBe(false);
    expect(
      buildEventMessage([{ ...base, kind: "JOB", to: "FAILED" }]),
    ).toContain('your plan "Next step." will not run');
  });

  it("revokes delegation follow-up capabilities and media allowances when its schedule is disabled/deleted or root turn is cancelled", async () => {
    const SCHED_ID = "01960000-0000-7000-8000-000000000601";
    const ROOT_ID = "01960000-0000-7000-8000-000000000602";
    const baseAuthority = {
      version: 1,
      grantId: "del-sched-rev-1",
      origin: "owner_chat",
      sokoBotId: "bot_1",
      workspaceId: "ws_1",
      ownerUserId: "user_1",
      rootTurnId: ROOT_ID,
      scheduleId: SCHED_ID,
      targetScope: { kind: "workspace" },
      scope: "draft_and_workspace",
      socialMode: "draft_only",
      limits: {
        grantId: "del-sched-rev-1",
        period: "per_occurrence",
        images: 1,
        maxMediaCredits: 10,
      },
      stopRule: { mode: "never" },
    };
    const makeDelegation = (id: string) => ({
      ...plannedDelegation(
        id,
        "COMPLETED",
        "Make a hero image and draft post.",
      ),
      authority: baseAuthority,
      followUpAllows: { images: 1, maxCredits: 10 },
      turn: {
        ...turn,
        id: ROOT_ID,
        source: "SCHEDULE",
        chainDepth: 0,
        askedByUserId: null,
        capabilityNames: ["generate_image", "create_social_post", "list_tasks"],
        sokoBot: { userId: "user_1" },
      },
    });

    // 1. Enabled schedule + live root -> preserves follow-up presetRoute and media allowance.
    delegationFindManyMock.mockResolvedValueOnce([makeDelegation("d-live")]);
    scheduleFindManyMock.mockResolvedValueOnce([
      {
        id: SCHED_ID,
        sokoBotId: "bot_1",
        enabled: true,
        runOnce: false,
        lastRunAt: null,
      },
    ]);
    turnFindManyMock.mockResolvedValueOnce([]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    const liveCall = startTurnMock.mock.calls[0]![0];
    expect(liveCall.presetRoute?.capabilities).toEqual(
      expect.arrayContaining(["generate_image", "create_social_post"]),
    );
    expect(liveCall.message).toContain("at most 1 image");

    // 2. Disabled recurring schedule -> strips presetRoute capabilities and media allowance.
    startTurnMock.mockClear();
    delegationFindManyMock.mockResolvedValueOnce([makeDelegation("d-paused")]);
    scheduleFindManyMock.mockResolvedValueOnce([
      {
        id: SCHED_ID,
        sokoBotId: "bot_1",
        enabled: false,
        runOnce: false,
        lastRunAt: new Date("2026-10-23T10:00:00Z"),
      },
    ]);
    turnFindManyMock.mockResolvedValueOnce([]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    const pausedCall = startTurnMock.mock.calls[0]![0];
    expect(pausedCall.presetRoute?.capabilities).toBeUndefined();
    expect(pausedCall.message).not.toContain("at most 1 image");

    // 3. Cancelled rootTurnId -> strips presetRoute capabilities and media allowance.
    startTurnMock.mockClear();
    delegationFindManyMock.mockResolvedValueOnce([
      makeDelegation("d-cancelled"),
    ]);
    scheduleFindManyMock.mockResolvedValueOnce([
      {
        id: SCHED_ID,
        sokoBotId: "bot_1",
        enabled: true,
        runOnce: false,
        lastRunAt: null,
      },
    ]);
    turnFindManyMock.mockResolvedValueOnce([
      { id: ROOT_ID, sokoBotId: "bot_1" },
    ]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    const cancelledCall = startTurnMock.mock.calls[0]![0];
    expect(cancelledCall.presetRoute?.capabilities).toBeUndefined();
    expect(cancelledCall.message).not.toContain("at most 1 image");

    // 4. Spent one-time schedule (`runOnce: true, lastRunAt != null`) stays authorized.
    startTurnMock.mockClear();
    delegationFindManyMock.mockResolvedValueOnce([
      makeDelegation("d-spent-once"),
    ]);
    scheduleFindManyMock.mockResolvedValueOnce([
      {
        id: SCHED_ID,
        sokoBotId: "bot_1",
        enabled: false,
        runOnce: true,
        lastRunAt: new Date("2026-10-23T10:00:00Z"),
      },
    ]);
    turnFindManyMock.mockResolvedValueOnce([]);
    await new SokoBotEventsSyncService().syncDelegatedWork(input);
    const spentOnceCall = startTurnMock.mock.calls[0]![0];
    expect(spentOnceCall.presetRoute?.capabilities).toEqual(
      expect.arrayContaining(["generate_image", "create_social_post"]),
    );
    expect(spentOnceCall.message).toContain("at most 1 image");
  });

  it("sets ownerOriginatedFollowUp only for owner-originated non-system delegations", async () => {
    const baseTask = (id: string) => ({
      ...taskDelegation(id, "READY", "COMPLETED"),
      followUp: null,
      followUpAllows: null,
      followUpTurnId: null,
      task: {
        ...taskDelegation(id, "READY", "COMPLETED").task,
        events: [
          {
            id: `ev_${id}`,
            comment: "Done",
            createdAt: new Date("2026-10-23T12:00:00Z"),
            sokoBotId: null,
          },
        ],
      },
    });

    const cases: Array<{
      label: string;
      delegation: Record<string, unknown>;
      expected: boolean;
    }> = [
      {
        label: "owner direct CHAT delegation",
        delegation: {
          ...baseTask("own-chat"),
          authority: null,
          turn: {
            ...turn,
            id: "turn_owner_chat",
            source: "CHAT",
            chainDepth: 0,
            askedByUserId: null,
            capabilityNames: ["create_task"],
            sokoBot: { userId: "user_1" },
            parentTurn: null,
          },
        },
        expected: true,
      },
      {
        label:
          "owner custom schedule delegation with verified owner_schedule authority",
        delegation: {
          ...baseTask("own-sched"),
          authority: {
            version: 1,
            grantId: "grant-own-sched",
            origin: "owner_schedule",
            sokoBotId: "bot_1",
            workspaceId: "ws_1",
            ownerUserId: "user_1",
            rootTurnId: "turn_owner_sched",
            targetScope: { kind: "workspace" },
            scope: "draft_and_workspace",
            socialMode: "draft_only",
            stopRule: { mode: "never" },
          },
          turn: {
            ...turn,
            id: "turn_owner_sched",
            source: "SCHEDULE",
            chainDepth: 0,
            askedByUserId: null,
            capabilityNames: ["create_task"],
            sokoBot: { userId: "user_1" },
            parentTurn: null,
          },
        },
        expected: true,
      },
      {
        label: "teammate CHAT delegation on personal bot",
        delegation: {
          ...baseTask("teammate-chat"),
          authority: null,
          turn: {
            ...turn,
            id: "turn_teammate_chat",
            source: "CHAT",
            chainDepth: 0,
            askedByUserId: "teammate_2",
            capabilityNames: ["create_task"],
            sokoBot: { userId: "user_1" },
            parentTurn: null,
          },
        },
        expected: false,
      },
      {
        label: "assistant-hop delegation (chainDepth > 0)",
        delegation: {
          ...baseTask("bot-hop"),
          authority: null,
          turn: {
            ...turn,
            id: "turn_bot_hop",
            source: "CHAT",
            chainDepth: 1,
            askedByUserId: null,
            capabilityNames: ["create_task"],
            sokoBot: { userId: "user_1" },
            parentTurn: null,
          },
        },
        expected: false,
      },
      {
        label: "system rhythm (standup) with persisted system authority",
        delegation: {
          ...baseTask("standup-auth"),
          authority: {
            version: 1,
            grantId: "grant-standup",
            origin: "system",
            sokoBotId: "bot_1",
            workspaceId: "ws_1",
            ownerUserId: null,
            rootTurnId: "turn_standup",
            targetScope: { kind: "workspace" },
            scope: "read_only",
            socialMode: "none",
            stopRule: { mode: "never" },
          },
          turn: {
            ...turn,
            id: "turn_standup",
            source: "SCHEDULE",
            chainDepth: 0,
            askedByUserId: null,
            capabilityNames: ["create_task"],
            sokoBot: { userId: "user_1" },
            parentTurn: null,
          },
        },
        expected: false,
      },
      {
        label:
          "system rhythm (standup) without persisted authority fails closed",
        delegation: {
          ...baseTask("standup-legacy"),
          authority: null,
          turn: {
            ...turn,
            id: "turn_standup_legacy",
            source: "SCHEDULE",
            chainDepth: 0,
            askedByUserId: null,
            capabilityNames: ["create_task"],
            sokoBot: { userId: "user_1" },
            parentTurn: null,
          },
        },
        expected: false,
      },
      {
        label: "unowned shared-bot delegation (userId: null)",
        delegation: {
          ...baseTask("shared-unowned"),
          authority: null,
          task: {
            ...baseTask("shared-unowned").task,
            ownerId: null,
          },
          turn: {
            ...turn,
            id: "turn_shared_unowned",
            requestedByUserId: null,
            source: "SCHEDULE",
            chainDepth: 0,
            askedByUserId: null,
            capabilityNames: ["create_task"],
            sokoBot: { userId: null },
            parentTurn: null,
          },
        },
        expected: false,
      },
    ];

    for (const testCase of cases) {
      startTurnMock.mockClear();
      delegationFindManyMock.mockResolvedValueOnce([testCase.delegation]);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      expect(startTurnMock, testCase.label).toHaveBeenCalledTimes(1);
      expect(
        startTurnMock.mock.calls[0]![0].ownerOriginatedFollowUp,
        testCase.label,
      ).toBe(testCase.expected);
    }
  });

  it("sets delegationRequiresWakeModel only for owner COMPLETED+followUp or DECLINED/FAILED delegations", async () => {
    const makeTaskEventDelegation = (
      id: string,
      status: string,
      followUp: string | null,
      turnOverrides: Record<string, unknown> = {},
      delegationOverrides: Record<string, unknown> = {},
    ) => {
      const base = taskDelegation(id, "READY", status);
      return {
        ...base,
        followUp,
        followUpAllows: null,
        followUpTurnId: null,
        ...delegationOverrides,
        turn: {
          ...base.turn,
          source: "CHAT",
          requestedByUserId: "user_1",
          askedByUserId: null,
          chainDepth: 0,
          capabilityNames: ["create_task", "create_social_post"],
          sokoBot: { userId: "user_1" },
          parentTurn: null,
          ...turnOverrides,
        },
        task: {
          ...base.task,
          events: [
            {
              id: `ev_${id}`,
              status,
              comment:
                status === "FAILED" ? "At capacity until Monday" : "Done",
              createdAt: new Date("2026-10-23T12:00:00Z"),
              sokoBotId: null,
            },
          ],
        },
      };
    };

    const SCHED_ID = "01960000-0000-7000-8000-000000000901";
    const ROOT_TURN_ID = "01960000-0000-7000-8000-000000000902";
    const validScheduleAuthority = {
      version: 1,
      grantId: "grant-owner-sched-wake",
      origin: "owner_schedule",
      sokoBotId: "bot_1",
      workspaceId: "ws_1",
      ownerUserId: "user_1",
      rootTurnId: ROOT_TURN_ID,
      scheduleId: SCHED_ID,
      targetScope: { kind: "workspace" },
      scope: "owner_writes",
      socialMode: "draft_only",
      stopRule: { mode: "never" },
    };
    expect(parseOwnerAuthority(validScheduleAuthority)).not.toBeNull();

    const makeJobEventDelegation = (
      id: string,
      status: string,
      followUp: string | null,
      turnOverrides: Record<string, unknown> = {},
    ) => ({
      id,
      kind: "JOB",
      lastSeenStatus: "RUNNING",
      task: null,
      jobLink: {
        job: {
          id: `job_${id}`,
          name: `Job ${id}`,
          ownerId: "user_1",
          workspaceId: "ws_1",
          task: null,
          events: [
            {
              id: `jev_${id}`,
              status,
              createdAt: new Date("2026-10-23T12:00:00Z"),
            },
          ],
        },
      },
      followUp,
      followUpAllows: null,
      followUpTurnId: null,
      authority: null,
      turn: {
        ...turn,
        source: "CHAT",
        requestedByUserId: "user_1",
        askedByUserId: null,
        chainDepth: 0,
        capabilityNames: ["hire_agent", "create_social_post"],
        sokoBot: { userId: "user_1" },
        parentTurn: null,
        ...turnOverrides,
      },
    });

    const cases: Array<{
      label: string;
      delegations: unknown[];
      taskEvents?: Array<{
        id: string;
        createdAt: Date;
        status: string;
        comment: string | null;
        sokoBotId: string | null;
      }>;
      scheduleRows?: Array<{
        id: string;
        sokoBotId: string;
        enabled: boolean;
        runOnce: boolean;
        lastRunAt: Date | null;
      }>;
      cancelledRootTurnRows?: Array<{ id: string; sokoBotId: string }>;
      expectScheduleLookup?: boolean;
      expectTurnLookup?: boolean;
      expectedOwnerOriginated: boolean;
      expectedRequiresWakeModel: boolean;
    }> = [
      {
        label: "owner COMPLETED task with non-empty followUp",
        delegations: [
          makeTaskEventDelegation(
            "t_ok",
            "COMPLETED",
            "Draft the social post from the result",
          ),
        ],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: true,
      },
      {
        label:
          "owner FAILED (declined) task with followUp upgrades to wakeModel",
        delegations: [
          makeTaskEventDelegation(
            "t_declined_plan",
            "FAILED",
            "Draft the social post from the result",
          ),
        ],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: true,
      },
      {
        label:
          "owner FAILED (declined) task without followUp upgrades to wakeModel",
        delegations: [
          makeTaskEventDelegation("t_declined_plain", "FAILED", null),
        ],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: true,
      },
      {
        label: "owner CANCELED task with followUp stays false",
        delegations: [
          makeTaskEventDelegation(
            "t_canceled",
            "CANCELED",
            "Draft the social post from the result",
          ),
        ],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: false,
      },
      {
        label: "owner INPUT_REQUIRED non-terminal task stays false",
        delegations: [
          makeTaskEventDelegation(
            "t_input_req",
            "INPUT_REQUIRED",
            "Draft the social post from the result",
          ),
        ],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: false,
      },
      {
        label: "owner COMPLETED task without followUp stays false",
        delegations: [makeTaskEventDelegation("t_no_plan", "COMPLETED", null)],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: false,
      },
      {
        label: "owner COMPLETED task with whitespace-only followUp stays false",
        delegations: [
          makeTaskEventDelegation("t_blank_plan", "COMPLETED", "   "),
        ],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: false,
      },
      {
        label: "teammate COMPLETED task with followUp stays false",
        delegations: [
          makeTaskEventDelegation(
            "t_teammate",
            "COMPLETED",
            "Draft the social post",
            { askedByUserId: "teammate_2" },
          ),
        ],
        expectedOwnerOriginated: false,
        expectedRequiresWakeModel: false,
      },
      {
        label: "teammate FAILED task fails closed to false",
        delegations: [
          makeTaskEventDelegation("t_teammate_fail", "FAILED", null, {
            askedByUserId: "teammate_2",
          }),
        ],
        expectedOwnerOriginated: false,
        expectedRequiresWakeModel: false,
      },
      {
        label: "system rhythm FAILED task fails closed to false",
        delegations: [
          makeTaskEventDelegation("t_rhythm_fail", "FAILED", null, {
            source: "SCHEDULE",
            clientTurnId: "schedule:standup:2026-10-23",
          }),
        ],
        expectedOwnerOriginated: false,
        expectedRequiresWakeModel: false,
      },
      {
        label:
          "live owner schedule FAILED task without followUp (positive control) upgrades to wakeModel",
        delegations: [
          makeTaskEventDelegation(
            "t_live_sched_fail",
            "FAILED",
            null,
            {
              source: "SCHEDULE",
              clientTurnId: `schedule:${SCHED_ID}:2026-10-23`,
            },
            { authority: validScheduleAuthority },
          ),
        ],
        scheduleRows: [
          {
            id: SCHED_ID,
            sokoBotId: "bot_1",
            enabled: true,
            runOnce: false,
            lastRunAt: null,
          },
        ],
        cancelledRootTurnRows: [],
        expectScheduleLookup: true,
        expectTurnLookup: true,
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: true,
      },
      {
        label:
          "disabled owner schedule FAILED task without followUp fails closed to false",
        delegations: [
          makeTaskEventDelegation(
            "t_disabled_sched_fail",
            "FAILED",
            null,
            {
              source: "SCHEDULE",
              clientTurnId: `schedule:${SCHED_ID}:2026-10-23`,
            },
            { authority: validScheduleAuthority },
          ),
        ],
        scheduleRows: [
          {
            id: SCHED_ID,
            sokoBotId: "bot_1",
            enabled: false,
            runOnce: false,
            lastRunAt: new Date("2026-10-23T10:00:00Z"),
          },
        ],
        cancelledRootTurnRows: [],
        expectScheduleLookup: true,
        expectTurnLookup: true,
        expectedOwnerOriginated: false,
        expectedRequiresWakeModel: false,
      },
      {
        label:
          "deleted owner schedule FAILED task without followUp fails closed to false",
        delegations: [
          makeTaskEventDelegation(
            "t_deleted_sched_fail",
            "FAILED",
            null,
            {
              source: "SCHEDULE",
              clientTurnId: `schedule:${SCHED_ID}:2026-10-23`,
            },
            { authority: validScheduleAuthority },
          ),
        ],
        scheduleRows: [],
        cancelledRootTurnRows: [],
        expectScheduleLookup: true,
        expectTurnLookup: true,
        expectedOwnerOriginated: false,
        expectedRequiresWakeModel: false,
      },
      {
        label:
          "cancelled rootTurnId owner schedule FAILED task without followUp fails closed to false",
        delegations: [
          makeTaskEventDelegation(
            "t_cancelled_root_fail",
            "FAILED",
            null,
            {
              source: "SCHEDULE",
              clientTurnId: `schedule:${SCHED_ID}:2026-10-23`,
            },
            { authority: validScheduleAuthority },
          ),
        ],
        scheduleRows: [
          {
            id: SCHED_ID,
            sokoBotId: "bot_1",
            enabled: true,
            runOnce: false,
            lastRunAt: null,
          },
        ],
        cancelledRootTurnRows: [{ id: ROOT_TURN_ID, sokoBotId: "bot_1" }],
        expectScheduleLookup: true,
        expectTurnLookup: true,
        expectedOwnerOriginated: false,
        expectedRequiresWakeModel: false,
      },
      {
        label:
          "cancelled top-level owner CHAT turn (authority: null, followUp: null) FAILED task fails closed to false",
        delegations: [
          makeTaskEventDelegation(
            "t_cancelled_chat_fail",
            "FAILED",
            null,
            { status: "CANCELLED" },
            { authority: null },
          ),
        ],
        expectedOwnerOriginated: false,
        expectedRequiresWakeModel: false,
      },
      {
        label: "owner JOB FAILED without followUp upgrades to wakeModel",
        delegations: [makeJobEventDelegation("j_owner_fail", "FAILED", null)],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: true,
      },
      {
        label: "teammate JOB FAILED fails closed to false",
        delegations: [
          makeJobEventDelegation("j_teammate_fail", "FAILED", null, {
            askedByUserId: "teammate_2",
          }),
        ],
        expectedOwnerOriginated: false,
        expectedRequiresWakeModel: false,
      },
      {
        label: "bot-chained (chainDepth > 0) FAILED task fails closed to false",
        delegations: [
          makeTaskEventDelegation("t_chain_fail", "FAILED", null, {
            chainDepth: 1,
          }),
        ],
        expectedOwnerOriginated: false,
        expectedRequiresWakeModel: false,
      },
      {
        label:
          "mixed batch (teammate FAILED + owner COMPLETED without followUp) does not cross-promote",
        delegations: [
          makeTaskEventDelegation("t_mix_teammate_fail", "FAILED", null, {
            askedByUserId: "teammate_2",
          }),
          makeTaskEventDelegation("t_mix_owner_done", "COMPLETED", null),
        ],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: false,
      },
      {
        label:
          "mixed batch on one owner task (FAILED then later INPUT_REQUIRED) respects latestStatusByEntity -> false",
        delegations: [
          makeTaskEventDelegation(
            "t_retried_input",
            "INPUT_REQUIRED",
            null,
            {},
            { lastSeenEventAt: new Date("2026-10-23T11:59:00Z") },
          ),
        ],
        taskEvents: [
          {
            id: "ev_1",
            createdAt: new Date("2026-10-23T12:00:00Z"),
            status: "FAILED",
            comment: "Busy",
            sokoBotId: null,
          },
          {
            id: "ev_2",
            createdAt: new Date("2026-10-23T12:05:00Z"),
            status: "INPUT_REQUIRED",
            comment: "Clarify scope",
            sokoBotId: null,
          },
        ],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: false,
      },
      {
        label:
          "mixed batch on one owner task (INPUT_REQUIRED then later FAILED) respects latestStatusByEntity -> true",
        delegations: [
          makeTaskEventDelegation(
            "t_input_then_fail",
            "FAILED",
            null,
            {},
            { lastSeenEventAt: new Date("2026-10-23T11:59:00Z") },
          ),
        ],
        taskEvents: [
          {
            id: "ev_1",
            createdAt: new Date("2026-10-23T12:00:00Z"),
            status: "INPUT_REQUIRED",
            comment: "Need detail",
            sokoBotId: null,
          },
          {
            id: "ev_2",
            createdAt: new Date("2026-10-23T12:05:00Z"),
            status: "FAILED",
            comment: "Cannot complete",
            sokoBotId: null,
          },
        ],
        expectedOwnerOriginated: true,
        expectedRequiresWakeModel: true,
      },
    ];

    for (const testCase of cases) {
      startTurnMock.mockClear();
      taskEventFindManyMock.mockReset();
      scheduleFindManyMock.mockReset();
      turnFindManyMock.mockReset().mockResolvedValue([]);
      if (testCase.taskEvents) {
        taskEventFindManyMock.mockResolvedValueOnce(testCase.taskEvents);
      }
      if (testCase.scheduleRows !== undefined) {
        scheduleFindManyMock.mockResolvedValueOnce(testCase.scheduleRows);
      }
      if (testCase.cancelledRootTurnRows !== undefined) {
        turnFindManyMock.mockResolvedValueOnce(testCase.cancelledRootTurnRows);
      }
      delegationFindManyMock.mockResolvedValueOnce(testCase.delegations);
      await new SokoBotEventsSyncService().syncDelegatedWork(input);
      if (testCase.expectScheduleLookup) {
        expect(
          scheduleFindManyMock,
          `${testCase.label} (scheduleFindMany)`,
        ).toHaveBeenCalledTimes(1);
      }
      if (testCase.expectTurnLookup) {
        expect(
          turnFindManyMock,
          `${testCase.label} (turnFindMany)`,
        ).toHaveBeenCalledTimes(1);
      }
      expect(startTurnMock, testCase.label).toHaveBeenCalledTimes(1);
      expect(
        startTurnMock.mock.calls[0]![0].ownerOriginatedFollowUp,
        `${testCase.label} (ownerOriginatedFollowUp)`,
      ).toBe(testCase.expectedOwnerOriginated);
      expect(
        startTurnMock.mock.calls[0]![0].delegationRequiresWakeModel,
        `${testCase.label} (delegationRequiresWakeModel)`,
      ).toBe(testCase.expectedRequiresWakeModel);
    }
  });

  it("handles DECLINED status and mixed-batch superseding transitions in delegationBatchRequiresWakeModel", () => {
    const emptyClaimed = new Set<string>();
    const ownerDeclined = {
      delegationId: "del_1",
      entityId: "task_1",
      ownerOriginated: true,
      to: "DECLINED",
      followUp: null,
    };
    const teammateDeclined = {
      delegationId: "del_2",
      entityId: "task_2",
      ownerOriginated: false,
      to: "DECLINED",
      followUp: "Draft post",
    };

    expect(
      delegationBatchRequiresWakeModel(
        [ownerDeclined],
        [{ entityId: "task_1", to: "DECLINED" }],
        emptyClaimed,
      ),
    ).toBe(true);

    expect(
      delegationBatchRequiresWakeModel(
        [teammateDeclined],
        [{ entityId: "task_2", to: "DECLINED" }],
        emptyClaimed,
      ),
    ).toBe(false);

    // Owner task DECLINED earlier in the same batch, then retried -> IN_PROGRESS / READY.
    expect(
      delegationBatchRequiresWakeModel(
        [
          ownerDeclined,
          {
            delegationId: "del_1",
            entityId: "task_1",
            ownerOriginated: true,
            to: "IN_PROGRESS",
            followUp: null,
          },
        ],
        [
          { entityId: "task_1", to: "DECLINED" },
          { entityId: "task_1", to: "IN_PROGRESS" },
        ],
        emptyClaimed,
      ),
    ).toBe(false);

    // Owner task IN_PROGRESS earlier, then DECLINED at end of batch -> upgrades.
    expect(
      delegationBatchRequiresWakeModel(
        [
          {
            delegationId: "del_1",
            entityId: "task_1",
            ownerOriginated: true,
            to: "IN_PROGRESS",
            followUp: null,
          },
          ownerDeclined,
        ],
        [
          { entityId: "task_1", to: "IN_PROGRESS" },
          { entityId: "task_1", to: "DECLINED" },
        ],
        emptyClaimed,
      ),
    ).toBe(true);

    // Non-terminal READY / IN_PROGRESS never upgrades on its own.
    expect(
      delegationBatchRequiresWakeModel(
        [
          {
            delegationId: "del_3",
            entityId: "task_3",
            ownerOriginated: true,
            to: "READY",
            followUp: "Draft post",
          },
        ],
        [{ entityId: "task_3", to: "READY" }],
        emptyClaimed,
      ),
    ).toBe(false);
  });
});
