import { type Prisma, TaskStatus } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  CORE_API_ERROR_KINDS,
  userTaskStatusTransitionRequiresComment,
} from "@sokosumi/utils";
import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import { isPostgresLockTimeout } from "@/helpers/prisma";
import {
  validateQueuedRequiresRunAt,
  validateStatusTransition,
  validateTaskAssigneeAssignment,
} from "@/helpers/task";
import {
  getSelectableTaskStatuses,
  type SelectableStatusesTask,
} from "@/helpers/task-selectable-statuses";
import type { AuthenticationContext } from "@/middleware/auth";

/** Refuses writes whose expectedStatus no longer matches the Task's read status. */
export function requireExpectedTaskStatus(
  taskStatus: TaskStatus,
  expectedStatus: TaskStatus | undefined,
): void {
  if (expectedStatus === undefined || taskStatus === expectedStatus) return;
  throw conflict(`Task status is ${taskStatus}, expected ${expectedStatus}`, {
    kind: CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT,
  });
}

function isLockNotAvailable(error: unknown): boolean {
  if (isPostgresLockTimeout(error)) return true;
  if (!(error instanceof Error)) return false;
  return /\b55P03\b|could not obtain lock on row/i.test(error.message);
}

/**
 * Locks the Task row FOR NO KEY UPDATE NOWAIT for non-status writes that carry `expectedStatus`.
 * Runs after billing/event writes (same point as `applyGuardedTaskStatusUpdate`) so User ->
 * Workspace -> Project -> Task ordering holds, FOR KEY SHARE does not deadlock, and NOWAIT
 * immediately aborts and retries on contention instead of deadlocking with history-trigger writers
 * (such as Stripe credit top-ups).
 */
export async function lockExpectedTaskRow(
  tx: Prisma.TransactionClient,
  taskId: string,
): Promise<void> {
  try {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM ${sharedTable("task")}
      WHERE id = ${taskId}
      FOR NO KEY UPDATE NOWAIT
    `;
    if (rows.length !== 1) throw notFound("Task not found");
  } catch (error) {
    if (isLockNotAvailable(error)) {
      // Surface NOWAIT contention as P2034 so serializableTransaction rolls back
      // (releasing any history row lock) and retries with a fresh snapshot.
      throw Object.assign(
        new Error("Task row is locked by a concurrent transaction"),
        { code: "P2034" },
      );
    }
    throw error;
  }
}

/** Refuses a status change the Task cannot take or the actor cannot choose. Returns the comment to store. */
export function requireAllowedStatusChange({
  task,
  status,
  comment,
  isAgent,
  authContext,
}: {
  task: SelectableStatusesTask & {
    assigneeUserId: string | null;
    runAt: Date | null;
  };
  status: Exclude<TaskStatus, "CREATED">;
  comment: string | undefined;
  isAgent: boolean;
  authContext: AuthenticationContext;
}): string | undefined {
  validateStatusTransition(task.status, status);
  validateTaskAssigneeAssignment({
    status,
    assigneeId: task.assigneeId,
    assigneeSokoBotId: task.assigneeSokoBotId,
    assigneeUserId: task.assigneeUserId,
  });
  validateQueuedRequiresRunAt({ status, runAt: task.runAt });

  // A person may only set what the status picker offered (ADR 0029).
  if (
    !isAgent &&
    !getSelectableTaskStatuses(task, authContext).includes(status)
  ) {
    throw unprocessableEntity("This status is not selectable for this task", {
      kind: CORE_API_ERROR_KINDS.STATUS_NOT_SELECTABLE,
    });
  }

  if (
    !isAgent &&
    // Task.status is never CREATED.
    userTaskStatusTransitionRequiresComment(
      task.status as Exclude<TaskStatus, "CREATED">,
      status,
      task.assigneeId !== null || task.assigneeSokoBotId !== null,
    )
  ) {
    const trimmedComment = comment?.trim();
    if (!trimmedComment) {
      throw unprocessableEntity(
        "Tell the assignee what to do: a comment is required when sending a Task back to ready",
      );
    }
    return trimmedComment;
  }
  return comment;
}
