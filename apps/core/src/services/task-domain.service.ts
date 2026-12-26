import {
  Channel,
  type GrantResumeStatus,
  type Prisma,
  type Task,
  type TaskPriority,
  TaskSpendApprovalStatus,
  TaskStatus,
  TaskVisibility,
  VendorGrantStatus,
} from "@sokosumi/database";
import { hasAssigneeValue, isTaskEditableStatus } from "@sokosumi/utils";
import { getEnv } from "@/config/env";
import {
  requireTaskAssignableCoworker,
  requireTaskAssignableUser,
  requireTaskWriteAccess,
  type TaskAssigner,
} from "@/helpers/access-control";
import { lockCalendarScope, lockTaskRows } from "@/helpers/calendar-locks";
import {
  assertWorkspaceThirdPartyTaskAddAllowed,
  lockTaskSpendPolicy,
} from "@/helpers/coworker-grants";
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  unprocessableEntity,
} from "@/helpers/error";
import { requireWrittenRow } from "@/helpers/prisma";
import {
  requireSeoTaskExecutionUnchanged,
  seoAuditTextUnchanged,
} from "@/helpers/seo-task-execution";
import { isSharedSokoBot } from "@/helpers/soko-bot-kind";
import {
  type AssignedTask,
  requireTaskAssignableSokoBot,
} from "@/helpers/soko-bot-task-assign";
import { nextAssigneeWrite } from "@/helpers/task-assignee-alias";
import { taskCreationEvents } from "@/helpers/task-creation-events";
import { TASK_MOVED_TO_PROJECT_COMMENT } from "@/helpers/task-reopen-instructions";
import {
  newSubtaskPosition,
  requireNotSubtask,
  requireSubtaskParent,
  requireSubtreeCanChangeProject,
} from "@/helpers/task-subtasks";
import {
  buildSokoBotScopeTaskWhere,
  sokoBotSharedScopeOf,
} from "@/helpers/task-visibility";
import {
  isGrantDeniedOrRevoked,
  parseGrantResumeStatus,
  requestWorkspaceGrant,
  requireTaskNotParked,
  throwGrantAccessError,
} from "@/helpers/vendor-grants";
import { creatorFields } from "@/helpers/work-creator";
import { NETWORK_BY_NAME, type Network } from "@/lib/network";
import { archiveTaskRecord } from "./task-domain-archive";
import {
  requireAssigneeForExecutableStatus,
  requireAssigneeXor,
  requireNoHumanAssigneeOnPrivateTask,
  taskAssigner,
} from "./task-domain-assignee-guards";
import { eventActorFields } from "./task-domain-event-actor";

export { requireNoHumanAssigneeOnPrivateTask };

export type TaskDomainActor =
  | { kind: "user"; userId: string }
  | {
      kind: "coworker";
      coworkerId: string;
      vendorId: string;
      enforceWorkspaceGrant: boolean;
    }
  | { kind: "soko_bot"; sokoBotId: string };

export interface CreateTaskDomainInput {
  agentName?: string;
  actor: TaskDomainActor;
  /** Null only for a shared Soko Bot acting on its own (ADR 0057). */
  ownerId: string | null;
  organizationId: string | null;
  workspaceId: string;
  projectId?: string | null;
  name: string;
  description?: string | null;
  resolveDescription?: (tx: Prisma.TransactionClient) => Promise<string | null>;
  assigneeId?: string | null;
  assigneeSokoBotId?: string | null;
  assigneeUserId?: string | null;
  assigneeAuthorization?: TaskAssigner;
  /**
   * Organization workspaces only. Personal workspaces must omit / stay PUBLIC.
   * Immutable after create.
   */
  visibility?: "PUBLIC" | "PRIVATE";
  priority?: TaskPriority;
  status:
    | typeof TaskStatus.DRAFT
    | typeof TaskStatus.QUEUED
    | typeof TaskStatus.READY;
  /** Set together with QUEUED: the one time the Task moves to Ready. */
  runAt?: Date | null;
  /** The day the Task should be done by, at 00:00 UTC. */
  dueOn?: Date | null;
  /** Optional per-Task credit budget in cents. */
  maxCents?: bigint | null;
  /** Opt-in: allow third-party coworker charges within caps on this Task. */
  autoApproveSpendWithinCap?: boolean;
  /** Request network for Mainnet-only legacy grandfathering checks. */
  network?: Network;
  channel?: Channel;
  /** Server-reserved effect identity, committed with this operation. */
  effectEventId?: string;
  /**
   * Makes the Task a sub-task of `taskId`, directly after `afterTaskId` or
   * last. Project and visibility come from the parent.
   */
  parent?: { taskId: string; afterTaskId?: string | null };
}

