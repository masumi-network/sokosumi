import { setTimeout as delay } from "node:timers/promises";
import {
  Channel,
  type Prisma,
  type TaskSpendApprovalRail,
  type TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
} from "@sokosumi/database";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { convertCentsToCredits } from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import { lockTaskSpendPolicy } from "@/helpers/coworker-grant-workspace";
import { isPostgresLockNotAvailable } from "@/helpers/prisma";
import { dispatchTaskNotification } from "@/helpers/task-notifications";
import prisma from "@/lib/db/prisma";
import { recordCoreError, runAsBackgroundWork } from "@/lib/evlog";

export const SPEND_APPROVAL_PENDING_TTL_MS = 72 * 60 * 60 * 1_000;

/** How long a deferred park keeps trying while others hold the Task. */
const DEFERRED_PARK_DEADLINE_MS = 30_000;
const DEFERRED_PARK_RETRY_MS = 250;

type ParkParams = Parameters<typeof parkTaskSpendApprovalCommitted>[0];

/**
 * Sets the Task to APPROVAL_REQUIRED and writes the event that says why. A Task
 * that was archived or left the status the charge was checked at stays as it
 * is: null.
 */
async function parkTask(tx: Prisma.TransactionClient, params: ParkParams) {
  const { count } = await tx.task.updateMany({
    where: {
      id: params.taskId,
      status: params.observedStatus,
      archivedAt: null,
    },
    data: { status: TaskStatus.APPROVAL_REQUIRED },
  });
  if (count === 0) return null;

  const task = await tx.task.findUniqueOrThrow({
    where: { id: params.taskId },
    select: {
      id: true,
      ownerId: true,
      assigneeUserId: true,
      name: true,
      projectId: true,
      workspaceId: true,
      project: { select: { name: true } },
      assignee: { select: { name: true } },
      assigneeSokoBot: { select: { name: true } },
    },
  });

  const quotedCredits = convertCentsToCredits(params.quotedCents);
  const comment = params.agentName
    ? `Requested approval to spend ${quotedCredits} credits for ${params.agentName}`
    : `Requested approval to spend ${quotedCredits} credits`;

  const event = await tx.taskEvent.create({
    data: {
      taskId: params.taskId,
      status: TaskStatus.APPROVAL_REQUIRED,
      coworkerId: params.coworkerId,
      comment,
      channel: Channel.SOKOSUMI,
    },
    select: { id: true },
  });
  return { task, event };
}

/** Best-effort enriched "Needs you" notification for APPROVAL_REQUIRED. */
async function notifyParked({
  task,
  event,
}: NonNullable<Awaited<ReturnType<typeof parkTask>>>): Promise<void> {
  await dispatchTaskNotification(
    task,
    event.id,
    TaskStatus.APPROVAL_REQUIRED,
    null,
  );
}

function reportParkFailure(
  taskId: string,
  approvalId: string,
  cause: unknown,
): void {
  recordCoreError(
    { operation: "task_spend_approval_park", taskId, approvalId },
    {
      message: "A Task was not parked for its spend request",
      why: "The status change failed after the spend request was made",
      fix: "The charge stays refused until a person decides the request. If it repeats, check what holds the Task's row.",
      cause,
    },
  );
}

/**
 * Parks a Task another transaction held, only while the request is still open.
 * Takes the Task's spend policy lock first, as approving and denying do, so a
 * decision sees the Task either before the park or after it. No wait is longer
 * than the lock timeout, so a held Task never keeps a decision waiting behind
 * this lock; the attempt is repeated instead.
 */
