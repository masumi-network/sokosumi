import { createHash, randomUUID } from "node:crypto";
import {
  type Prisma,
  type TaskScheduleRun,
  TaskScheduleRunState,
  TaskScheduleState,
  TaskVisibility,
} from "@sokosumi/database";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { requireRightOnWorkWithoutOwner } from "@/helpers/access-control";
import { assertWorkspaceThirdPartyTaskAddAllowed } from "@/helpers/coworker-grants";
import {
  badRequest,
  conflict,
  notFound,
  unprocessableEntity,
} from "@/helpers/error";
import { isOperationIdUniqueConstraintError } from "@/helpers/prisma";
import { requireTaskAssignableSokoBot } from "@/helpers/soko-bot-task-assign";
import { nextAssigneeWrite } from "@/helpers/task-assignee-alias";
import { validateTaskScheduleRule } from "@/helpers/task-schedule";
import { creatorFields } from "@/helpers/work-creator";
import prisma from "@/lib/db/prisma";
import {
  requireSeoMonitorApprovalForWrite,
  taskScheduleDescriptionForWrite,
} from "@/lib/seo/monitor-plan";
import { type WorkspaceContext } from "@/middleware/workspace";
import type {
  CreateTaskScheduleRequest,
  CreateTaskScheduleRunRequest,
  TaskScheduleRule,
  UpdateTaskScheduleRequest,
  UpdateTaskScheduleRunRequest,
} from "@/schemas/task-schedule.schema";
import { requireTaskReferences } from "@/services/task-domain.service";
import {
  findReadableSchedule,
  type RouteVars,
  requireScheduleWriteAccess,
  requireSeoMonitorOwner,
  resolveScheduleActor,
  SCHEDULE_ASSIGNEE_VENDOR,
  type ScheduleActor,
  type ScheduleWithAssigneeVendor,
  scheduleActorOf,
  type TaskScheduleView,
  toScheduleDomainActor,
  toTaskScheduleView,
} from "@/services/task-schedule-read.service";
import {
  cancelMissedTaskScheduleRuns,
  isRunException,
  moveTaskScheduleRunsToProject,
  projectTaskScheduleRuns,
  RUN_HORIZON_MS,
  releaseManualTaskScheduleRun,
  stopPlannedTaskScheduleRuns,
  trimPlannedTaskScheduleRuns,
} from "@/services/task-schedule-runs.service";
import {
  lockScheduleMonitorAudit,
  requireOpenScheduleProjects,
} from "@/services/task-schedule-scope";
import { announceReleasedTasks } from "@/services/task-schedule-task.service";
import { approveManualSeoRun } from "./project-seo-monitor.service";

function requireScheduleAssignee(assigneeUserId: string | null | undefined) {
  if (assigneeUserId != null) {
    throw badRequest("Task Schedules cannot be assigned to workspace members");
  }
}

/**
 * Task Schedule operations (ADR 0041). Owns who may see and change a
 * schedule, and which state moves are legal; routes only parse and respond.
 *
 * Access: every caller passes the organization Seat gate for the member it
 * acts as. People read workspace schedules through the Task visibility rule
 * and change every one they read (ADR 0048). Coworkers also need the tasks
 * capability and a GRANTED vendor workspace grant; they act only on public
 * schedules and on the private ones of the member they act for, and change
 * the ones they created or whose assignee is in their vendor family.
 */

/** Every new rule starts a new epoch of Runs. */
function ruleColumns(rule: TaskScheduleRule, now: Date) {
  return {
    expr: rule.expr,
    timezone: rule.timezone,
    intervalDays: rule.intervalDays ?? null,
    anchorAt: rule.anchorAt ? new Date(rule.anchorAt) : now,
    ruleEffectiveFrom: now,
    epochId: randomUUID(),
    endsMode: rule.endsMode,
    endsOn: rule.endsOn ? new Date(rule.endsOn) : null,
    targetRunCount: rule.targetRunCount ?? null,
  };
}

function resolveVisibility(
  requested: CreateTaskScheduleRequest["visibility"],
  workspace: WorkspaceContext,
): TaskVisibility {
  if (requested !== TaskVisibility.PRIVATE) return TaskVisibility.PUBLIC;
  if (workspace.organizationId == null) {
    throw badRequest(
      "Private Task Schedules are only allowed in organization workspaces",
    );
  }
  return TaskVisibility.PRIVATE;
}

