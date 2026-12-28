"use server";

import {
  type Task,
  type TaskEvent,
  type TaskPriority,
  TaskStatus,
  type UserWritableTaskLinkRelation,
} from "@sokosumi/core-client";
import {
  CORE_API_ERROR_KINDS,
  taskContextSelectionAttachesAnything,
  userTaskStatusTransitionRequiresComment,
} from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { hasSessionCookie } from "@/lib/auth/session-cookie";
import { toCoreApiActionError } from "@/lib/clients/core.client";
import { taskService } from "@/lib/services/task.service";
import { normalizeTaskNameForCoreApi } from "@/lib/utils/task-transformer";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";
import {
  normalizeOptionalProjectId,
  resolveAssigneeWrite,
  rethrowTaskActionError,
  revalidateTaskMutationRoutes,
  type TaskMutationActionResult,
  taskMutationFailure,
  taskMutationSuccess,
  toCoreTaskContext,
  toTaskMutationErrorKind,
} from "./task-mutation";
import {
  createTaskFromDescription,
  type TaskContextSelectionInput,
  type TaskTagSnapshot,
  type TaskTagWrite,
  taskTagSnapshot,
} from "./task-write-input";

interface CreateTaskParameters extends AuthenticatedRequest, TaskTagWrite {
  tagSuggestionReceipt?: string;
  /** A copy takes this Task's tags in Core instead of being classified. */
  copyOfTaskId?: string;
  name?: string;
  description: string;
  assigneeId: string | null;
  assigneeSokoBotId?: string | null;
  assigneeUserId?: string | null;
  projectId?: string | null;
  context?: TaskContextSelectionInput;
  status: Extract<TaskStatus, "DRAFT" | "READY" | "QUEUED">;
  /** ISO time to start the Task at; Core then creates it Queued. */
  runAt?: string;
  visibility?: "PUBLIC" | "PRIVATE";
  priority?: TaskPriority;
  /** `YYYY-MM-DD`. */
  dueOn?: string;
  maxCredits?: number | null;
  autoApproveSpendWithinCap?: boolean;
}

interface UpdateTaskParameters extends AuthenticatedRequest, TaskTagWrite {
  /** The status the edit form opened with. */
  openedStatus?: TaskStatus;
  expectedWorkspaceTagIds?: string[];
  taskId: string;
  name: string;
  description: string;
  assigneeId: string | null;
  assigneeSokoBotId?: string | null;
  assigneeUserId?: string | null;
  projectId?: string | null;
  context?: TaskContextSelectionInput;
  /** Omitted when the form left status alone, so a status set elsewhere stays. */
  desiredStatus?: TaskStatus;
  /** New ISO Run at, or null to clear it before changing assignee. */
  runAt?: string | null;
}

export type CreateTaskResult = TaskMutationActionResult<{
  taskId: string;
  name: string;
  identifier: string | null;
}>;
type UpdateTaskResult = TaskMutationActionResult<{ taskId: string }>;
type SetTaskStatusResult = TaskMutationActionResult<{ taskId: string }>;
type CreateTaskAndLinkResult = TaskMutationActionResult<{
  taskId: string;
  createdTaskId: string;
  linkId: string;
  name: string;
  identifier: string | null;
}>;

interface SetTaskStatusFromDragParameters extends AuthenticatedRequest {
  /** The status the viewer was looking at. */
  expectedStatus: TaskStatus;
  taskId: string;
  desiredStatus: TaskStatus;
  /** Required by Core when reopening CANCELED/COMPLETED → READY (SOK-631). */
  comment?: string;
}

interface SetTaskPriorityParameters extends AuthenticatedRequest {
  taskId: string;
  priority: TaskPriority;
}

interface SetTaskDueOnParameters extends AuthenticatedRequest {
  taskId: string;
  /** `YYYY-MM-DD`, or null to clear. */
  dueOn: string | null;
}

interface MoveTaskToWorkspaceParameters extends AuthenticatedRequest {
  taskId: string;
  organizationId: string | null;
}

interface CreateTaskCommentParameters extends AuthenticatedRequest {
  taskId: string;
  comment: string;
  /** Workspace members @-mentioned in the comment; Core adds them as Task participants. */
  mentionedUserIds?: string[];
}

