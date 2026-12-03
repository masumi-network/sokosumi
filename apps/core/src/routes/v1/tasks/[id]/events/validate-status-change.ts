import { TaskStatus } from "@sokosumi/database";
import {
  CORE_API_ERROR_KINDS,
  userTaskStatusTransitionRequiresComment,
} from "@sokosumi/utils";
import { unprocessableEntity } from "@/helpers/error";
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