/**
 * Whether the caller may create a Task Schedule in the active workspace: the
 * same gate as create, except that a missing vendor grant is not requested.
 */
export async function canCreateTaskSchedules(
  vars: RouteVars,
): Promise<boolean> {
  try {
    await resolveScheduleActor(vars, { requestMissingGrant: false });
    return true;
  } catch (error) {
    if (error instanceof HTTPException && error.status === 403) {
      return false;
    }
    throw error;
  }
}

export async function createTaskSchedule(
  vars: RouteVars | ScheduleActor,
  input: CreateTaskScheduleRequest,
  seoMonitor?: {
    origin: "interactive" | "cmo-subscription";
    requestIdentity?: object;
    saveApproval?: (
      tx: Prisma.TransactionClient,
      scheduleId: string,
    ) => Promise<void>;
  },
): Promise<TaskScheduleView> {
  const actor = await scheduleActorOf(vars);
  const domainActor = toScheduleDomainActor(actor);
  const creator = { ownerId: actor.userId, ...creatorFields(domainActor) };
  const { operationId, ...request } = input;
  const replay = operationId
    ? createOperationReplay(actor.workspace.workspaceId, operationId, {
        ...creator,
        request,
        ...(seoMonitor?.requestIdentity && {
          seoApproval: seoMonitor.requestIdentity,
        }),
      })
    : null;
  // A retry answers with the schedule it made, even if its rule or assignee
  // would no longer be accepted for a new schedule.
  const replayed = await replay?.find();
  if (replayed) {
    return toTaskScheduleView(actor, replayed);
  }

  requireSeoMonitorApprovalForWrite(
    input.description,
    null,
    seoMonitor?.origin,
  );
  requireScheduleAssignee(input.assigneeUserId);
  validateTaskScheduleRule(input.rule);
  const visibility = resolveVisibility(input.visibility, actor.workspace);

  const now = new Date();
  const rule = ruleColumns(input.rule, now);
  const blueprint = {
    projectId: input.projectId ?? null,
    assigneeId: input.assigneeId ?? null,
    assigneeSokoBotId: input.assigneeSokoBotId ?? null,
    assigneeUserId: input.assigneeUserId ?? null,
  };

  try {
    const schedule = await prisma.$transaction(async (tx) => {
      await requireTaskReferences(
        {
          ...blueprint,
          workspaceId: actor.workspace.workspaceId,
          actor: domainActor,
          network: actor.network,
        },
        tx,
      );
      if (
        actor.kind === "coworker" &&
        actor.coworkerId !== blueprint.assigneeId
      ) {
        await assertWorkspaceThirdPartyTaskAddAllowed(
          {
            workspaceId: actor.workspace.workspaceId,
            coworkerId: actor.coworkerId,
            actorKind: "coworker",
            network: actor.network,
          },
          tx,
        );
      }
      await lockScheduleMonitorAudit(tx, actor, input.description);
      await requireOpenScheduleProjects(tx, actor.workspace.workspaceId, [
        blueprint.projectId,
      ]);
      const schedule = await tx.taskSchedule.create({
        data: {
          workspaceId: actor.workspace.workspaceId,
          organizationId: actor.workspace.organizationId,
          ...creator,
          ...rule,
          name: input.name,
          description: input.description ?? null,
          visibility,
          ...blueprint,
        },
      });
      await replay?.record(tx, schedule.id);
      await seoMonitor?.saveApproval?.(tx, schedule.id);
      return await tx.taskSchedule.update({
        where: { id: schedule.id },
        data: {
          nextRunAt: await projectTaskScheduleRuns(tx, schedule, now),
        },
        include: SCHEDULE_ASSIGNEE_VENDOR,
      });
    });
    return toTaskScheduleView(actor, schedule);
  } catch (error) {
    // A concurrent retry with the same key committed first: answer as a
    // replay of it.
    const winner =
      replay && isOperationIdUniqueConstraintError(error)
        ? await replay.find()
        : null;
    if (winner) {
      return toTaskScheduleView(actor, winner);
    }
    throw error;
  }
}

/**
 * The idempotency ledger for one create. Who creates it is part of the
 * request, so a key never hands one creator's schedule to another.
 */
