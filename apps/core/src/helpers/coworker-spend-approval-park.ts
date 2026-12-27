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
import { CHARGEABLE_TASK_STATUSES } from "@/helpers/coworker-credit-safety";
import { isPostgresLockNotAvailable } from "@/helpers/prisma";
import { dispatchTaskNotification } from "@/helpers/task-notifications";
import prisma from "@/lib/db/prisma";
import { recordCoreError, runAsBackgroundWork } from "@/lib/evlog";

export const SPEND_APPROVAL_PENDING_TTL_MS = 72 * 60 * 60 * 1_000;

/** How long a deferred park waits for the transaction that holds the Task. */
const DEFERRED_PARK_TRANSACTION = { maxWait: 5_000, timeout: 30_000 };

type ParkParams = Parameters<typeof parkTaskSpendApprovalCommitted>[0];

/** Sets the Task to APPROVAL_REQUIRED and writes the event that says why. */
async function parkTask(tx: Prisma.TransactionClient, params: ParkParams) {
  const task = await tx.task.update({
    where: { id: params.taskId },
    data: { status: TaskStatus.APPROVAL_REQUIRED },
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
}: Awaited<ReturnType<typeof parkTask>>): Promise<void> {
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
 * Parks a Task another transaction held, once that one ends and only while the
 * request is still open. Locks the Task, then the request, as a decision does,
 * so one made during the wait wins and the Task is not stranded.
 */
async function parkTaskWhenReleased(
  approvalId: string,
  params: ParkParams,
): Promise<void> {
  try {
    const parked = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM ${sharedTable("task")}
        WHERE "id" = ${params.taskId}
        FOR NO KEY UPDATE
      `;
      const task = await tx.task.findFirst({
        where: { id: params.taskId, archivedAt: null },
        select: { status: true },
      });
      if (!task || !CHARGEABLE_TASK_STATUSES.has(task.status)) return null;

      await tx.$queryRaw`
        SELECT "id" FROM ${sharedTable("task_spend_approval")}
        WHERE "id" = ${approvalId}::uuid
        FOR SHARE
      `;
      const open = await tx.taskSpendApproval.findFirst({
        where: { id: approvalId, status: TaskSpendApprovalStatus.PENDING },
        select: { id: true },
      });
      return open ? await parkTask(tx, params) : null;
    }, DEFERRED_PARK_TRANSACTION);
    if (parked) await notifyParked(parked);
  } catch (error) {
    reportParkFailure(params.taskId, approvalId, error);
  }
}

export async function parkTaskSpendApprovalCommitted(params: {
  taskId: string;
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
        return { approval, parked };
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_park_task_status`;
        if (!isPostgresLockNotAvailable(error)) {
          reportParkFailure(params.taskId, approval.id, error);
        }
        return { approval, parked: null };
      }
    });

    approvalId = created.approval.id;

    if (created.parked) {
      await notifyParked(created.parked);
    } else {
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
