/**
 * Two-connection PostgreSQL concurrency proofs for `expectedStatus` on
 * `POST /v1/tasks/{id}/events*`:
 *
 * 1. `COMPLETED` (with credits) vs `FAILED` on `context-v1`, both asserting
 *    `expectedStatus: RUNNING`, in both orders -> exactly one commits and the
 *    other returns `409` (`kind: "task_status_conflict"`) with zero overwrite
 *    and zero duplicate debit.
 * 2. Standard comment-only `expectedStatus: OUT_OF_CREDITS` (`FOR NO KEY UPDATE
 *    NOWAIT`) racing a concurrent credit top-up (`markOutOfCreditsTasksAsToppedUp`)
 *    -> `NOWAIT` immediately aborts and retries on `55P03` instead of deadlocking
 *    with the history trigger, so the top-up commits `CREDITS_TOPPED_UP` and the
 *    comment returns `409 task_status_conflict`.
 * 3. Standard credit-only `expectedStatus: RUNNING` racing account deletion
 *    (`prepareTasksForUserDeletion`) -> preserves `User -> Workspace -> Project ->
 *    Task` lock order with zero deadlock.
 *
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… DATABASE_SCHEMA_SHARED=shared DATABASE_SCHEMA_MAINNET=mainnet DATABASE_SCHEMA_PREPROD=preprod pnpm --filter @sokosumi/core exec vitest run "src/routes/v1/tasks/[id]/events/post-expected-status-races.postgres.test.ts"
 */
import "@hono/zod-openapi";

import { CORE_API_ERROR_KINDS, convertCreditsToCents } from "@sokosumi/utils";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("NETWORK", "Mainnet");
});

interface Gate {
  reached: (pid: number) => void;
  release: Promise<void>;
}

const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  /** Task ids whose event write holds inside its transaction before commit. */
  holds: new Map<string, Gate>(),
  /** Optional hook triggered when a taskEvent.create finishes inside tx. */
  onEventCreated: null as (() => void) | null,
}));

vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    outside.background.push(promise);
  },
}));

async function backend(tx: {
  $queryRawUnsafe: <T>(query: string) => Promise<T>;
}) {
  const [row] = await tx.$queryRawUnsafe<{ pid: number }[]>(
    "SELECT pg_backend_pid() AS pid",
  );
  if (!row) throw new Error("no backend pid");
  return row.pid;
}

vi.mock(
  "@/routes/v1/tasks/[id]/events/map-created-event",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/routes/v1/tasks/[id]/events/map-created-event")
      >();
    return {
      mapCreatedTaskEventForResponse: (async (...args) => {
        const [tx, eventId] = args;
        if (outside.holds.size > 0) {
          const { taskId } = await tx.taskEvent.findUniqueOrThrow({
            where: { id: eventId },
            select: { taskId: true },
          });
          const held = outside.holds.get(taskId);
          if (held) {
            outside.holds.delete(taskId);
            held.reached(await backend(tx));
            await held.release;
          }
        }
        return actual.mapCreatedTaskEventForResponse(...args);
      }) satisfies typeof actual.mapCreatedTaskEventForResponse,
    };
  },
);

vi.mock(
  "@/routes/v1/tasks/[id]/events/validate-status-change",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/routes/v1/tasks/[id]/events/validate-status-change")
      >();
    return {
      ...actual,
      lockExpectedTaskRow: (async (...args) => {
        outside.onEventCreated?.();
        return actual.lockExpectedTaskRow(...args);
      }) satisfies typeof actual.lockExpectedTaskRow,
    };
  },
);

vi.mock("@/helpers/billing-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/billing-notification-email", () => ({
  sendBillingNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/notification-publish-queue", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-publish-queue")
  >()),
  scheduleNotificationPublish: vi.fn(),
}));
vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  dispatchNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishTaskEventData: vi.fn(),
}));
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/calendar-invalidation")>()),
  deliverCalendarInvalidationsNow: vi.fn(),
}));
vi.mock("@/helpers/task-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-notifications")>()),
  notifyTaskParticipantsAdded: vi.fn(),
  notifyTaskStatusEvent: vi.fn(),
}));

import { TaskStatus } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { createPersonalWorkspace } from "@/helpers/personal-workspace";
import { prepareTasksForUserDeletion } from "@/helpers/user-deletion-tasks";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { markOutOfCreditsTasksAsToppedUp } from "@/services/task-topup.service";
import { takeCoreLogFailures } from "@/test/core-log";
import {
  createCoreApp,
  createCoworkerKey,
  createPasswordUser,
  ORIGIN,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const mainnet = () => createNetworkScope("mainnet").networkDb;

const made = {
  userIds: [] as string[],
  taskIds: [] as string[],
  vendorIds: [] as string[],
};

let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };

function gate() {
  let reached!: (pid: number) => void;
  let release!: () => void;
  const atGate = new Promise<number>((resolve) => {
    reached = resolve;
  });
  const entry: Gate = {
    reached,
    release: new Promise<void>((resolve) => {
      release = resolve;
    }),
  };
  return { entry, atGate, release };
}

async function someoneWaits(holder: number, done: () => boolean) {
  const watch = new Client({ connectionString: process.env.DATABASE_URL });
  await watch.connect();
  try {
    for (let tries = 0; tries < 80 && !done(); tries += 1) {
      const { rows } = await watch.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`,
        [holder],
      );
      if ((rows[0] as { n: number }).n > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
  } finally {
    await watch.end();
  }
}

async function createFixtureTask(status: TaskStatus, credits = 1) {
  const user = await createPasswordUser("ExpectedStatus race user");
  made.userIds.push(user.id);
  const workspace = await createPersonalWorkspace(user.id);
  await mainnet().creditBucket.deleteMany({ where: { userId: user.id } });
  await mainnet().transaction.deleteMany({ where: { userId: user.id } });
  if (credits > 0) {
    const cents = convertCreditsToCents(credits);
    await mainnet().transaction.create({
      data: {
        amount: cents,
        userId: user.id,
        sourceCreditBucket: {
          create: {
            amount: cents,
            userId: user.id,
            expiresAt: new Date(Date.now() + 86_400_000),
          },
        },
      },
    });
  }
  const task = await prisma.task.create({
    data: {
      ownerId: user.id,
      creatorUserId: user.id,
      workspaceId: workspace.id,
      assigneeId: coworker.id,
      name: "ExpectedStatus race fixture",
      status,
    },
  });
  made.taskIds.push(task.id);
  return {
    userId: user.id,
    workspaceId: workspace.id,
    taskId: task.id,
    expectedContext: {
      ownerId: user.id,
      organizationId: null,
      workspaceId: workspace.id,
    },
  };
}

async function postEvent(path: string, body: Record<string, unknown>) {
  const response = await app.request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      authorization: `Bearer ${coworker.token}`,
    },
    body: JSON.stringify(body),
  });
  const json = (await response.json()) as { kind?: string };
  return { status: response.status, kind: json.kind ?? null };
}

async function settleBackground() {
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
}

function holdDeletion(userId: string, held: Gate) {
  const db = new Proxy(prisma, {
    get(target, property, receiver) {
      if (property !== "$transaction")
        return Reflect.get(target, property, receiver);
      return (
        work: (tx: unknown) => Promise<unknown>,
        options?: Record<string, unknown>,
      ) =>
        target.$transaction(
          async (tx) => {
            const result = await work(tx);
            held.reached(await backend(tx));
            await held.release;
            return result;
          },
          { ...options, timeout: 30_000 },
        );
    },
  });
  return prepareTasksForUserDeletion(userId, db as never);
}

describe.skipIf(!enabled)("Task expectedStatus PostgreSQL races", () => {
  beforeAll(async () => {
    app = createCoreApp();
    const key = await createCoworkerKey();
    made.vendorIds.push(key.vendorId);
    const row = await prisma.coworker.findFirstOrThrow({
      where: { vendorId: key.vendorId },
    });
    await prisma.coworker.update({
      where: { id: row.id },
      data: { capabilities: ["tasks"], isWhitelisted: true },
    });
    coworker = { id: row.id, token: key.token };
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    const db = mainnet();
    await prisma.task.deleteMany({ where: { id: { in: made.taskIds } } });
    await db.creditConsumption.deleteMany({
      where: { transaction: { userId: { in: made.userIds } } },
    });
    await db.creditBucket.deleteMany({
      where: { userId: { in: made.userIds } },
    });
    await db.transaction.deleteMany({
      where: { userId: { in: made.userIds } },
    });
    await prisma.workspace.deleteMany({
      where: { userId: { in: made.userIds } },
    });
    await prisma.subscription.deleteMany({
      where: { referenceId: { in: made.userIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: made.userIds } } });
    await prisma.coworker.deleteMany({
      where: { vendorId: { in: made.vendorIds } },
    });
    await prisma.vendor.deleteMany({ where: { id: { in: made.vendorIds } } });
  }, SETUP_TIMEOUT);

  it.each(["completed-first", "failed-first"] as const)(
    "serializes concurrent COMPLETED (with credits) vs FAILED on context-v1 (%s)",
    async (order) => {
      const { userId, taskId, expectedContext } = await createFixtureTask(
        TaskStatus.RUNNING,
        1,
      );
      const held = gate();
      outside.holds.set(taskId, held.entry);

      const postCompleted = () =>
        postEvent(`/v1/tasks/${taskId}/events/context-v1`, {
          status: TaskStatus.COMPLETED,
          expectedStatus: TaskStatus.RUNNING,
          credits: 1,
          comment: "Audit complete",
          expectedContext,
        });
      const postFailed = () =>
        postEvent(`/v1/tasks/${taskId}/events/context-v1`, {
          status: TaskStatus.FAILED,
          expectedStatus: TaskStatus.RUNNING,
          comment: "Essential read lost",
          expectedContext,
        });

      const firstPromise =
        order === "completed-first" ? postCompleted() : postFailed();
      const holder = await held.atGate;
      let secondDone = false;
      const secondPromise = (
        order === "completed-first" ? postFailed() : postCompleted()
      ).finally(() => {
        secondDone = true;
      });
      const waited = await someoneWaits(holder, () => secondDone);
      held.release();

      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      await settleBackground();

      expect(waited).toBe(true);
      expect(first).toEqual({ status: 201, kind: null });
      expect(second).toEqual({
        status: 409,
        kind: CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT,
      });

      const task = await prisma.task.findUniqueOrThrow({
        where: { id: taskId },
        select: { status: true },
      });
      const events = await prisma.taskEvent.findMany({
        where: { taskId },
        select: { status: true },
      });
      const debits = await mainnet().transaction.findMany({
        where: { userId, amount: { lt: 0n } },
        select: { amount: true },
      });

      if (order === "completed-first") {
        expect(task.status).toBe(TaskStatus.COMPLETED);
        expect(events.map((e) => e.status)).toEqual([TaskStatus.COMPLETED]);
        expect(debits).toHaveLength(1);
      } else {
        expect(task.status).toBe(TaskStatus.FAILED);
        expect(events.map((e) => e.status)).toEqual([TaskStatus.FAILED]);
        expect(debits).toHaveLength(0);
      }
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );

  it(
    "retries comment-only expectedStatus NOWAIT on 55P03 instead of deadlocking with a credit top-up",
    async () => {
      const { userId, taskId } = await createFixtureTask(
        TaskStatus.OUT_OF_CREDITS,
        0,
      );
      const topUpLocked = gate();
      let commentHitLock!: () => void;
      const commentReachedNowait = new Promise<void>((resolve) => {
        commentHitLock = resolve;
      });
      let releasedTopUp = false;
      outside.onEventCreated = () => {
        if (!releasedTopUp) {
          releasedTopUp = true;
          commentHitLock();
        }
      };

      try {
        // Hold the Task row in the credit top-up transaction (simulating task.update
        // locking Task before its nested event insert reaches the history trigger),
        // then wait until the comment-only request has inserted its event (locking
        // the history row) and hits NOWAIT.
        const topUpPromise = prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM ${sharedTable("task")}
              WHERE id = ${taskId}
              FOR NO KEY UPDATE
            `;
            topUpLocked.entry.reached(await backend(tx));
            await commentReachedNowait;
            // Give the comment's NOWAIT a moment to fire and roll back its history lock.
            await new Promise((resolve) => setTimeout(resolve, 100));
            await markOutOfCreditsTasksAsToppedUp({
              tx,
              userId,
              organizationId: null,
            });
          },
          { timeout: 30_000 },
        );

        await topUpLocked.atGate;
        const commentPromise = postEvent(`/v1/tasks/${taskId}/events`, {
          comment: "Waiting for credits",
          expectedStatus: TaskStatus.OUT_OF_CREDITS,
        });

        const [, commentResult] = await Promise.all([
          topUpPromise,
          commentPromise,
        ]);
        await settleBackground();

        expect(commentResult).toEqual({
          status: 409,
          kind: CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT,
        });
        const task = await prisma.task.findUniqueOrThrow({
          where: { id: taskId },
          select: { status: true },
        });
        const events = await prisma.taskEvent.findMany({
          where: { taskId },
          select: { status: true, comment: true },
        });
        expect(task.status).toBe(TaskStatus.CREDITS_TOPPED_UP);
        expect(events).toEqual([
          { status: TaskStatus.CREDITS_TOPPED_UP, comment: null },
        ]);
        takeCoreLogFailures();
      } finally {
        outside.onEventCreated = null;
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "preserves User -> Task lock order for credit-only expectedStatus against concurrent account deletion",
    async () => {
      const { userId, taskId } = await createFixtureTask(TaskStatus.RUNNING, 1);
      const held = gate();
      const deletePromise = holdDeletion(userId, held.entry);
      const holder = await held.atGate;

      let eventDone = false;
      const eventPromise = postEvent(`/v1/tasks/${taskId}/events`, {
        credits: 1,
        expectedStatus: TaskStatus.RUNNING,
      }).finally(() => {
        eventDone = true;
      });
      const waited = await someoneWaits(holder, () => eventDone);
      held.release();

      const [, eventResult] = await Promise.all([deletePromise, eventPromise]);
      await settleBackground();

      expect(waited).toBe(true);
      expect([404, 409]).toContain(eventResult.status);
      expect(await prisma.task.count({ where: { id: taskId } })).toBe(0);
      expect(
        await mainnet().transaction.count({
          where: { userId, amount: { lt: 0n } },
        }),
      ).toBe(0);
      takeCoreLogFailures();
    },
    CASE_TIMEOUT,
  );
});