function createOperationReplay(
  workspaceId: string,
  operationId: string,
  request: object,
) {
  const requestFingerprint = createHash("sha256")
    .update(JSON.stringify(request))
    .digest("hex");
  return {
    async find(): Promise<ScheduleWithAssigneeVendor | null> {
      const operation = await prisma.taskScheduleCreateOperation.findUnique({
        where: { workspaceId_operationId: { workspaceId, operationId } },
        select: {
          requestFingerprint: true,
          schedule: { include: SCHEDULE_ASSIGNEE_VENDOR },
        },
      });
      if (operation && operation.requestFingerprint !== requestFingerprint) {
        throwOperationConflict();
      }
      return operation?.schedule ?? null;
    },
    async record(tx: Prisma.TransactionClient, scheduleId: string) {
      await tx.taskScheduleCreateOperation.create({
        data: { workspaceId, operationId, requestFingerprint, scheduleId },
      });
    },
  };
}

function throwStateConflict(message: string): never {
  throw conflict(message, {
    kind: CORE_API_ERROR_KINDS.SCHEDULE_STATE_CONFLICT,
  });
}

function throwOperationConflict(): never {
  throw conflict("operationId was already used for a different request", {
    kind: CORE_API_ERROR_KINDS.SCHEDULE_OPERATION_CONFLICT,
  });
}

function throwRevisionConflict(): never {
  throw conflict("Task Schedule changed since it was read", {
    kind: CORE_API_ERROR_KINDS.SCHEDULE_REVISION_CONFLICT,
  });
}

/**
 * Revision-checked edit. Changes future Runs only: Tasks already
 * created keep their values, and a new rule counts from now.
 */
export async function updateTaskSchedule(
  vars: RouteVars | ScheduleActor,
  id: string,
  input: UpdateTaskScheduleRequest,
): Promise<TaskScheduleView> {
  const actor = await scheduleActorOf(vars);
  if (input.rule) validateTaskScheduleRule(input.rule);

  return await prisma.$transaction(async (tx) => {
    const current = await findReadableSchedule(actor, id, tx);
    requireScheduleWriteAccess(actor, current);
    requireSeoMonitorApprovalForWrite(input.description, current.description);
    requireSeoMonitorOwner(actor, current);
    // An SEO monitor keeps its approved pages and check: an edit replaces its rule only.
    const description = taskScheduleDescriptionForWrite(
      current.description,
      input,
    );
    if (current.state === TaskScheduleState.ENDED) {
      throwStateConflict("An Ended Task Schedule cannot be changed");
    }

    const now = new Date();
    const rule = input.rule ? ruleColumns(input.rule, now) : undefined;
    if (
      rule?.targetRunCount != null &&
      rule.targetRunCount <= current.releasedCount
    ) {
      throw unprocessableEntity(
        "targetRunCount must be greater than the Runs already released",
      );
    }

    const assignees = nextAssigneeWrite(input);
    requireScheduleAssignee(assignees?.assigneeUserId);
    if (
      assignees?.assigneeSokoBotId &&
      assignees.assigneeSokoBotId === current.assigneeSokoBotId
    ) {
      await requireTaskAssignableSokoBot(
        assignees.assigneeSokoBotId,
        current.workspaceId,
        tx,
      );
    }
    await requireTaskReferences(
      {
        projectId: input.projectId,
        ...assignees,
        // Keeping the stored bot is not a new assignment to its owner's PA.
        // Shared editors send the full blueprint, including that existing bot.
        assigneeSokoBotId:
          assignees?.assigneeSokoBotId === current.assigneeSokoBotId
            ? undefined
            : assignees?.assigneeSokoBotId,
        workspaceId: current.workspaceId,
        actor: toScheduleDomainActor(actor),
        network: actor.network,
      },
      tx,
    );
    if (
      actor.kind === "coworker" &&
      actor.coworkerId !== assignees?.assigneeId
    ) {
      await assertWorkspaceThirdPartyTaskAddAllowed(
        {
          workspaceId: current.workspaceId,
          coworkerId: actor.coworkerId,
          actorKind: "coworker",
          network: actor.network,
        },
        tx,
      );
    }
    await lockScheduleMonitorAudit(tx, actor, description);
    await requireOpenScheduleProjects(tx, current.workspaceId, [
      current.projectId,
      input.projectId,
    ]);

    const { count } = await tx.taskSchedule.updateMany({
      where: { id, revision: input.expectedRevision },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(input.projectId !== undefined
          ? { projectId: input.projectId }
          : {}),
        ...assignees,
        ...rule,
        revision: { increment: 1 },
      },
    });
    if (count === 0) {
      throwRevisionConflict();
    }
    const updated = await tx.taskSchedule.findUniqueOrThrow({
      where: { id },
      include: SCHEDULE_ASSIGNEE_VENDOR,
    });

    // The old rule's future Runs go, its skips and moves into the
    // history; ones already owed still release, and released ones and their
    // Tasks stay. A Paused schedule plans again on resume.
    let schedule = updated;
    if (input.rule) {
      await stopPlannedTaskScheduleRuns(tx, id, now, {
        keepOwed: true,
        exceptions: "cancel",
      });
      if (updated.state === TaskScheduleState.ACTIVE) {
        schedule = await tx.taskSchedule.update({
          where: { id },
          data: {
            nextRunAt: await projectTaskScheduleRuns(tx, updated, now),
          },
          include: SCHEDULE_ASSIGNEE_VENDOR,
        });
      }
    }
    // Owed rows survive a rule edit, so a project change in the same request
    // still has to move them. New rows already use the updated project.
    if (input.projectId !== undefined) {
      await moveTaskScheduleRunsToProject(tx, schedule);
    }
    return toTaskScheduleView(actor, schedule);
  });
}