export interface UpdateTaskDomainInput {
  actor: TaskDomainActor;
  /**
   * The person the actor acts as: the user, or the Soko Bot's person. Null
   * only for a shared Soko Bot acting on its own (ADR 0057).
   */
  userId: string | null;
  /** Required for Soko Bot. User routes retain owner-scoped PATCH semantics. */
  workspaceId?: string;
  taskId: string;
  intent: "metadata" | "assignment";
  name?: string;
  description?: string | null;
  projectId?: string | null;
  expectedUpdatedAt?: Date;
  archive?: boolean;
  assigneeId?: string | null;
  assigneeSokoBotId?: string | null;
  assigneeUserId?: string | null;
  status?: typeof TaskStatus.DRAFT | typeof TaskStatus.READY;
  channel?: Channel;
  /** Server-reserved effect identity, committed with this operation. */
  effectEventId?: string;
}

interface PendingGrantState {
  pendingVendorGrantId: string;
  grantResumeStatus: GrantResumeStatus;
}

const SOKO_BOT_UPDATE_STATUSES = [TaskStatus.DRAFT, TaskStatus.READY] as const;
const SOKO_BOT_ASSIGN_STATUSES = SOKO_BOT_UPDATE_STATUSES;

async function requireProjectInWorkspace(
  projectId: string | null | undefined,
  workspaceId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  if (projectId === null || projectId === undefined) return;

  const project = await tx.project.findFirst({
    where: { id: projectId, workspaceId },
    select: { id: true },
  });
  if (!project) throw notFound("Project not found");
}

export async function requireTaskReferences(
  input: {
    projectId?: string | null;
    assigneeId?: string | null;
    assigneeSokoBotId?: string | null;
    assigneeUserId?: string | null;
    workspaceId: string;
    actor: TaskDomainActor;
    assigneeAuthorization?: TaskAssigner;
    /** The Task as it will be after the write; a shared bot gates on it. */
    assignedTask?: AssignedTask;
    /** Request network for Mainnet-only legacy grandfathering checks. */
    network?: Network;
  },
  tx: Prisma.TransactionClient,
): Promise<void> {
  await requireProjectInWorkspace(input.projectId, input.workspaceId, tx);
  if (input.assigneeId !== null && input.assigneeId !== undefined) {
    await requireTaskAssignableCoworker(
      input.assigneeId,
      input.workspaceId,
      tx,
      input.assigneeAuthorization ?? taskAssigner(input.actor),
    );
    await assertWorkspaceThirdPartyTaskAddAllowed(
      {
        workspaceId: input.workspaceId,
        coworkerId: input.assigneeId,
        actorKind: input.actor.kind,
        network: input.network ?? NETWORK_BY_NAME[getEnv().NETWORK],
      },
      tx,
    );
  }
  if (
    input.assigneeSokoBotId !== null &&
    input.assigneeSokoBotId !== undefined
  ) {
    await requireTaskAssignableSokoBot(
      input.assigneeSokoBotId,
      input.workspaceId,
      tx,
      taskAssigner(input.actor),
      input.assignedTask,
    );
  }
  if (input.assigneeUserId !== null && input.assigneeUserId !== undefined) {
    await requireTaskAssignableUser(
      input.assigneeUserId,
      input.workspaceId,
      tx,
    );
  }
}