interface RemoveTaskParticipantParameters extends AuthenticatedRequest {
  taskId: string;
}

interface SubscribeTaskParticipantParameters extends AuthenticatedRequest {
  taskId: string;
}

interface CreateTaskLinkParameters extends AuthenticatedRequest {
  taskId: string;
  relatedTaskId: string;
  relation: UserWritableTaskLinkRelation;
  note?: string | null;
}

interface DeleteTaskLinkParameters extends AuthenticatedRequest {
  taskId: string;
  linkId: string;
}

interface CreateAndLinkTaskParameters
  extends AuthenticatedRequest,
    TaskTagWrite {
  name?: string;
  tagSuggestionReceipt?: string;
  taskId: string;
  description: string;
  assigneeId: string | null;
  assigneeSokoBotId?: string | null;
  assigneeUserId?: string | null;
  projectId?: string | null;
  context?: TaskContextSelectionInput;
  status: Extract<TaskStatus, "DRAFT" | "READY" | "QUEUED">;
  runAt?: string;
  visibility?: "PUBLIC" | "PRIVATE";
  priority?: TaskPriority;
  dueOn?: string;
  relation: UserWritableTaskLinkRelation;
  note?: string | null;
}

async function archiveCreatedTaskAfterFailure(taskId: string): Promise<void> {
  try {
    await taskService.deleteTask(taskId);
  } catch (cleanupError) {
    console.error(
      "Failed to archive created task after link failure",
      cleanupError,
    );
  }
}

function normalizeLinkNote(note?: string | null): string | null | undefined {
  if (typeof note === "undefined") {
    return undefined;
  }

  const trimmedNote = note?.trim();
  return trimmedNote ? trimmedNote : null;
}

export const createTask = withSession<CreateTaskParameters, CreateTaskResult>(
  async ({
    name,
    tagSuggestionReceipt,
    workspaceTagIds,
    dismissedTopicIds,
    dismissedWorkspaceTagIds,
    copyOfTaskId,
    description,
    assigneeId,
    assigneeSokoBotId,
    assigneeUserId,
    projectId,
    session,
    context,
    status,
    runAt,
    visibility,
    priority,
    dueOn,
    maxCredits,
    autoApproveSpendWithinCap,
  }) => {
    try {
      const task = await createTaskFromDescription({
        ...(name ? { name } : {}),
        description,
        tagSuggestionReceipt,
        workspaceTagIds,
        dismissedTopicIds,
        dismissedWorkspaceTagIds,
        copyOfTaskId,
        assigneeId,
        assigneeSokoBotId,
        assigneeUserId,
        projectId,
        userId: session.user.id,
        context,
        status,
        runAt,
        visibility,
        priority,
        dueOn,
        maxCredits,
        autoApproveSpendWithinCap,
      });

      revalidatePath("/tasks");
      revalidatePath("/projects");
      return taskMutationSuccess({
        taskId: task.id,
        name: task.name,
        identifier: task.identifier,
      });
    } catch (error) {
      const mutationErrorKind = toTaskMutationErrorKind(error);
      if (mutationErrorKind) {
        return taskMutationFailure(mutationErrorKind);
      }
      rethrowTaskActionError(
        error,
        "Failed to create task",
        "Failed to create task",
      );
    }
  },
);

