import { TaskStatus, TaskVisibility } from "@sokosumi/database";
import {
  CORE_API_ERROR_KINDS,
  convertCentsToCredits,
  countSetAssignees,
  formatTaskIdentifier,
  hasAssigneeValue,
  hideSeoAuditRequest,
  isAgentOnlyTaskStatus,
} from "@sokosumi/utils";
import { getSelectableTaskStatuses } from "@/helpers/task-selectable-statuses";
import { mapTaskTags } from "@/helpers/task-tags";
import { taskEventCountsOn } from "@/lib/credits/policy";
import {
  type AuthenticationContext,
  isCoworkerAuthContext,
} from "@/middleware/auth";
import { flattenJob, type JobWithNetwork } from "@/types/job";
import {
  type TaskDetailPayload,
  type TaskListItemWithIncludes,
  type TaskWithIncludes,
} from "@/types/task";
import { unprocessableEntity } from "./error";
import {
  coworkerSummaryFromLoadedRelation,
  organizationSummaryFromLoadedRelation,
  projectSummaryFromLoadedRelation,
  sokoBotSummaryFromLoadedRelation,
  userSummaryFromLoadedRelation,
} from "./loaded-relation-summaries";
import { mapTaskFollowerRows } from "./task-follower-rows";
import { mapTaskLinksForTask } from "./task-link";
import { mapOwnerSummary, mapWorkCreator } from "./work-creator";
import { mapWorkspaceSummary } from "./workspace";
import { workspaceLabelTopicId } from "./workspace-label";

type TaskFileForMapping = TaskWithIncludes["files"][number];

export function mapTaskFile(file: TaskFileForMapping) {
  let uploader: {
    type: "user" | "coworker" | "sokoBot";
    id: string;
    user?: { id: string; name: string; image: string | null };
    coworker?: {
      id: string;
      name: string;
      image: string | null;
      slug: string;
    };
    sokoBot?: ReturnType<typeof sokoBotSummaryFromLoadedRelation>;
  } | null = null;

  if (file.uploadedByUserId != null) {
    const user = userSummaryFromLoadedRelation(
      `TaskFile ${file.id} uploader`,
      file.uploadedByUserId,
      file.uploadedByUser ?? null,
    );
    uploader = {
      type: "user",
      id: file.uploadedByUserId,
      user,
    };
  } else if (file.uploadedByCoworkerId != null) {
    const coworker = coworkerSummaryFromLoadedRelation(
      `TaskFile ${file.id} uploader`,
      file.uploadedByCoworkerId,
      file.uploadedByCoworker ?? null,
    );
    if (coworker == null) {
      throw new Error(
        `TaskFile ${file.id}: coworker uploader summary missing for API mapping`,
      );
    }
    uploader = {
      type: "coworker",
      id: file.uploadedByCoworkerId,
      coworker,
    };
  } else if (file.uploadedBySokoBotId != null) {
    const sokoBot = sokoBotSummaryFromLoadedRelation(
      `TaskFile ${file.id} uploader`,
      file.uploadedBySokoBotId,
      file.uploadedBySokoBot ?? null,
    );
    if (sokoBot == null) {
      throw new Error(
        `TaskFile ${file.id}: sokoBot uploader summary missing for API mapping`,
      );
    }
    uploader = {
      type: "sokoBot",
      id: file.uploadedBySokoBotId,
      sokoBot,
    };
  }

  return {
    id: file.id,
    taskId: file.taskId,
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
    name: file.name,
    fileUrl: file.fileUrl,
    sourceUrl: file.sourceUrl,
    status: file.status,
    origin: file.origin,
    mimeType: file.mimeType ?? null,
    size: file.size != null ? Number(file.size) : null,
    uploader,
  };
}

type TaskEventWithOptionalCharge = Omit<
  TaskWithIncludes["events"][number],
  "charge"
> & {
  charge?: { transactionId: string } | null;
  transaction?: {
    amount: bigint;
  } | null;
};

type TaskEventForMapping = TaskEventWithOptionalCharge & {
  user?: { id: string; name: string; image: string | null } | null;
  coworker?: {
    id: string;
    name: string;
    image: string | null;
    slug: string;
  } | null;
  sokoBotId?: string | null;
  sokoBot?: {
    id: string;
    name: string | null;
    userId?: string | null;
  } | null;
};

interface ValidateTaskAssigneeAssignmentParams {
  status: TaskStatus;
  assigneeId: string | null | undefined;
  assigneeSokoBotId?: string | null | undefined;
  assigneeUserId?: string | null | undefined;
}