async function resolvePendingGrant(
  input: CreateTaskDomainInput,
  tx: Prisma.TransactionClient,
): Promise<PendingGrantState | null> {
  if (input.actor.kind !== "coworker" || !input.actor.enforceWorkspaceGrant) {
    return null;
  }

  const { grant } = await requestWorkspaceGrant(
    {
      vendorId: input.actor.vendorId,
      workspaceId: input.workspaceId,
      requestedByUserId: input.ownerId,
      notify: false,
    },
    tx,
  );
  if (isGrantDeniedOrRevoked(grant.status)) {
    throwGrantAccessError(grant.status);
  }
  if (grant.status === VendorGrantStatus.GRANTED) return null;

  return {
    pendingVendorGrantId: grant.id,
    grantResumeStatus: parseGrantResumeStatus(input.status),
  };
}

/**
 * A shared Soko Bot works for its whole scope, so its Tasks are always PUBLIC.
 * Read only when PRIVATE is asked for, so other creates cost no query.
 */
async function isSharedSokoBotActor(
  actor: TaskDomainActor,
  tx: Prisma.TransactionClient,
): Promise<boolean> {
  if (actor.kind !== "soko_bot") return false;
  const bot = await tx.sokoBot.findUnique({
    where: { id: actor.sokoBotId },
    select: { userId: true },
  });
  return bot !== null && isSharedSokoBot(bot);
}

/**
 * Canonical Task creation operation. Authentication and workspace ownership
 * happen before this seam; Task invariants and durable side effects live here.
 */