export const updateTask = withSession<UpdateTaskParameters, UpdateTaskResult>(
  async ({
    taskId,
    name,
    description,
    assigneeId,
    assigneeSokoBotId,
    assigneeUserId,
    projectId,
    context,
    desiredStatus,
    openedStatus,
    expectedWorkspaceTagIds,
    workspaceTagIds,
    dismissedTopicIds,
    dismissedWorkspaceTagIds,
    runAt,
    session,
  }) => {
    const trimmedDescription = description.trim();
    const trimmedName = normalizeTaskNameForCoreApi(name);
    // Edit may strip Context links into an empty body; Core re-prepends from
    // `context`. Reject only when both the body and every Context chip are off.
    if (
      !trimmedDescription &&
      !(context && taskContextSelectionAttachesAnything(context))
    ) {
      throw new Error("Description required");
    }
    if (!trimmedName) {
      throw new Error("Name required");
    }

    try {
      const normalizedProjectId = normalizeOptionalProjectId(projectId);

      // A new Run at queues the Task inside the patch, so the status the
      // patch returns is the one a following event must move away from.
      const patchedTask = await taskService.patchTask(taskId, {
        name: trimmedName,
        description: trimmedDescription,
        ...(workspaceTagIds !== undefined
          ? { workspaceTagIds, expectedWorkspaceTagIds }
          : {}),
        ...(dismissedTopicIds !== undefined ? { dismissedTopicIds } : {}),
        ...(dismissedWorkspaceTagIds !== undefined
          ? { dismissedWorkspaceTagIds }
          : {}),
        ...resolveAssigneeWrite(assigneeId, assigneeSokoBotId, assigneeUserId),
        ...(typeof normalizedProjectId !== "undefined"
          ? { projectId: normalizedProjectId }
          : {}),
        ...(context
          ? { context: toCoreTaskContext(context, session.user.id) }
          : {}),
        ...(runAt !== undefined
          ? { runAt: runAt === null ? null : new Date(runAt) }
          : {}),
      });

      // Core parked it to wait for a person's instructions: its call stands
      // over a run the form asked for. Any other status starts no run and still applies.
      const parked =
        patchedTask.status === TaskStatus.INPUT_REQUIRED &&
        (desiredStatus === TaskStatus.READY ||
          desiredStatus === TaskStatus.QUEUED);
      if (
        desiredStatus !== undefined &&
        desiredStatus !== patchedTask.status &&
        !parked
      ) {
        await taskService.createTaskEvent(taskId, {
          status: desiredStatus,
          // Ready starts work, so Core refuses it when the status moved on. A
          // Run at write moved it in this very save.
          ...(desiredStatus === TaskStatus.READY
            ? {
                expectedStatus:
                  runAt === undefined ? openedStatus : patchedTask.status,
              }
            : {}),
        });
      }

      revalidateTaskMutationRoutes();
      if (typeof normalizedProjectId !== "undefined") {
        revalidatePath("/projects");
      }
      return taskMutationSuccess({ taskId });
    } catch (error) {
      const mutationErrorKind = toTaskMutationErrorKind(error);
      if (mutationErrorKind) {
        // The patch before the refused status change is saved.
        if (mutationErrorKind === CORE_API_ERROR_KINDS.TASK_STATUS_CONFLICT) {
          revalidateTaskMutationRoutes();
        }
        return taskMutationFailure(mutationErrorKind);
      }
      rethrowTaskActionError(
        error,
        "Failed to update task",
        "Failed to update task",
      );
    }
  },
);

export const setTaskStatusFromDrag = withSession<
  SetTaskStatusFromDragParameters,
  SetTaskStatusResult
>(async ({ taskId, desiredStatus, expectedStatus, comment }) => {
  try {
    const task = await taskService.getTaskById(taskId);
    if (!task) {
      throw new Error("Task not found");
    }

    const currentStatus = task.status as TaskStatus;

    if (desiredStatus !== currentStatus) {
      const trimmedComment = comment?.trim();
      if (
        userTaskStatusTransitionRequiresComment(
          // A stale viewer gets Core's status conflict, not this rule's error.
          expectedStatus,
          desiredStatus,
          task.assigneeId != null || task.assigneeSokoBotId != null,
        ) &&
        !trimmedComment
      ) {
        throw new Error(
          "Tell the assignee what to do: a comment is required when sending a Task back to ready",
        );
      }

      await taskService.createTaskEvent(taskId, {
        status: desiredStatus,
        ...(desiredStatus === TaskStatus.READY ? { expectedStatus } : {}),
        ...(trimmedComment ? { comment: trimmedComment } : {}),
      });
    }

    revalidateTaskMutationRoutes();
    return taskMutationSuccess({ taskId });
  } catch (error) {
    const mutationErrorKind = toTaskMutationErrorKind(error);
    if (mutationErrorKind) {
      return taskMutationFailure(mutationErrorKind);
    }
    rethrowTaskActionError(
      error,
      "Failed to update task status",
      "Failed to update task status",
    );
  }
});

export const setTaskPriority = withSession<
  SetTaskPriorityParameters,
  TaskMutationActionResult<{ taskId: string }>