/**
 * Status changes are free between any distinct statuses (SOK-1028), except
 * into CREATED: that is only the first event of a Task, no actor can move to it.
 * Authorization, assignee rules, reopen comments, parked/seat gates live elsewhere.
 */
export function validateStatusTransition(
  from: TaskStatus,
  to: TaskStatus,
): void {
  if (to === TaskStatus.CREATED) {
    throw unprocessableEntity("Invalid status transition: CREATED is reserved");
  }
  if (from === to) {
    throw unprocessableEntity("Invalid status transition: same status");
  }
}

export function validateTaskAssigneeAssignment({
  status,
  assigneeId,
  assigneeSokoBotId,
  assigneeUserId,
}: ValidateTaskAssigneeAssignmentParams): void {
  if (countSetAssignees(assigneeId, assigneeSokoBotId, assigneeUserId) > 1) {
    throw unprocessableEntity(
      "Task cannot be assigned to more than one assignee",
    );
  }

  if (
    isAgentOnlyTaskStatus(status) &&
    !hasAssigneeValue(assigneeId) &&
    !hasAssigneeValue(assigneeSokoBotId)
  ) {
    throw unprocessableEntity(
      "An agent (Coworker or Soko Bot) assignee is required for this status",
    );
  }
}

/** A Run at must still be ahead; the release would flip a past one at once. */
export function parseFutureRunAt(runAt: string, now = new Date()): Date {
  const date = new Date(runAt);
  if (date <= now) {
    throw unprocessableEntity("Run at must be in the future", {
      kind: CORE_API_ERROR_KINDS.RUN_AT_NOT_IN_FUTURE,
    });
  }
  return date;
}

/** Queued means waiting for a Run at; reject status writes that invent Queued without one (ADR 0041). */
export function validateQueuedRequiresRunAt({
  status,
  runAt,
}: {
  status: TaskStatus;
  runAt: Date | null;
}): void {
  if (status === TaskStatus.QUEUED && runAt === null) {
    throw unprocessableEntity("Set a Run at on the task to move it to Queued", {
      kind: CORE_API_ERROR_KINDS.QUEUED_REQUIRES_RUN_AT,
    });
  }
}

export function mapTaskEventActor(event: TaskEventForMapping) {
  if (
    event.userId == null &&
    event.coworkerId == null &&
    event.sokoBotId == null
  ) {
    return null;
  }

  // Prefer the acting agent when legacy rows stored multiple FKs.
  // New writes set exactly one actor FK.
  // Prefer order: sokoBot → coworker → user.
  if (event.sokoBotId != null) {
    const sokoBot = sokoBotSummaryFromLoadedRelation(
      `Task event ${event.id} actor`,
      event.sokoBotId,
      event.sokoBot ?? null,
    );
    if (sokoBot == null) {
      throw new Error(
        `Task event ${event.id}: actor sokoBot summary missing for API mapping`,
      );
    }

    return {
      type: "sokoBot" as const,
      id: event.sokoBotId,
      sokoBot,
    };
  }

  if (event.coworkerId != null) {
    const coworker = coworkerSummaryFromLoadedRelation(
      `Task event ${event.id} actor`,
      event.coworkerId,
      event.coworker ?? null,
    );
    if (coworker == null) {
      throw new Error(
        `Task event ${event.id}: actor coworker summary missing for API mapping`,
      );
    }

    return {
      type: "coworker" as const,
      id: event.coworkerId,
      coworker,
    };
  }

  const userId = event.userId;
  if (userId == null) {
    // Unreachable: early return covers zero FKs; orch/coworker already handled.
    throw new Error(
      `Task event ${event.id}: unable to resolve actor for API mapping`,
    );
  }

  return {
    type: "user" as const,
    id: userId,
    user: userSummaryFromLoadedRelation(
      `Task event ${event.id} actor`,
      userId,
      event.user ?? null,
    ),
  };
}

/**
 * Coworker runtimes key on `userId` to see the owner speaking; a bot's reply
 * carried none, so answers from a Soko Bot never woke the Coworker. For
 * Coworker readers only, a bot-authored event carries its owner's id as
 * `userId`; `actor` stays the bot and the stored row is unchanged.
 */