export type TaskScheduleStateAction = "pause" | "resume" | "end";

const STATE_ACTIONS: Record<
  TaskScheduleStateAction,
  {
    from: readonly TaskScheduleState[];
    to: TaskScheduleState;
    label: string;
  }
> = {
  pause: {
    from: [TaskScheduleState.ACTIVE],
    to: TaskScheduleState.PAUSED,
    label: "paused",
  },
  resume: {
    from: [TaskScheduleState.PAUSED],
    to: TaskScheduleState.ACTIVE,
    label: "resumed",
  },
  end: {
    from: [TaskScheduleState.ACTIVE, TaskScheduleState.PAUSED],
    to: TaskScheduleState.ENDED,
    label: "ended",
  },
};

/**
 * Pause stops Runs without losing the schedule; resume picks up at the
 * first Run after now (missed ones are not made up), or Ends the
 * schedule when its end rule passed meanwhile; end is final. Pause drops the
 * planned Runs but keeps skips and moves; resume plans again. End
 * cancels skips and moves into the history. Resuming a schedule without an
 * Owner makes the member resuming it its Owner.
 */
export async function changeTaskScheduleState(
  vars: RouteVars | ScheduleActor,
  id: string,
  action: TaskScheduleStateAction,
): Promise<TaskScheduleView> {
  const actor = await scheduleActorOf(vars);

  return await prisma.$transaction(async (tx) => {
    const current = await findReadableSchedule(actor, id, tx);
    requireScheduleWriteAccess(actor, current);
    const { from, to, label } = STATE_ACTIONS[action];
    if (!from.includes(current.state)) {
      throwStateConflict(
        `A Task Schedule that is ${current.state} cannot be ${label}`,
      );
    }
    if (action === "resume")
      await lockScheduleMonitorAudit(tx, actor, current.description);
    await requireOpenScheduleProjects(tx, current.workspaceId, [
      current.projectId,
    ]);

    const now = new Date();
    if (to === TaskScheduleState.ACTIVE) {
      await cancelMissedTaskScheduleRuns(tx, id, now);
    }
    const nextRunAt =
      to === TaskScheduleState.ACTIVE
        ? await projectTaskScheduleRuns(tx, current, now)
        : null;
    // Resuming past the end rule ends the schedule instead.
    const state =
      to === TaskScheduleState.ACTIVE && !nextRunAt
        ? TaskScheduleState.ENDED
        : to;
    if (state !== TaskScheduleState.ACTIVE) {
      await stopPlannedTaskScheduleRuns(tx, id, now, {
        keepOwed: false,
        exceptions: state === TaskScheduleState.PAUSED ? "keep" : "cancel",
      });
    }

    // The member who resumes a schedule without an Owner, because its Owner
    // left, becomes its Owner (ADR 0057); not when the resume ends it instead.
    const owner =
      state === TaskScheduleState.ACTIVE && current.ownerId === null
        ? { ownerId: actor.userId }
        : {};
    const { count } = await tx.taskSchedule.updateMany({
      where: { id, state: current.state },
      data: { state, nextRunAt, revision: { increment: 1 }, ...owner },
    });
    if (count === 0) {
      throw conflict("Task Schedule changed since it was read", {
        kind: CORE_API_ERROR_KINDS.CONCURRENCY_CONFLICT,
      });
    }
    return toTaskScheduleView(
      actor,
      await tx.taskSchedule.findUniqueOrThrow({
        where: { id },
        include: SCHEDULE_ASSIGNEE_VENDOR,
      }),
    );
  });
}

