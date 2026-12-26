import {
  Channel,
  type TaskSpendApprovalRail,
  type TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
} from "@sokosumi/database";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { convertCentsToCredits } from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import { CHARGEABLE_TASK_STATUSES } from "@/helpers/coworker-credit-safety";
import { dispatchTaskNotification } from "@/helpers/task-notifications";
import prisma from "@/lib/db/prisma";

export const SPEND_APPROVAL_PENDING_TTL_MS = 72 * 60 * 60 * 1_000;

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

      let needsDeferredPark = false;
      const task = await (async () => {
        await tx.$executeRaw`SAVEPOINT sp_park_task_status`;
        await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
        try {
          const updated = await tx.task.update({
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
          await tx.$executeRaw`RELEASE SAVEPOINT sp_park_task_status`;
          return updated;
        } catch {
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_park_task_status`;
          needsDeferredPark = true;
          return await tx.task.findUniqueOrThrow({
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
        }
      })();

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

      return { approval, task, event, needsDeferredPark };
    });

    approvalId = created.approval.id;

    // Schedule deferred status flip ONLY after the approval transaction commits
    // and only while this specific approval row is still PENDING, so a rolled-back
    // transaction or already-decided approval can never strand the task.
    if (created.needsDeferredPark) {
      waitUntil(
        prisma.task
          .updateMany({
            where: {
              id: params.taskId,
              archivedAt: null,
              status: { in: [...CHARGEABLE_TASK_STATUSES] },
              taskSpendApprovals: {
                some: {
                  id: approvalId,
                  status: TaskSpendApprovalStatus.PENDING,
                },
              },
            },
            data: { status: TaskStatus.APPROVAL_REQUIRED },
          })
          .catch(() => undefined),
      );
    }

    // Best-effort enriched "Needs you" notification for APPROVAL_REQUIRED.
    await dispatchTaskNotification(
      created.task,
      created.event.id,
      TaskStatus.APPROVAL_REQUIRED,
      null,
    );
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