async function parkTaskWhenReleased(
  approvalId: string,
  params: ParkParams,
): Promise<void> {
  const deadline = Date.now() + DEFERRED_PARK_DEADLINE_MS;
  const attempt = () =>
    prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
        await lockTaskSpendPolicy(params.taskId, tx);
        // Revoking a grant and expiring a request do not take that lock.
        const open = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM ${sharedTable("task_spend_approval")}
          WHERE "id" = ${approvalId}::uuid AND "status" = 'PENDING'
          FOR SHARE
        `;
        return open.length === 1 ? await parkTask(tx, params) : null;
      },
      { maxWait: 5_000 },
    );
  try {
    for (;;) {
      try {
        const parked = await attempt();
        if (parked) await notifyParked(parked);
        return;
      } catch (error) {
        if (!isPostgresLockNotAvailable(error) || Date.now() >= deadline) {
          throw error;
        }
        await delay(DEFERRED_PARK_RETRY_MS);
      }
    }
  } catch (error) {
    reportParkFailure(params.taskId, approvalId, error);
  }
}

export async function parkTaskSpendApprovalCommitted(params: {
  taskId: string;
  /** The Task's status when the charge was checked; only that one is parked. */
  observedStatus: TaskStatus;
  coworkerId: string;
  workspaceId: string;
  network: string;
  rail: TaskSpendApprovalRail;
  agentId: string | null;
  agentName: string | null;
  quotedCents: bigint;
  reason: TaskSpendApprovalReason;
  overageCents: bigint | null;
  idempotencyKey: string | null;
  now: Date;
}): Promise<{ approvalId: string; alreadyPending: boolean }> {
  const expiresAt = new Date(
    params.now.getTime() + SPEND_APPROVAL_PENDING_TTL_MS,
  );

  // Expire any stale PENDING approval for this task before checking uniqueness.
  await prisma.taskSpendApproval.updateMany({
    where: {
      taskId: params.taskId,
      status: TaskSpendApprovalStatus.PENDING,
      expiresAt: { lte: params.now },
    },
    data: { status: TaskSpendApprovalStatus.EXPIRED },
  });

  const existingPending = await prisma.taskSpendApproval.findFirst({
    where: {
      taskId: params.taskId,
      status: TaskSpendApprovalStatus.PENDING,
    },
    select: {
      id: true,
      idempotencyKey: true,
      quotedCents: true,
      reason: true,
    },
  });

  if (existingPending) {
    const sameKey =
      params.idempotencyKey !== null &&
      existingPending.idempotencyKey === params.idempotencyKey;
    return {
      approvalId: existingPending.id,
      alreadyPending: !sameKey,
    };
  }

  let approvalId: string;
  try {
    const created = await prisma.$transaction(async (tx) => {
      const approval = await tx.taskSpendApproval.create({
        data: {
          taskId: params.taskId,
          coworkerId: params.coworkerId,
          workspaceId: params.workspaceId,
          network: params.network,
          rail: params.rail,
          agentId: params.agentId,
          agentName: params.agentName,
          quotedCents: params.quotedCents,
          reason: params.reason,
          overageCents: params.overageCents,
          idempotencyKey: params.idempotencyKey,
          status: TaskSpendApprovalStatus.PENDING,
          expiresAt,
        },
        select: { id: true },
      });

      // The Task's row, or the history row its triggers write, can be held by
      // another transaction, the caller's own included. Give up soon, so the
      // request is saved and the charge refused without waiting for it.
      await tx.$executeRaw`SAVEPOINT sp_park_task_status`;
      await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
      try {
        const parked = await parkTask(tx, params);
        await tx.$executeRaw`RELEASE SAVEPOINT sp_park_task_status`;
        return { approval, parked, held: false };
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_park_task_status`;
        if (!isPostgresLockNotAvailable(error)) {
          reportParkFailure(params.taskId, approval.id, error);
        }
        return { approval, parked: null, held: true };
      }
    });

    approvalId = created.approval.id;

    if (created.parked) {
      await notifyParked(created.parked);
    } else if (created.held) {
      // Only after the request is committed, so a rolled-back one never parks
      // the Task.
      waitUntil(
        runAsBackgroundWork(() => parkTaskWhenReleased(approvalId, params)),
      );
    }
  } catch (error) {
    if (!isPrismaUniqueViolation(error)) {
      throw error;
    }
    const raced = await prisma.taskSpendApproval.findFirst({
      where: {
        taskId: params.taskId,
        status: TaskSpendApprovalStatus.PENDING,
      },
      select: { id: true, idempotencyKey: true },
    });
    if (!raced) {
      throw error;
    }
    return {
      approvalId: raced.id,
      alreadyPending:
        params.idempotencyKey === null ||
        raced.idempotencyKey !== params.idempotencyKey,
    };
  }

  return { approvalId, alreadyPending: false };
}