function actorColumns(actor: ScheduleActor) {
  return actor.kind === "user"
    ? { actorUserId: actor.userId, actorCoworkerId: null }
    : { actorUserId: null, actorCoworkerId: actor.coworkerId };
}

const RUN_ACTION_LABELS: Record<
  UpdateTaskScheduleRunRequest["action"],
  string
> = { skip: "skipped", move: "moved", restore: "restored" };

/**
 * The row an action leaves behind. Only an upcoming Run that has not
 * created its Task changes: a planned one can be skipped or moved, a
 * skipped one moved (planned again at that time: the Calendar's Undo), and
 * a skipped or moved one restored. A skip keeps the Run's time, a move
 * keeps the rule's time in `originalScheduledAt`, and a restore puts the
 * Run back at the rule's time. The time it ends up at must be in the
 * future and inside the projection horizon.
 */
function runAfterAction(
  run: TaskScheduleRun,
  input: UpdateTaskScheduleRunRequest,
  now: Date,
): { state: TaskScheduleRunState; effectiveScheduledAt: Date } {
  const changeable =
    input.action === "restore"
      ? isRunException(run)
      : run.state === TaskScheduleRunState.PLANNED ||
        (input.action === "move" && run.state === TaskScheduleRunState.SKIPPED);
  if (
    !changeable ||
    run.releasedTaskId !== null ||
    run.effectiveScheduledAt <= now
  ) {
    throw conflict(
      `This Run cannot be ${RUN_ACTION_LABELS[input.action]} from its current state`,
      { kind: CORE_API_ERROR_KINDS.SCHEDULE_RUN_STATE_CONFLICT },
    );
  }

  const target =
    input.action === "skip"
      ? run.effectiveScheduledAt
      : input.action === "move"
        ? new Date(input.scheduledAt)
        : run.originalScheduledAt;
  if (
    !target ||
    target <= now ||
    target.getTime() >= now.getTime() + RUN_HORIZON_MS
  ) {
    throw unprocessableEntity(
      "The Run's time must be in the future and inside the projection horizon",
      { kind: CORE_API_ERROR_KINDS.SCHEDULE_RUN_TARGET_INVALID },
    );
  }
  return {
    state:
      input.action === "skip"
        ? TaskScheduleRunState.SKIPPED
        : TaskScheduleRunState.PLANNED,
    effectiveScheduledAt: target,
  };
}

/**
 * Skip, move, or restore one upcoming Run (ADR 0041). The exception is
 * recorded on the Run row, with who made it; the rule stays as it is.
 */
export async function changeTaskScheduleRun(
  vars: RouteVars,
  id: string,
  runId: string,
  input: UpdateTaskScheduleRunRequest,
): Promise<{ revision: number; run: TaskScheduleRun }> {
  const actor = await resolveScheduleActor(vars);

  return await prisma.$transaction(async (tx) => {
    const current = await findReadableSchedule(actor, id, tx);
    requireScheduleWriteAccess(actor, current);
    requireSeoMonitorOwner(actor, current);
    if (current.state !== TaskScheduleState.ACTIVE) {
      throwStateConflict(
        "Only the Runs of an Active Task Schedule can be changed",
      );
    }
    await requireOpenScheduleProjects(tx, current.workspaceId, [
      current.projectId,
    ]);
    if (current.revision !== input.expectedRevision) {
      throwRevisionConflict();
    }
    const run = await tx.taskScheduleRun.findFirst({
      where: { id: runId, scheduleId: id },
    });
    if (!run) {
      throw notFound("Run not found");
    }

    const now = new Date();
    const next = runAfterAction(run, input, now);
    // Run first, then schedule: the release locks them in the same
    // order. Claiming the schedule by its release count as well makes a
    // release that committed since the read a conflict, so the plan below
    // never counts against a stale count.
    const { count } = await tx.taskScheduleRun.updateMany({
      where: {
        id: runId,
        state: run.state,
        releasedTaskId: null,
      },
      data: { ...next, ...actorColumns(actor) },
    });
    if (count !== 1) {
      throw conflict("This Run changed since it was read", {
        kind: CORE_API_ERROR_KINDS.SCHEDULE_RUN_STATE_CONFLICT,
      });
    }
    const { count: claimed } = await tx.taskSchedule.updateMany({
      where: {
        id,
        state: TaskScheduleState.ACTIVE,
        revision: input.expectedRevision,
        releasedCount: current.releasedCount,
      },
      data: { revision: { increment: 1 } },
    });
    if (claimed !== 1) {
      throw conflict("Task Schedule changed since it was read", {
        kind: CORE_API_ERROR_KINDS.CONCURRENCY_CONFLICT,
      });
    }

    await trimPlannedTaskScheduleRuns(tx, current, runId);
    // With its last Run skipped, the schedule still wakes then, so the
    // release Ends it on time and the skip can be restored until then.
    await tx.taskSchedule.update({
      where: { id },
      data: {
        nextRunAt:
          (await projectTaskScheduleRuns(tx, current, now)) ??
          next.effectiveScheduledAt,
      },
    });
    return {
      revision: input.expectedRevision + 1,
      run: await tx.taskScheduleRun.findUniqueOrThrow({
        where: { id: runId },
      }),
    };
  });
}

