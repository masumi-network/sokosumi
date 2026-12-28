/**
 * A person decides a Coworker's spend request on a real PostgreSQL: the raw
 * locks on the Task and the request, and the savepoint that parks a Task
 * another transaction holds.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test "src/routes/v1/tasks/[id]/spend-approvals/spend-approvals.postgres.test.ts"
 */

import { randomUUID } from "node:crypto";
import {
  CoworkerGrantStatus,
  type Prisma,
  TaskSpendApprovalRail,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { revokeCoworkerGrant } from "@/helpers/coworker-grants";
import { parkTaskSpendApprovalCommitted } from "@/helpers/coworker-spend-approval-park";
import { sweepMasumiDisputesAndReminders } from "@/helpers/coworker-spend-notices";
import { errorHandler } from "@/helpers/error-handler";
import { dispatchTaskNotification } from "@/helpers/task-notifications";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { expectCoreLog } from "@/test/core-log";
import { backendPid, untilAllWaitOn, untilBlockedBy } from "@/test/lock-wait";
import { drainWaitUntil } from "@/test/wait-until";
import { createTaskScheduleTestApp } from "@/test-fixtures/task-schedule-app";
import mountGetTask from "../get";
import mount from "./routes";

vi.mock("@/helpers/task-notifications");
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const ownerId = randomUUID();
const strangerId = randomUUID();
const workspaceId = randomUUID();
const vendorId = randomUUID();
const coworkerId = randomUUID();
const HOUR = 3_600_000;

async function taskWith(status: TaskStatus): Promise<string> {
  const { id } = await prisma.task.create({
    data: {
      name: "Spend fixture",
      ownerId,
      workspaceId,
      assigneeId: coworkerId,
      status,
    },
  });
  return id;
}

/** A Task waiting for a person, and the request it waits on. */
async function requested(expiresAt = new Date(Date.now() + HOUR)) {
  const taskId = await taskWith(TaskStatus.APPROVAL_REQUIRED);
  const { id } = await prisma.taskSpendApproval.create({
    data: {
      taskId,
      coworkerId,
      workspaceId,
      rail: TaskSpendApprovalRail.JOB,
      quotedCents: 500n,
      reason: TaskSpendApprovalReason.APPROVE_EACH,
      expiresAt,
    },
  });
  return { taskId, id };
}

function decide(
  userId: string,
  { taskId, id }: { taskId: string; id: string },
  decision: "approve" | "deny",
): Promise<Response> {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId,
      organizationId: null,
      role: "user",
      authenticationMethod: "session",
    });
    await next();
  });
  app.onError(errorHandler);
  mount(app);
  return Promise.resolve(
    app.request(
      `http://localhost/${taskId}/spend-approvals/${id}/${decision}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(decision === "approve" ? { mode: "once" } : {}),
      },
    ),
  );
}

async function stored(taskId: string) {
  const task = await prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    select: {
      status: true,
      spendApprovals: { select: { status: true, approvedById: true } },
      events: { select: { status: true } },
    },
  });
  return {
    task: task.status,
    approvals: task.spendApprovals,
    events: task.events.length,
  };
}

const PENDING = {
  task: TaskStatus.APPROVAL_REQUIRED,
  approvals: [{ status: TaskSpendApprovalStatus.PENDING, approvedById: null }],
  events: 0,
};

/** Runs `change` on rows `lock` holds, after `act` started to wait on them. */
async function changedWhileWaiting<T>(
  lock: (tx: Prisma.TransactionClient) => Promise<unknown>,
  act: () => Promise<T>,
  change: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<T> {
  let result: Promise<T> | undefined;
  await prisma.$transaction(
    async (tx) => {
      await lock(tx);
      result = act();
      await untilBlockedBy(await backendPid(tx));
      await change(tx);
    },
    { timeout: 20_000 },
  );
  if (!result) throw new Error("Nothing waited");
  return await result;
}

describe.skipIf(!enabled)("Coworker spend decisions", () => {
  beforeAll(async () => {
    await prisma.user.createMany({
      data: [ownerId, strangerId].map((id) => ({
        id,
        name: "Spend fixture",
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    });
    await prisma.workspace.create({
      data: { id: workspaceId, userId: ownerId },
    });
    await prisma.vendor.create({
      data: {
        id: vendorId,
        name: "Spend fixture",
        slug: vendorId,
        coworkers: {
          create: { id: coworkerId, name: "Spend fixture", slug: coworkerId },
        },
      },
    });
    await prisma.coworkerGrant.create({
      data: { coworkerId, workspaceId, status: CoworkerGrantStatus.GRANTED },
    });
  });

  afterAll(async () => {
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.coworker.deleteMany({ where: { id: coworkerId } });
    await prisma.vendor.deleteMany({ where: { id: vendorId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, strangerId] } },
    });
  });

  it.each([
    ["approve", TaskSpendApprovalStatus.APPROVED],
    ["deny", TaskSpendApprovalStatus.DENIED],
  ] as const)(
    "lets the owner %s once, a stranger never",
    async (decision, status) => {
      const request = await requested();
      expect((await decide(strangerId, request, decision)).status).toBe(403);
      expect(await stored(request.taskId)).toEqual(PENDING);

      expect((await decide(ownerId, request, decision)).status).toBe(200);
      const decided = {
        task: TaskStatus.READY,
        approvals: [{ status, approvedById: ownerId }],
        events: 1,
      };
      expect(await stored(request.taskId)).toEqual(decided);

      expect((await decide(ownerId, request, "approve")).status).toBe(409);
      expect((await decide(ownerId, request, "deny")).status).toBe(409);
      expect(await stored(request.taskId)).toEqual(decided);
    },
  );

  it.each(["approve", "deny"] as const)(
    "does not %s a request through another Task",
    async (decision) => {
      const request = await requested();
      const other = await requested();
      expect(
        (await decide(ownerId, { ...request, taskId: other.taskId }, decision))
          .status,
      ).toBe(404);
      expect(await stored(request.taskId)).toEqual(PENDING);
      expect(await stored(other.taskId)).toEqual(PENDING);
    },
  );

  it("expires a late request instead of approving it", async () => {
    const request = await requested(new Date(Date.now() - 1_000));
    expect((await decide(ownerId, request, "approve")).status).toBe(403);
    expect(await stored(request.taskId)).toEqual({
      task: TaskStatus.READY,
      approvals: [
        { status: TaskSpendApprovalStatus.EXPIRED, approvedById: null },
      ],
      events: 0,
    });
  });

  it("refuses when the Task lost its Coworker while the approval waited", async () => {
    const request = await requested();
    const response = await changedWhileWaiting(
      (tx) =>
        tx.$queryRaw`SELECT "id" FROM ${sharedTable("task")} WHERE "id" = ${request.taskId} FOR UPDATE`,
      () => decide(ownerId, request, "approve"),
      (tx) =>
        tx.task.update({
          where: { id: request.taskId },
          data: { assigneeId: null },
        }),
    );
    expect(response.status).toBe(409);
    expect(await stored(request.taskId)).toEqual(PENDING);
  });

  it.each(["approve", "deny"] as const)(
    "refuses to %s a request cancelled while it waited",
    async (decision) => {
      const request = await requested();
      const response = await changedWhileWaiting(
        (tx) =>
          tx.$queryRaw`SELECT "id" FROM ${sharedTable("task_spend_approval")} WHERE "id" = ${request.id}::uuid FOR UPDATE`,
        () => decide(ownerId, request, decision),
        (tx) =>
          tx.taskSpendApproval.update({
            where: { id: request.id },
            data: { status: TaskSpendApprovalStatus.CANCELED },
          }),
      );
      expect(response.status).toBe(409);
      expect((await stored(request.taskId)).approvals).toEqual([
        { status: TaskSpendApprovalStatus.CANCELED, approvedById: null },
      ]);
    },
  );

  describe("parking a request", () => {
    const park = (taskId: string, idempotencyKey: string) =>
      parkTaskSpendApprovalCommitted({
        taskId,
        observedStatus: TaskStatus.RUNNING,
        coworkerId,
        workspaceId,
        network: "mainnet",
        rail: TaskSpendApprovalRail.JOB,
        agentId: null,
        agentName: null,
        quotedCents: 500n,
        reason: TaskSpendApprovalReason.APPROVE_EACH,
        overageCents: null,
        idempotencyKey,
        now: new Date(),
      });

    it("parks the Task with one open request", async () => {
      const taskId = await taskWith(TaskStatus.RUNNING);
      const first = await park(taskId, "a");
      expect(first.alreadyPending).toBe(false);
      expect(await park(taskId, "a")).toEqual(first);
      expect(await park(taskId, "b")).toEqual({
        ...first,
        alreadyPending: true,
      });
      expect(await stored(taskId)).toEqual({ ...PENDING, events: 1 });
    });

    /**
     * Parks while another transaction holds the Task, and returns once the
     * request is saved and the Task's status waits behind that transaction,
     * which runs `beforeRelease` last.
     */
    async function parkedWhileHeld(
      taskId: string,
      beforeRelease: (tx: Prisma.TransactionClient) => Promise<unknown> = () =>
        Promise.resolve(),
    ) {
      return await prisma.$transaction(
        async (tx) => {
          await tx.task.update({
            where: { id: taskId },
            data: { description: "held" },
          });
          const parked = await park(taskId, "held");
          expect(await stored(taskId)).toEqual({
            ...PENDING,
            task: TaskStatus.RUNNING,
          });
          await untilBlockedBy(await backendPid(tx));
          await beforeRelease(tx);
          return parked;
        },
        { timeout: 20_000 },
      );
    }

    it("parks a held Task once it is released", async () => {
      const taskId = await taskWith(TaskStatus.RUNNING);
      expect(await parkedWhileHeld(taskId)).toMatchObject({
        alreadyPending: false,
      });
      expect(await drainWaitUntil()).toEqual([]);
      expect(await stored(taskId)).toEqual({ ...PENDING, events: 1 });
      expect(dispatchTaskNotification).toHaveBeenCalledWith(
        expect.objectContaining({ id: taskId }),
        expect.any(String),
        TaskStatus.APPROVAL_REQUIRED,
        null,
      );
    });

    const openRequest = async (taskId: string) => ({
      taskId,
      id: (
        await prisma.taskSpendApproval.findFirstOrThrow({ where: { taskId } })
      ).id,
    });

    it("leaves a held Task alone when its request is denied meanwhile", async () => {
      const taskId = await taskWith(TaskStatus.RUNNING);
      await prisma.$transaction(
        async (tx) => {
          // Only the Task's row: the denial writes an event, and its trigger
          // needs the history row.
          await tx.$queryRaw`SELECT "id" FROM ${sharedTable("task")} WHERE "id" = ${taskId} FOR NO KEY UPDATE`;
          await park(taskId, "held");
          const request = await openRequest(taskId);
          expect((await decide(ownerId, request, "deny")).status).toBe(200);
        },
        { timeout: 20_000 },
      );
      expect(await drainWaitUntil()).toEqual([]);
      expect(await stored(taskId)).toEqual({
        task: TaskStatus.RUNNING,
        approvals: [
          { status: TaskSpendApprovalStatus.DENIED, approvedById: ownerId },
        ],
        events: 1,
      });
    });

    // The history row is the last lock parking takes, so holding it stops the
    // deferred park after it has read the open request. Which of the two
    // finishes first is open; the Task must not wait for a decided request.
    it.each([
      ["approve", TaskSpendApprovalStatus.APPROVED],
      ["deny", TaskSpendApprovalStatus.DENIED],
    ] as const)(
      "does not strand the Task when %s crosses a deferred park",
      async (decision, status) => {
        const taskId = await taskWith(TaskStatus.RUNNING);
        let response: Promise<Response> | undefined;
        await prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM ${sharedTable("history")} WHERE "entityId" = ${taskId} FOR UPDATE`;
            const holder = await backendPid(tx);
            await park(taskId, "held");
            const request = await openRequest(taskId);
            await untilBlockedBy(holder);
            response = decide(ownerId, request, decision);
            await untilAllWaitOn(holder, /./, 2);
          },
          { timeout: 20_000 },
        );
        expect((await response)?.status).toBe(200);
        expect(await drainWaitUntil()).toEqual([]);
        const after = await stored(taskId);
        expect(after.approvals).toEqual([{ status, approvedById: ownerId }]);
        expect([TaskStatus.RUNNING, TaskStatus.READY]).toContain(after.task);
      },
    );

    const MOVED = [
      ["waits for something else", { status: TaskStatus.AWAITING_EXTERNAL }],
      ["finishes", { status: TaskStatus.COMPLETED }],
      ["is archived", { archivedAt: new Date() }],
    ] as const;

    it.each(MOVED)(
      "leaves a held Task alone when it %s meanwhile",
      async (_, data) => {
        const taskId = await taskWith(TaskStatus.RUNNING);
        await parkedWhileHeld(taskId, (tx) =>
          tx.task.update({ where: { id: taskId }, data }),
        );
        expect(await drainWaitUntil()).toEqual([]);
        expect(await stored(taskId)).toEqual({
          ...PENDING,
          task: "status" in data ? data.status : TaskStatus.RUNNING,
        });
      },
    );

    it.each(MOVED)(
      "leaves a Task alone when it %s before the request is saved",
      async (_, data) => {
        const taskId = await taskWith(TaskStatus.RUNNING);
        await prisma.task.update({ where: { id: taskId }, data });
        await park(taskId, "late");
        expect(await drainWaitUntil()).toEqual([]);
        expect(await stored(taskId)).toEqual({
          ...PENDING,
          task: "status" in data ? data.status : TaskStatus.RUNNING,
        });
      },
    );

    it("reports a held Task it could not park", async () => {
      const taskId = await taskWith(TaskStatus.RUNNING);
      const errors = expectCoreLog(
        "error",
        "A Task was not parked for its spend request",
      );
      await parkedWhileHeld(taskId, async (tx) => {
        const holder = await backendPid(tx);
        // Between two attempts nothing waits, so try until one is caught.
        await vi.waitFor(
          async () => {
            const ended = await prisma.$queryRaw<unknown[]>`
              SELECT pg_terminate_backend("pid") FROM pg_stat_activity
              WHERE ${holder}::int = ANY(pg_blocking_pids("pid"))`;
            expect(ended).toHaveLength(1);
          },
          { timeout: 5_000 },
        );
      });
      expect(await drainWaitUntil()).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(await stored(taskId)).toEqual({
        ...PENDING,
        task: TaskStatus.RUNNING,
      });
    });
  });

  describe("releasing a parked Task", () => {
    const released = (status: TaskSpendApprovalStatus) => ({
      task: TaskStatus.READY,
      approvals: [{ status, approvedById: null }],
      events: 0,
    });

    it("releases it when the sweep expires its request", async () => {
      const late = await requested(new Date(Date.now() - 1_000));
      const open = await requested();
      await sweepMasumiDisputesAndReminders(createNetworkScope("mainnet"));
      expect(await stored(late.taskId)).toEqual(
        released(TaskSpendApprovalStatus.EXPIRED),
      );
      expect(await stored(open.taskId)).toEqual(PENDING);
    });

    it("releases it when a read finds its request expired", async () => {
      const { taskId } = await requested(new Date(Date.now() - 1_000));
      const response = await createTaskScheduleTestApp(
        mountGetTask,
        { actor: "user", userId: ownerId, organizationId: null, role: "user" },
        { workspaceId, userId: ownerId, organizationId: null },
      ).request(`http://localhost/${taskId}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: { status: TaskStatus.READY },
      });
      expect(await stored(taskId)).toEqual(
        released(TaskSpendApprovalStatus.EXPIRED),
      );
    });

    it("releases it when the Coworker's grant is revoked", async () => {
      const { taskId } = await requested();
      await revokeCoworkerGrant({
        coworkerId,
        workspaceId,
        actorUserId: ownerId,
      });
      expect(await stored(taskId)).toEqual(
        released(TaskSpendApprovalStatus.CANCELED),
      );
    });
  });
});