>(async ({ taskId, priority }) => {
  try {
    await taskService.patchTask(taskId, { priority });

    revalidateTaskMutationRoutes();
    return taskMutationSuccess({ taskId });
  } catch (error) {
    const mutationErrorKind = toTaskMutationErrorKind(error);
    if (mutationErrorKind) {
      return taskMutationFailure(mutationErrorKind);
    }
    rethrowTaskActionError(
      error,
      "Failed to update task priority",
      "Failed to update task priority",
    );
  }
});

export const setTaskDueOn = withSession<
  SetTaskDueOnParameters,
  TaskMutationActionResult<{ taskId: string }>
>(async ({ taskId, dueOn }) => {
  try {
    await taskService.patchTask(taskId, { dueOn });

    revalidateTaskMutationRoutes();
    return taskMutationSuccess({ taskId });
  } catch (error) {
    const mutationErrorKind = toTaskMutationErrorKind(error);
    if (mutationErrorKind) {
      return taskMutationFailure(mutationErrorKind);
    }
    rethrowTaskActionError(
      error,
      "Failed to update task due date",
      "Failed to update task due date",
    );
  }
});

export const setTaskWorkspaceTags = withSession<
  AuthenticatedRequest &
    TaskTagWrite & { taskId: string; expectedWorkspaceTagIds?: string[] },
  ActionResultDto<TaskTagSnapshot, ActionError>
