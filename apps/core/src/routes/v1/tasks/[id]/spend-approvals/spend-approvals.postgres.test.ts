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
import { parkTaskSpendApprovalCommitted } from "@/helpers/coworker-spend-approval-park";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { backendPid, untilBlockedBy } from "@/test/lock-wait";
import { drainWaitUntil } from "@/test/wait-until";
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

    it("keeps the request when the Task stays held past the lock timeout", async () => {
      const taskId = await taskWith(TaskStatus.RUNNING);
      let parked: ReturnType<typeof park> | undefined;
      await prisma.$transaction(
        async (tx) => {
          await tx.task.update({
            where: { id: taskId },
            data: { description: "held" },
          });
          parked = park(taskId, "held");
          const waiting = await untilBlockedBy(await backendPid(tx));
          // The event's history trigger needs the Task's row too, so reaching
          // it means the savepoint took back only the failed status update.
          await vi.waitFor(
            async () => {
              // Not `tx`: a transaction sees one snapshot of this view.
              const [row] = await prisma.$queryRaw<
                Array<{ query: string }>
              >`SELECT "query" FROM pg_stat_activity WHERE "pid" = ${waiting}`;
              expect(row?.query).toMatch(/^INSERT INTO .*"taskEvent"/);
            },
            { timeout: 4_000 },
          );
        },
        { timeout: 20_000 },
      );
      expect(await parked).toMatchObject({ alreadyPending: false });
      expect(await drainWaitUntil()).toEqual([]);
      expect(await stored(taskId)).toMatchObject({
        approvals: PENDING.approvals,
        events: 1,
      });
    });
  });
});
