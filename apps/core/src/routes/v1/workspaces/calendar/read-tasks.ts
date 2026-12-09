import { z } from "@hono/zod-openapi";
import {
  CalendarSourceType,
  type Prisma,
  TaskScheduleRunState,
  TaskScheduleState,
  TaskStatus,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";

import { getCalendarSourceId } from "@/helpers/calendar-source";
import prisma from "@/lib/db/prisma";
import { workspaceCalendarItemSchema } from "@/schemas/workspace-calendar.schema";
import {
  canWriteTaskSchedule,
  taskScheduleVisibilityWhere,
} from "@/services/task-schedule-read.service";
import {
  type CalendarCursor,
  type CalendarReader,
  calendarPerson,
  compareEntries,
  layerPage,
  readWithCalendarTotal,
  type WorkspaceCalendarReadOptions,
} from "./read-shared.js";
import { readTaskDays } from "./read-task-days.js";

interface RunAtTaskSqlRow {
  id: string;
  name: string;
  ownerId: string | null;
  status: TaskStatus;
  assigneeId: string | null;
  assigneeUserId: string | null;
  runAt: Date | null;
  workspaceId: string;
  projectId: string | null;
  ownerAccountId: string | null;
  ownerName: string | null;
  ownerImage: string | null;
  assigneeAccountId: string | null;
  assigneeName: string | null;
  assigneeImage: string | null;
}

/** Run ids are UUID columns; only a UUID can break a tie among Runs. */
function hasUuidId(cursor: CalendarCursor): boolean {
  return z.uuid().safeParse(cursor.id).success;
}

/** Run at Tasks have a Project or the workspace as source. */
function getRunAtTaskSourceFilter(
  workspaceId: string,
  options: WorkspaceCalendarReadOptions,
): Prisma.TaskWhereInput | null {
  if (options.projectId) {
    return { projectId: options.projectId };
  }
  if (!options.sourceId) {
    return {};
  }
  return options.sourceId === `workspace:${workspaceId}`
    ? { projectId: null }
    : null;
}

/**
 * The Calendar shows Task Schedule Runs (ADR 0041): planned ones, at their
 * moved time when moved, and released ones through the Task they created.
 * Skipped Runs are left out; planned Runs of a Paused schedule too, since
 * they do not run until it resumes. Queued Tasks show at their Run at.
 */
export const readTasks: CalendarReader = async (ctx) => {
  const { workspaceId, userId, query, options } = ctx;
  const { cursor, from, to } = query;
  const maxCandidates = query.limit + 1;
  const sourceFilter: Prisma.TaskScheduleRunWhereInput = options.sourceId
    ? { sourceType: CalendarSourceType.WORKSPACE }
    : {};
  const assigneeFilter = {
    ...(query.scope === "owned" ? { ownerId: userId } : {}),
    ...(query.assigneeId ? { assigneeId: query.assigneeId } : {}),
    ...(query.assigneeUserId ? { assigneeUserId: query.assigneeUserId } : {}),
  };
  const hasAssigneeFilter = Object.keys(assigneeFilter).length > 0;
  const scheduleReader = options.access?.scheduleReader;
  const scheduleFilters: Prisma.TaskScheduleWhereInput[] = [
    { state: TaskScheduleState.ACTIVE },
    ...(scheduleReader ? [taskScheduleVisibilityWhere(scheduleReader)] : []),
    ...(hasAssigneeFilter ? [assigneeFilter] : []),
  ];
  const taskFilters: Prisma.TaskWhereInput[] = [
    { archivedAt: null },
    ...(options.access ? [options.access.task] : []),
    ...(hasAssigneeFilter || query.status
      ? [
          {
            ...assigneeFilter,
            ...(query.status ? { status: query.status } : {}),
          },
        ]
      : []),
  ];
  // A planned Run has no Task yet, so it has no status to match.
  const showsPlannedRuns = !query.status && scheduleReader !== null;
  const runVisibility: Prisma.TaskScheduleRunWhereInput = {
    OR: [
      ...(!showsPlannedRuns
        ? []
        : [
            {
              state: TaskScheduleRunState.PLANNED,
              schedule: { is: { AND: scheduleFilters } },
            },
          ]),
      {
        state: TaskScheduleRunState.RELEASED,
        releasedTask: { is: { AND: taskFilters } },
      },
    ],
  };
  const cursorFilter: Prisma.TaskScheduleRunWhereInput | null = cursor
    ? {
        OR: [
          { effectiveScheduledAt: { gt: new Date(cursor.scheduledAt) } },
          ...(hasUuidId(cursor)
            ? [
                {
                  effectiveScheduledAt: new Date(cursor.scheduledAt),
                  id: { gt: cursor.id },
                },
              ]
            : []),
        ],
      }
    : null;
  const baseWhere: Prisma.TaskScheduleRunWhereInput = {
    sourceWorkspaceId: workspaceId,
    ...sourceFilter,
    ...(options.projectId
      ? {
          sourceProjectId: options.projectId,
          sourceType: CalendarSourceType.PROJECT,
        }
      : {}),
    state: {
      in: [TaskScheduleRunState.PLANNED, TaskScheduleRunState.RELEASED],
    },
    effectiveScheduledAt: { gte: from, lt: to },
    AND: [runVisibility],
  };
  const runAtSourceFilter = getRunAtTaskSourceFilter(workspaceId, options);
  const runAtTaskWhere: Prisma.TaskWhereInput | null =
    runAtSourceFilter && (!query.status || query.status === TaskStatus.QUEUED)
      ? {
          workspaceId,
          status: TaskStatus.QUEUED,
          runAt: { gte: from, lt: to },
          ...runAtSourceFilter,
          AND: taskFilters,
        }
      : null;
  const runAtSourceSql = options.projectId
    ? PrismaRaw.sql`AND t."projectId" = ${options.projectId}::uuid`
    : options.sourceId === `workspace:${workspaceId}`
      ? PrismaRaw.sql`AND t."projectId" IS NULL`
      : PrismaRaw.empty;
  const runAtAssigneeSql = PrismaRaw.sql`
    ${query.scope === "owned" ? PrismaRaw.sql`AND t."ownerId" = ${userId}` : PrismaRaw.empty}
    ${query.assigneeId ? PrismaRaw.sql`AND t."assigneeId" = ${query.assigneeId}` : PrismaRaw.empty}
    ${query.assigneeUserId ? PrismaRaw.sql`AND t."assigneeUserId" = ${query.assigneeUserId}` : PrismaRaw.empty}
  `;
  const runAtCursorSql = cursor
    ? PrismaRaw.sql`AND (t."runAt", t.id) > ((${cursor.scheduledAt}::timestamptz AT TIME ZONE 'UTC'), ${cursor.id})`
    : PrismaRaw.empty;
  const runAtTasksRead: Promise<RunAtTaskSqlRow[]> | RunAtTaskSqlRow[] =
    runAtTaskWhere
      ? prisma.$queryRaw<RunAtTaskSqlRow[]>`
          SELECT
            t.id,
            t.name,
            t."ownerId",
            t.status::text AS status,
            t."assigneeId",
            t."assigneeUserId",
            t."runAt",
            t."workspaceId",
            t."projectId",
            ou.id AS "ownerAccountId",
            ou.name AS "ownerName",
            ou.image AS "ownerImage",
            au.id AS "assigneeAccountId",
            au.name AS "assigneeName",
            au.image AS "assigneeImage"
          FROM ${sharedTable("task")} t
          LEFT JOIN ${sharedTable("user")} ou ON ou.id = t."ownerId"
          LEFT JOIN ${sharedTable("user")} au ON au.id = t."assigneeUserId"
          WHERE t."workspaceId" = ${workspaceId}::uuid
            AND t.status = 'QUEUED'::${sharedType("TaskStatus")}
            AND t."archivedAt" IS NULL
            AND t."runAt" >= (${from.toISOString()}::timestamptz AT TIME ZONE 'UTC')
            AND t."runAt" < (${to.toISOString()}::timestamptz AT TIME ZONE 'UTC')
            ${runAtSourceSql}
            ${options.access?.taskSql ?? PrismaRaw.empty}
            ${runAtAssigneeSql}
            ${runAtCursorSql}
          ORDER BY t."runAt" ASC, t.id ASC
          LIMIT ${maxCandidates}
        `
      : [];
  const [[runs, runTotal, foldedCounts], [runAtTasks, runAtTotal]] =
    await Promise.all([
      query.collapse === "day"
        ? readTaskDays(ctx).then(
            (folded) => [folded.runs, folded.total, folded.counts] as const,
          )
        : readWithCalendarTotal(
            prisma.taskScheduleRun.findMany({
              where: cursorFilter
                ? { ...baseWhere, AND: [runVisibility, cursorFilter] }
                : baseWhere,
              take: maxCandidates,
              orderBy: [{ effectiveScheduledAt: "asc" }, { id: "asc" }],
              select: {
                id: true,
                originalScheduledAt: true,
                effectiveScheduledAt: true,
                state: true,
                sourceWorkspaceId: true,
                sourceType: true,
                sourceProjectId: true,
                schedule: {
                  select: {
                    id: true,
                    name: true,
                    ownerId: true,
                    visibility: true,
                    state: true,
                    revision: true,
                    creatorCoworkerId: true,
                    assigneeId: true,
                    assigneeUserId: true,
                    assignee: { select: { vendorId: true } },
                    owner: { select: { id: true, name: true, image: true } },
                  },
                },
                releasedTask: {
                  select: {
                    id: true,
                    name: true,
                    ownerId: true,
                    status: true,
                    assigneeId: true,
                    assigneeUserId: true,
                    owner: { select: { id: true, name: true, image: true } },
                    assigneeUser: {
                      select: { id: true, name: true, image: true },
                    },
                  },
                },
              },
            }),
            () => prisma.taskScheduleRun.count({ where: baseWhere }),
            ctx,
          ).then(
            ([loadedRuns, total]) => [loadedRuns, total, undefined] as const,
          ),
      readWithCalendarTotal(
        runAtTasksRead,
        () =>
          runAtTaskWhere ? prisma.task.count({ where: runAtTaskWhere }) : 0,
        ctx,
      ),
    ]);

  const now = new Date();
  const runItems = runs.flatMap(({ schedule, releasedTask, ...run }) => {
    if (!schedule) {
      return [];
    }
    const task =
      run.state === TaskScheduleRunState.RELEASED ? releasedTask : null;
    const blueprint = task ?? schedule;
    return [
      workspaceCalendarItemSchema.parse({
        id: run.id,
        kind: "RUN",
        automation: true,
        scheduleId: schedule.id,
        scheduleRevision: schedule.revision,
        // The same Runs PATCH /runs/{runId} accepts from this caller.
        canChangeRun:
          run.state === TaskScheduleRunState.PLANNED &&
          schedule.state === TaskScheduleState.ACTIVE &&
          run.effectiveScheduledAt > now &&
          scheduleReader != null &&
          canWriteTaskSchedule(scheduleReader, schedule),
        taskId: task?.id ?? null,
        taskName: blueprint.name,
        taskStatus: task?.status ?? null,
        taskAssigneeId: blueprint.assigneeId,
        taskAssigneeUserId: blueprint.assigneeUserId,
        taskOwnerId: blueprint.ownerId,
        scheduledAt: run.effectiveScheduledAt.toISOString(),
        originalScheduledAt: run.originalScheduledAt?.toISOString() ?? null,
        state: run.state,
        count: foldedCounts?.get(run.id),
        sourceId: getCalendarSourceId(run),
        sourceWorkspaceId: run.sourceWorkspaceId,
        sourceType: run.sourceType,
        sourceProjectId: run.sourceProjectId,
        // The member the Task is for, else whoever owns the schedule.
        person: calendarPerson(task?.assigneeUser ?? blueprint.owner),
      }),
    ];
  });
  const runAtItems = runAtTasks.flatMap(
    ({
      runAt,
      ownerAccountId,
      ownerName,
      ownerImage,
      assigneeAccountId,
      assigneeName,
      assigneeImage,
      ...task
    }) => {
      if (!runAt) {
        return [];
      }
      const owner = ownerAccountId
        ? { id: ownerAccountId, name: ownerName ?? "", image: ownerImage }
        : null;
      const assigneeUser = assigneeAccountId
        ? {
            id: assigneeAccountId,
            name: assigneeName ?? "",
            image: assigneeImage,
          }
        : null;
      const source = {
        sourceWorkspaceId: task.workspaceId,
        sourceType: task.projectId
          ? CalendarSourceType.PROJECT
          : CalendarSourceType.WORKSPACE,
        sourceProjectId: task.projectId,
      };
      return [
        workspaceCalendarItemSchema.parse({
          id: task.id,
          kind: "RUN_AT",
          scheduleId: null,
          scheduleRevision: null,
          canChangeRun: false,
          taskId: task.id,
          taskName: task.name,
          taskStatus: task.status,
          taskAssigneeId: task.assigneeId,
          taskAssigneeUserId: task.assigneeUserId,
          taskOwnerId: task.ownerId,
          scheduledAt: runAt.toISOString(),
          originalScheduledAt: null,
          state: TaskScheduleRunState.PLANNED,
          sourceId: getCalendarSourceId(source),
          ...source,
          person: calendarPerson(assigneeUser ?? owner),
        }),
      ];
    },
  );

  return layerPage(
    [...runItems, ...runAtItems].sort(compareEntries),
    query.limit,
    runTotal + runAtTotal,
  );
};