>(async (input) => {
  try {
    const task = await taskService.patchTask(input.taskId, {
      expectedWorkspaceTagIds: input.expectedWorkspaceTagIds,
      workspaceTagIds: input.workspaceTagIds,
      dismissedWorkspaceTagIds: input.dismissedWorkspaceTagIds,
      dismissedTopicIds: input.dismissedTopicIds,
    });
    revalidateTaskMutationRoutes();
    return toActionResult(ok(taskTagSnapshot(task)));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const moveTaskToWorkspace = withSession<
  MoveTaskToWorkspaceParameters,
  { taskId: string }
>(async ({ taskId, organizationId }) => {
  try {
    await taskService.moveTaskToWorkspace(taskId, organizationId);
    revalidateTaskMutationRoutes();
    return { taskId };
  } catch (error) {
    rethrowTaskActionError(
      error,
      "Failed to move task to workspace",
      "Failed to move task to workspace",
    );
  }
});

export const createTaskComment = withSession<CreateTaskCommentParameters, void>(
  async ({ taskId, comment, mentionedUserIds }) => {
    const trimmedComment = comment.trim();
    if (!trimmedComment) {
      return;
    }

    try {
      await taskService.createTaskEvent(taskId, {
        comment: trimmedComment,
        ...(mentionedUserIds?.length ? { mentionedUserIds } : {}),
      });
      revalidateTaskMutationRoutes();
    } catch (error) {
      rethrowTaskActionError(
        error,
        "Failed to create task comment",
        "Failed to create task comment",
      );
    }
  },
);

interface LoadOlderTaskActivityEventsParameters extends AuthenticatedRequest {
  taskId: string;
  untilEventId: string;
}

export const loadOlderTaskActivityEvents = withSession<
  LoadOlderTaskActivityEventsParameters,
  ActionResultDto<TaskEvent[], ActionError>
>(async ({ taskId, untilEventId }) => {
  try {
    const events = await taskService.listTaskEventsBefore(taskId, untilEventId);
    return toActionResult(ok(events));
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
});

export const removeTaskParticipant = withSession<
  RemoveTaskParticipantParameters,
  ActionResultDto<{ taskId: string }, ActionError>
>(async ({ taskId, session }) => {
  try {
    await taskService.removeTaskParticipant(taskId, session.user.id);
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
  revalidateTaskMutationRoutes();
  return toActionResult(ok({ taskId }));
});

export const subscribeTaskParticipant = withSession<
  SubscribeTaskParticipantParameters,
  ActionResultDto<{ taskId: string }, ActionError>
>(async ({ taskId }) => {
  try {
    await taskService.subscribeTaskParticipant(taskId);
  } catch (error) {
    return toActionResult(err(toCoreApiActionError(error)));
  }
  revalidateTaskMutationRoutes();
  return toActionResult(ok({ taskId }));
});

export const createTaskLink = withSession<
  CreateTaskLinkParameters,
  { taskId: string; linkId: string; relatedTaskId: string }
>(async ({ taskId, relatedTaskId, relation, note }) => {
  const normalizedTaskId = taskId.trim();
  const normalizedRelatedTaskId = relatedTaskId.trim();
  if (!normalizedTaskId || !normalizedRelatedTaskId) {
    throw new Error("Task required");
  }

  try {
    const link = await taskService.createTaskLink(normalizedTaskId, {
      toTaskId: normalizedRelatedTaskId,
      relation,
      note: normalizeLinkNote(note),
    });

    revalidateTaskMutationRoutes();
    return {
      taskId: normalizedTaskId,
      relatedTaskId: normalizedRelatedTaskId,
      linkId: link.id,
    };
  } catch (error) {
    rethrowTaskActionError(
      error,
      "Failed to create task link",
      "Failed to create task link",
    );
  }
});

export const deleteTaskLink = withSession<
  DeleteTaskLinkParameters,
  { taskId: string; linkId: string; relatedTaskId?: string }
>(async ({ taskId, linkId }) => {
  const normalizedTaskId = taskId.trim();
  const normalizedLinkId = linkId.trim();
  if (!normalizedTaskId || !normalizedLinkId) {
    throw new Error("Task link required");
  }

  try {
    const taskLinks = await taskService.listTaskLinks(normalizedTaskId);
    const link = taskLinks.find(
      (candidate) => candidate.id === normalizedLinkId,
    );

    await taskService.deleteTaskLink(normalizedTaskId, normalizedLinkId);
    revalidateTaskMutationRoutes();

    return {
      taskId: normalizedTaskId,
      linkId: normalizedLinkId,
      relatedTaskId: link?.peerTask.id,
    };
  } catch (error) {
    rethrowTaskActionError(
      error,
      "Failed to delete task link",
      "Failed to delete task link",
    );
  }
});

/**
 * Revalidates `/tasks` after a browser-direct archive DELETE settles, so Next
 * drops its cached `/tasks` pages without making another Core call.
 */
export async function revalidateTasksAfterArchive(): Promise<boolean> {
  if (!hasSessionCookie(await headers())) return false;
  revalidatePath("/tasks");
  return true;
}

export const createTaskAndLink = withSession<
  CreateAndLinkTaskParameters,
  CreateTaskAndLinkResult
>(
  async ({
    taskId,
    name,
    tagSuggestionReceipt,
    workspaceTagIds,
    dismissedTopicIds,
    dismissedWorkspaceTagIds,
    description,
    assigneeId,
    assigneeSokoBotId,
    assigneeUserId,
    projectId,
    session,
    status,
    context,
    runAt,
    visibility,
    priority,
    dueOn,
    relation,
    note,
  }) => {
    const normalizedTaskId = taskId.trim();
    if (!normalizedTaskId) {
      throw new Error("Task required");
    }

    let createdTask: Task | null = null;

    try {
      createdTask = await createTaskFromDescription({
        description,
        name,
        tagSuggestionReceipt,
        workspaceTagIds,
        dismissedTopicIds,
        dismissedWorkspaceTagIds,
        assigneeId,
        assigneeSokoBotId,
        assigneeUserId,
        projectId,
        userId: session.user.id,
        context,
        status,
        runAt,
        visibility,
        priority,
        dueOn,
      });

      const link = await taskService.createTaskLink(normalizedTaskId, {
        toTaskId: createdTask.id,
        relation,
        note: normalizeLinkNote(note),
      });

      revalidateTaskMutationRoutes();
      return taskMutationSuccess({
        taskId: normalizedTaskId,
        createdTaskId: createdTask.id,
        linkId: link.id,
        name: createdTask.name,
        identifier: createdTask.identifier,
      });
    } catch (error) {
      if (createdTask) {
        await archiveCreatedTaskAfterFailure(createdTask.id);
      }
      const mutationErrorKind = toTaskMutationErrorKind(error);
      if (mutationErrorKind) {
        return taskMutationFailure(mutationErrorKind);
      }
      rethrowTaskActionError(
        error,
        "Failed to create and link task",
        "Failed to create and link task",
      );
    }
  },
);