export async function createTaskForActor(
  input: CreateTaskDomainInput,
  tx: Prisma.TransactionClient,
): Promise<Task> {
  if (input.actor.kind !== "user" && input.autoApproveSpendWithinCap === true) {
    throw forbidden(
      "Only a human workspace member may enable auto-approve spend on a Task",
    );
  }
  requireAssigneeXor(
    input.assigneeId,
    input.assigneeSokoBotId,
    input.assigneeUserId,
  );
  if (input.ownerId === null && !(await isSharedSokoBotActor(input.actor, tx)))
    throw badRequest("Only a shared Soko Bot makes a Task without an Owner");
  const parent = input.parent
    ? await requireSubtaskParent(tx, {
        parentTaskId: input.parent.taskId,
        workspaceId: input.workspaceId,
        ownerId: input.ownerId,
      })
    : null;
  if (parent) {
    if (input.projectId !== undefined && input.projectId !== parent.projectId)
      throw unprocessableEntity("A sub-task stays in its parent's project");
    if (
      input.visibility !== undefined &&
      input.visibility !== parent.visibility
    )
      throw unprocessableEntity("A sub-task has its parent's visibility");
  }
  const projectId = parent ? parent.projectId : (input.projectId ?? null);
  const visibility = parent
    ? parent.visibility
    : input.visibility === "PRIVATE" &&
        input.organizationId != null &&
        !(await isSharedSokoBotActor(input.actor, tx))
      ? TaskVisibility.PRIVATE
      : TaskVisibility.PUBLIC;

  if (input.visibility === "PRIVATE" && input.organizationId == null) {
    throw badRequest(
      "Private Tasks are only allowed in organization workspaces",
    );
  }
  requireNoHumanAssigneeOnPrivateTask(visibility, input.assigneeUserId);
  await requireTaskReferences(
    {
      ...input,
      projectId,
      assignedTask: { visibility, projectId },
    },
    tx,
  );
  // Also enforce workspace third-party policy and pause/revoke/grant checks
  // against the ACTING coworker so a paused/revoked/ungranted third-party
  // coworker cannot create tasks assigned to humans, FIRST_PARTY coworkers, or
  // DRAFTs (or trigger GRANT_PENDING notifications in BLOCK_THIRD_PARTY rooms).
  if (
    input.actor.kind === "coworker" &&
    input.actor.coworkerId !== input.assigneeId
  ) {
    await assertWorkspaceThirdPartyTaskAddAllowed(
      {
        workspaceId: input.workspaceId,
        coworkerId: input.actor.coworkerId,
        actorKind: input.actor.kind,
        network: input.network ?? NETWORK_BY_NAME[getEnv().NETWORK],
      },
      tx,
    );
  }
  const pendingGrant = await resolvePendingGrant(input, tx);
  const status = pendingGrant ? TaskStatus.GRANT_PENDING : input.status;
  // GRANT_PENDING is agent-only. A delegated create that parks for a vendor
  // grant and omitted assigneeId still belongs to the acting coworker.
  const hasUserAssignee = hasAssigneeValue(input.assigneeUserId);
  const hasAgentAssignee =
    hasAssigneeValue(input.assigneeId) ||
    hasAssigneeValue(input.assigneeSokoBotId);
  const assigneeId =
    pendingGrant &&
    input.actor.kind === "coworker" &&
    !hasAgentAssignee &&
    !hasUserAssignee
      ? input.actor.coworkerId
      : input.assigneeId;
  // Revalidate third-party Task-add policy when the pending-grant fallback
  // resolved a new assigneeId that was omitted from the initial request.
  if (assigneeId && assigneeId !== input.assigneeId) {
    await assertWorkspaceThirdPartyTaskAddAllowed(
      {
        workspaceId: input.workspaceId,
        coworkerId: assigneeId,
        actorKind: input.actor.kind,
        network: input.network ?? NETWORK_BY_NAME[getEnv().NETWORK],
      },
      tx,
    );
  }
  requireAssigneeForExecutableStatus(
    status,
    assigneeId,
    input.assigneeSokoBotId,
    input.assigneeUserId,
  );
  const description =
    pendingGrant || !input.resolveDescription
      ? (input.description ?? null)
      : await input.resolveDescription(tx);

  return tx.task.create({
    data: {
      ownerId: input.ownerId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      projectId,
      ...(parent
        ? {
            parentTaskId: parent.id,
            position: await newSubtaskPosition(
              tx,
              parent.id,
              input.parent?.afterTaskId,
            ),
          }
        : {}),
      name: input.name,
      description,
      assigneeId: assigneeId ?? null,
      assigneeSokoBotId: input.assigneeSokoBotId ?? null,
      assigneeUserId: input.assigneeUserId ?? null,
      ...creatorFields(input.actor),
      status,
      visibility,
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      grantResumeStatus: pendingGrant?.grantResumeStatus ?? null,
      pendingVendorGrantId: pendingGrant?.pendingVendorGrantId ?? null,
      runAt: input.runAt ?? null,
      dueOn: input.dueOn ?? null,
      maxCents: input.maxCents ?? null,
      autoApproveSpendWithinCap:
        input.actor.kind === "user" && input.autoApproveSpendWithinCap === true,
      events: {
        create: taskCreationEvents({
          status,
          channel: input.channel ?? Channel.SOKOSUMI,
          agentName: input.agentName,
          actorFields: eventActorFields(input.actor),
          statusEventId: input.effectEventId,
        }),
      },
    },
  });
}

function sokoBotEditableStatuses(
  intent: UpdateTaskDomainInput["intent"],
): readonly TaskStatus[] {
  return intent === "assignment"
    ? SOKO_BOT_ASSIGN_STATUSES
    : SOKO_BOT_UPDATE_STATUSES;
}

/**
 * The live Task an actor may change. A user changes their own Tasks here; a
 * Soko Bot changes what its owner could change in the app (their own Tasks,
 * and public Tasks of an organization they hold a seat in), and only inside
 * the bot's own workspace. Archiving is managing the Task.
 */