export function mapTaskEvent(
  event: TaskEventForMapping,
  options?: { onBehalfOfOwner?: boolean },
) {
  const {
    cents,
    charge,
    channel,
    user: _user,
    coworker: _coworker,
    sokoBot: _sokoBot,
    sokoBotId,
    ...rest
  } = event;
  const actor = mapTaskEventActor(event);
  const onBehalfOfUserId =
    options?.onBehalfOfOwner && sokoBotId != null && rest.userId == null
      ? (event.sokoBot?.userId ?? null)
      : null;

  return {
    ...rest,
    transactionId: charge?.transactionId ?? null,
    ...(onBehalfOfUserId ? { userId: onBehalfOfUserId } : {}),
    sokoBotId: sokoBotId ?? null,
    channel,
    origin: channel,
    credits: cents != null ? convertCentsToCredits(cents) : null,
    actor,
    ...(actor?.type === "user"
      ? {
          user: actor.user,
        }
      : {}),
    ...(actor?.type === "coworker"
      ? {
          coworker: actor.coworker,
        }
      : {}),
    ...(actor?.type === "sokoBot"
      ? {
          sokoBot: actor.sokoBot,
        }
      : {}),
  };
}

function mapTaskAssignee(task: TaskListItemWithIncludes | TaskWithIncludes) {
  if (task.assigneeId != null) {
    const coworker = coworkerSummaryFromLoadedRelation(
      `Task ${task.id}`,
      task.assigneeId,
      task.assignee ?? null,
    );
    if (coworker == null) {
      throw new Error(
        `Task ${task.id}: assignee coworker summary missing for API mapping`,
      );
    }

    return {
      type: "coworker" as const,
      id: task.assigneeId,
      coworker,
    };
  }

  if (task.assigneeSokoBotId != null) {
    const sokoBot = sokoBotSummaryFromLoadedRelation(
      `Task ${task.id}`,
      task.assigneeSokoBotId,
      task.assigneeSokoBot ?? null,
    );
    if (sokoBot == null) {
      throw new Error(
        `Task ${task.id}: assignee sokoBot summary missing for API mapping`,
      );
    }

    return {
      type: "sokoBot" as const,
      id: task.assigneeSokoBotId,
      sokoBot,
    };
  }

  if (task.assigneeUserId != null) {
    return {
      type: "user" as const,
      id: task.assigneeUserId,
      user: userSummaryFromLoadedRelation(
        `Task ${task.id} assignee`,
        task.assigneeUserId,
        task.assigneeUser ?? null,
      ),
    };
  }

  return null;
}

// Fixtures and narrow selects may omit the relation; that reads as none.
function mapSubtaskProgress(
  subtasks: readonly { status: TaskStatus }[] | undefined,
) {
  const rows = subtasks ?? [];
  return {
    completed: rows.filter((row) => row.status === TaskStatus.COMPLETED).length,
    total: rows.length,
  };
}

function mapTaskSummary(
  task: TaskListItemWithIncludes | TaskWithIncludes,
  authContext: AuthenticationContext,
) {
  const taskOrganizationSummary = organizationSummaryFromLoadedRelation(
    `Task ${task.id}`,
    task.organizationId,
    task.organization ?? null,
  );

  const taskOwnerSummary = mapOwnerSummary(`Task ${task.id}`, task);

  const assignee = mapTaskAssignee(task);
  const creator = mapWorkCreator(`Task ${task.id}`, task);

  return {
    id: task.id,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    workspaceId: task.workspace.id,
    ownerId: task.ownerId,
    owner: taskOwnerSummary,
    // Deprecated aliases — keep until clients migrate.
    userId: task.ownerId,
    user: taskOwnerSummary,
    organizationId: task.organizationId,
    projectId: task.projectId,
    project: projectSummaryFromLoadedRelation(
      `Task ${task.id}`,
      task.projectId,
      task.project ?? null,
    ),
    organization: taskOrganizationSummary,
    assigneeId: task.assigneeId,
    assigneeSokoBotId: task.assigneeSokoBotId ?? null,
    assigneeUserId: task.assigneeUserId ?? null,
    assignee,
    coworkerId: task.assigneeId,
    coworker: assignee?.type === "coworker" ? assignee.coworker : null,
    creator,
    // Deprecated aliases for legacy sokoBot-created tasks.
    sokoBotId: creator?.type === "sokoBot" ? creator.id : null,
    sokoBot: creator?.type === "sokoBot" ? creator.sokoBot : null,
    archivedAt: task.archivedAt,
    number: task.number,
    identifier: formatTaskIdentifier(task.project?.identifier, task.number),
    name: task.name,
    // Only the assigned Coworker, the SEO worker, reads machine SEO request lines.
    description:
      isCoworkerAuthContext(authContext) &&
      authContext.coworkerId === task.assigneeId
        ? task.description
        : hideSeoAuditRequest(task.description),
    tags: mapTaskTags(task),
    workspaceTags: task.workspaceTags?.map(({ label, state }) => ({
      id: label.id,
      displayName: label.displayName,
      color: label.color,
      customColor: label.customColor,
      taskTopicId: workspaceLabelTopicId(label),
      source: state === "JEV_ADDED" ? ("jev" as const) : ("manual" as const),
    })),
    workspaceTagSuggestions: task.workspaceTagDecisions?.map(
      ({ label }) => label,
    ),
    status: task.status,
    priority: task.priority,
    // DB default is PUBLIC; coalesce for incomplete test fixtures / selects.
    visibility: task.visibility ?? TaskVisibility.PUBLIC,
    // Grant parking fields are intentional API surface while GRANT_PENDING so
    // coworkers and web can correlate the task with the blocking vendor grant.
    grantResumeStatus:
      task.status === TaskStatus.GRANT_PENDING
        ? (task.grantResumeStatus ?? null)
        : null,
    pendingVendorGrantId:
      task.status === TaskStatus.GRANT_PENDING
        ? (task.pendingVendorGrantId ?? null)
        : null,
    runAt: task.runAt ?? null,
    // A `@db.Date` reads back as UTC midnight, so its ISO day is the stored day.
    dueOn: task.dueOn ? task.dueOn.toISOString().slice(0, 10) : null,
    parentTaskId: task.parentTaskId ?? null,
    position: task.position ?? null,
    subtaskProgress: mapSubtaskProgress(task.subtasks),
    scheduleId: task.scheduleId ?? null,
    workspace: mapWorkspaceSummary(task.workspace),
    participants: mapTaskParticipants(task),
  };
}