/**
 * Run now (ADR 0047) on an Active or Paused schedule: one extra Run, released
 * at once. The rule, its planned Runs, and `nextRunAt` stay as they are.
 * Revision-checked, so a repeated submit creates one Task.
 */
export async function runTaskScheduleNow(
  vars: RouteVars,
  id: string,
  input: CreateTaskScheduleRunRequest,
  origin: "interactive" | "cmo-subscription" = "interactive",
): Promise<{ revision: number; run: TaskScheduleRun }> {
  const { expectedRevision } = input;
  const actor = await resolveScheduleActor(vars);
  const readCurrent = async (tx: Prisma.TransactionClient) => {
    const current = await findReadableSchedule(actor, id, tx);
    requireScheduleWriteAccess(actor, current);
    requireSeoMonitorOwner(actor, current);
    if (current.state === TaskScheduleState.ENDED) {
      throwStateConflict("An Ended Task Schedule cannot run");
    }
    if (current.revision !== expectedRevision) {
      throwRevisionConflict();
    }
    return current;
  };
  const before = await readCurrent(prisma);
  const approval = await approveManualSeoRun(before, input, origin);
  const { run, task } = await prisma.$transaction(async (tx) => {
    const current = await readCurrent(tx);
    if (
      current.description !== before.description ||
      current.projectId !== before.projectId ||
      current.organizationId !== before.organizationId
    )
      throwRevisionConflict();
    await requireOpenScheduleProjects(tx, current.workspaceId, [
      current.projectId,
    ]);
    // Claimed first, so a concurrent edit or a second submit fails before any
    // Task. Every change bumps the revision, so a lost claim is a stale one.
    const { count } = await tx.taskSchedule.updateMany({
      where: { id, state: current.state, revision: expectedRevision },
      data: { revision: { increment: 1 } },
    });
    if (count !== 1) {
      throwRevisionConflict();
    }
    try {
      return await releaseManualTaskScheduleRun(
        tx,
        current,
        new Date(),
        actorColumns(actor),
        approval,
      );
    } catch (error) {
      // The Run's time fell on a rule time to the millisecond.
      if (isPrismaUniqueViolation(error)) {
        throw conflict("Another Run holds this time; try again", {
          kind: CORE_API_ERROR_KINDS.CONCURRENCY_CONFLICT,
        });
      }
      throw error;
    }
  });
  await announceReleasedTasks([task]);
  return { revision: expectedRevision + 1, run };
}

/**
 * Tasks the schedule created stay; the database sets their `scheduleId` to
 * null (ADR 0041). A schedule without an Owner is deleted only by an Organization
 * owner or admin (ADR 0057).
 */
export async function deleteTaskSchedule(
  vars: RouteVars | ScheduleActor,
  id: string,
): Promise<void> {
  const actor = await scheduleActorOf(vars);
  await prisma.$transaction(async (tx) => {
    const current = await findReadableSchedule(actor, id, tx);
    requireScheduleWriteAccess(actor, current);
    await requireRightOnWorkWithoutOwner(actor.userId, current, "manage", tx);
    await requireOpenScheduleProjects(tx, current.workspaceId, [
      current.projectId,
    ]);
    await tx.taskSchedule.delete({ where: { id } });
  });
}