async function findActorTask(
  input: UpdateTaskDomainInput,
  tx: Prisma.TransactionClient,
): Promise<Task> {
  if (input.actor.kind === "soko_bot" && input.userId === null)
    return findSharedSokoBotTask(input, input.actor.sokoBotId, tx);
  if (input.userId === null) throw notFound("Task not found");
  if (input.actor.kind === "soko_bot") {
    const task = await requireTaskWriteAccess(
      { source: "context", userId: input.userId, organizationId: null },
      input.taskId,
      tx,
      { right: input.archive ? "manage" : "edit" },
    );
    if (task.workspaceId !== input.workspaceId)
      throw notFound("Task not found");
    return task;
  }
  const task = await tx.task.findFirst({
    where: {
      id: input.taskId,
      ownerId: input.userId,
      archivedAt: null,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    },
  });
  if (!task) throw notFound("Task not found");
  return task;
}

/**
 * A shared Soko Bot acting on its own edits the public Tasks of its scope:
 * work without an Owner is editable (ADR 0057). Managing it needs an
 * Organization owner or admin, so archiving is refused.
 */
async function findSharedSokoBotTask(
  input: UpdateTaskDomainInput,
  sokoBotId: string,
  tx: Prisma.TransactionClient,
): Promise<Task> {
  if (input.archive)
    throw forbidden("Archiving a Task needs an Organization owner or admin");
  const bot = await tx.sokoBot.findUnique({
    where: { id: sokoBotId },
    select: { id: true, userId: true, workspaceId: true, projectId: true },
  });
  const scope = bot ? sokoBotSharedScopeOf(bot) : null;
  if (!scope || scope.workspaceId !== input.workspaceId)
    throw notFound("Task not found");
  const task = await tx.task.findFirst({
    where: {
      id: input.taskId,
      archivedAt: null,
      ...buildSokoBotScopeTaskWhere(scope),
    },
  });
  if (!task) throw notFound("Task not found");
  return task;
}

async function requireMutableTask(
  input: UpdateTaskDomainInput,
  tx: Prisma.TransactionClient,
): Promise<Task> {
  if (input.actor.kind === "coworker") {
    throw forbidden("Coworkers cannot update task metadata");
  }
  if (input.actor.kind === "soko_bot" && !input.workspaceId) {
    throw new Error("Soko Bot task mutation requires workspaceId");
  }

  const allowedSokoBotStatuses =
    input.actor.kind === "soko_bot"
      ? sokoBotEditableStatuses(input.intent)
      : null;
  // The status ceiling is checked after the lookup, not folded into it. Doing
  // both at once reported a Task in the wrong state as one that does not
  // exist: a bot that had just read the Task with `get_task_status` was told
  // by `assign_task` that the same id was not found, so it created a
  // duplicate rather than saying what was actually wrong.
  const task = await findActorTask(input, tx);
  if (allowedSokoBotStatuses && !allowedSokoBotStatuses.includes(task.status)) {
    throw forbidden(
      `This Task is ${task.status}. ${
        input.intent === "assignment" ? "Assigning" : "Updating"
      } is possible while it is ${[...allowedSokoBotStatuses].join(" or ")}.`,
    );
  }

  requireTaskNotParked(task);
  if (input.actor.kind === "user" && !isTaskEditableStatus(task.status)) {
    throw forbidden("You can only update draft, queued, or ready tasks");
  }
  return task;
}

/**
 * Locks a Project change in the order a sub-task create, PATCH and move take:
 * the Workspace, both Projects, then the Task before its sub-tasks, top-down
 * as an archive locks them. The update renumbers in the new Project and keys
 * the old one, so a Task lock taken first deadlocks with a sub-task create.
 */