function mapTaskParticipants(
  task: TaskListItemWithIncludes | TaskWithIncludes,
) {
  const rows = task.participants ?? [];
  return rows.map((row) => ({
    user: userSummaryFromLoadedRelation(
      `Task ${task.id} participant`,
      row.userId,
      row.user,
    ),
    addedAt: row.createdAt,
  }));
}

function mapTaskBase(
  task: TaskWithIncludes,
  authContext: AuthenticationContext,
) {
  const credits = task.events.reduce((total, event) => {
    // A Preprod payment does not count towards a Task's amount: its relation reads Mainnet's transaction of an equal id.
    if (!taskEventCountsOn(event.network, "mainnet")) {
      return total;
    }
    const amount = event.charge?.transaction?.amount;
    if (amount === undefined || amount === null) {
      return total;
    }

    if (amount >= 0n) {
      return total;
    }

    return total + convertCentsToCredits(amount * -1n);
  }, 0);

  return {
    ...mapTaskSummary(task, authContext),
    events: task.events.map((event) =>
      mapTaskEvent(event, {
        onBehalfOfOwner: isCoworkerAuthContext(authContext),
      }),
    ),
    jobs: task.jobs.map((job) => flattenJob(job as JobWithNetwork)),
    credits,
  };
}

export function mapTask(
  task: TaskWithIncludes | TaskDetailPayload,
  authContext: AuthenticationContext,
) {
  const links = mapTaskLinksForTask(task.linksFrom, task.linksTo);
  const files = "files" in task && Array.isArray(task.files) ? task.files : [];

  return {
    ...mapTaskBase(task, authContext),
    share: task.share,
    links,
    files: files.map(mapTaskFile),
    followers: mapTaskFollowerRows(task, task.followers ?? []),
    selectableStatuses: getSelectableTaskStatuses(task, authContext),
    maxCredits:
      "maxCents" in task &&
      task.maxCents !== null &&
      task.maxCents !== undefined
        ? convertCentsToCredits(task.maxCents)
        : null,
    autoApproveSpendWithinCap:
      "autoApproveSpendWithinCap" in task
        ? Boolean(task.autoApproveSpendWithinCap)
        : false,
    ownerLastViewedAt:
      "ownerLastViewedAt" in task ? (task.ownerLastViewedAt ?? null) : null,
  };
}

/** How many open sub-tasks a list item names; the counter covers the rest. */
const OPEN_SUBTASKS_LIMIT = 3;

export function mapTaskListItem(
  task: TaskListItemWithIncludes,
  authContext: AuthenticationContext,
) {
  return {
    ...mapTaskSummary(task, authContext),
    jobsCount: task._count.jobs,
    commentsCount: task._count.events,
    statusSince: task.events[0]?.createdAt ?? task.createdAt,
    // Open means not COMPLETED, the same rule as `subtaskProgress`.
    openSubtasks: (task.subtasks ?? [])
      .filter((subtask) => subtask.status !== TaskStatus.COMPLETED)
      .slice(0, OPEN_SUBTASKS_LIMIT)
      .map((subtask) => ({
        id: subtask.id,
        // A sub-task always shares its parent's Project.
        identifier: formatTaskIdentifier(
          task.project?.identifier,
          subtask.number,
        ),
        name: subtask.name,
        status: subtask.status,
      })),
  };
}