async function lockProjectChange(
  tx: Prisma.TransactionClient,
  task: Pick<Task, "id" | "workspaceId" | "projectId">,
  projectId: string | null | undefined,
): Promise<void> {
  if (
    !(await lockCalendarScope(tx, task.workspaceId, [
      task.projectId,
      projectId,
    ])) ||
    !(await lockTaskRows(tx, [task.id]))
  )
    throw conflict("Task changed; read it again");
}

/**
 * Canonical metadata/assignment operation. Soko Bot stays inside its bounded
 * pre-execution state ceiling; owner route keeps existing editable-state rules.
 */
export async function updateTaskForActor(
  input: UpdateTaskDomainInput,
  tx: Prisma.TransactionClient,
): Promise<Task> {
  if (input.archive || input.projectId !== undefined) {
    if (!input.expectedUpdatedAt && input.actor.kind === "soko_bot") {
      throw unprocessableEntity(
        "Read the task first and supply expectedUpdatedAt for a move or archive",
      );
    }
  }
  const { projectId, status } = input;
  const projectMoveOnly =
    input.actor.kind === "soko_bot" &&
    projectId !== undefined &&
    input.name === undefined &&
    input.description === undefined &&
    input.status === undefined &&
    input.assigneeId === undefined &&
    input.assigneeSokoBotId === undefined &&
    input.assigneeUserId === undefined;
  if (
    input.archive &&
    (input.projectId !== undefined ||
      input.name !== undefined ||
      input.description !== undefined ||
      input.status !== undefined)
  ) {
    throw unprocessableEntity("Archive must be a separate operation");
  }
  if (projectMoveOnly && !input.archive) {
    const task = await findActorTask(input, tx);
    await requireSeoTaskExecutionUnchanged(tx, task, { projectId });
    if (
      input.expectedUpdatedAt &&
      task.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()
    )
      throw conflict("Task changed; read it again");
    await requireProjectInWorkspace(projectId, task.workspaceId, tx);
    if (projectId !== task.projectId) {
      requireNotSubtask(task);
      await lockProjectChange(tx, task, projectId);
      await requireSubtreeCanChangeProject(tx, task.id);
    }
    return tx.task
      .update({
        where: { id: task.id, updatedAt: task.updatedAt },
        data: {
          projectId,
          ...(input.effectEventId
            ? {
                events: {
                  create: {
                    id: input.effectEventId,
                    comment: TASK_MOVED_TO_PROJECT_COMMENT,
                    ...eventActorFields(input.actor),
                  },
                },
              }
            : {}),
        },
      })
      .then(requireWrittenRow);
  }
  if (input.archive) {
    const task = await findActorTask(input, tx);
    if (input.actor.kind === "coworker")
      throw forbidden("Coworkers cannot archive tasks");
    await archiveTaskRecord(tx, task, {
      expectedUpdatedAt: input.expectedUpdatedAt,
      actor: input.actor,
      effectEventId: input.effectEventId,
    });
    return tx.task.findUniqueOrThrow({ where: { id: task.id } });
  }

  const task = await requireMutableTask(input, tx);
  // Readers see a full audit's description without its request line; a write of that text keeps it.
  const description = seoAuditTextUnchanged(task.description, input.description)
    ? undefined
    : input.description;
  if (
    input.expectedUpdatedAt &&
    task.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()
  )
    throw conflict("Task changed; read it again");
  if (input.status !== undefined && input.actor.kind !== "soko_bot") {
    throw unprocessableEntity(
      "Task status changes must use the task event operation",
    );
  }

  requireAssigneeXor(
    input.assigneeId,
    input.assigneeSokoBotId,
    input.assigneeUserId,
  );
  const assigneeWrite = nextAssigneeWrite({
    assigneeId: input.assigneeId,
    assigneeSokoBotId: input.assigneeSokoBotId,
    assigneeUserId: input.assigneeUserId,
  });
  const nextAssigneeId = assigneeWrite
    ? assigneeWrite.assigneeId
    : task.assigneeId;
  const nextAssigneeSokoBotId = assigneeWrite
    ? assigneeWrite.assigneeSokoBotId
    : task.assigneeSokoBotId;
  const nextAssigneeUserId = assigneeWrite
    ? assigneeWrite.assigneeUserId
    : task.assigneeUserId;
  const nextStatus = input.status ?? task.status;
  requireAssigneeForExecutableStatus(
    nextStatus,
    nextAssigneeId,
    nextAssigneeSokoBotId,
    nextAssigneeUserId,
  );
  requireNoHumanAssigneeOnPrivateTask(task.visibility, nextAssigneeUserId);

  await requireTaskReferences(
    {
      workspaceId: task.workspaceId,
      projectId: input.projectId,
      assigneeId: assigneeWrite ? assigneeWrite.assigneeId : undefined,
      assigneeSokoBotId: assigneeWrite
        ? assigneeWrite.assigneeSokoBotId
        : undefined,
      assigneeUserId: assigneeWrite ? assigneeWrite.assigneeUserId : undefined,
      actor: input.actor,
      assignedTask: {
        visibility: task.visibility,
        projectId:
          input.projectId !== undefined ? input.projectId : task.projectId,
      },
    },
    tx,
  );

  const allowedStatuses =
    input.actor.kind === "soko_bot"
      ? sokoBotEditableStatuses(input.intent)
      : [TaskStatus.DRAFT, TaskStatus.QUEUED, TaskStatus.READY];
  await requireSeoTaskExecutionUnchanged(tx, task, {
    description,
    projectId: input.projectId,
    ...(assigneeWrite ?? {}),
  });
  const changedStatus = status !== undefined && status !== task.status;
  const assigneeChanged =
    assigneeWrite !== null && nextAssigneeId !== task.assigneeId;
  // Acquire task spend-policy advisory lock BEFORE calendar/task/approval row
  // locks to keep the same global lock order as patch.ts and Spend Guard.
  if (assigneeChanged && typeof tx.$executeRaw === "function") {
    await lockTaskSpendPolicy(task.id, tx);
  }
  if (input.projectId !== undefined && input.projectId !== task.projectId) {
    // A sub-task keeps its parent's Project; the trigger would refuse it as a 500.
    requireNotSubtask(task);
    await lockProjectChange(tx, task, input.projectId);
    await requireSubtreeCanChangeProject(tx, task.id);
  }
  const updatedTask = requireWrittenRow(
    await tx.task.update({
      where: {
        id: task.id,
        archivedAt: null,
        status: { in: [...allowedStatuses] },
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(input.projectId !== undefined
          ? { projectId: input.projectId }
          : {}),
        ...(assigneeWrite ?? {}),
        ...(assigneeChanged
          ? { maxCents: null, autoApproveSpendWithinCap: false }
          : {}),
        ...(status !== undefined ? { status } : {}),
        // Record a status event only for a real transition; a Soko Bot
        // re-assignment that keeps DRAFT must not spam the task timeline.
        ...(input.effectEventId || changedStatus
          ? {
              events: {
                create: {
                  ...(input.effectEventId !== undefined
                    ? { id: input.effectEventId }
                    : {}),
                  ...(changedStatus ? { status } : { comment: "Task updated" }),
                  channel: input.channel ?? Channel.SOKOSUMI,
                  ...eventActorFields(input.actor),
                },
              },
            }
          : {}),
      },
    }),
  );
  if (assigneeChanged && "taskSpendApproval" in tx && tx.taskSpendApproval) {
    await tx.taskSpendApproval.updateMany({
      where: {
        taskId: task.id,
        status: {
          in: [
            TaskSpendApprovalStatus.PENDING,
            TaskSpendApprovalStatus.APPROVED,
          ],
        },
      },
      data: { status: TaskSpendApprovalStatus.EXPIRED },
    });
  }
  return updatedTask;
}
