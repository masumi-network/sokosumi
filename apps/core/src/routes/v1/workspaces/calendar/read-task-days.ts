import { z } from "@hono/zod-openapi";
import type {
  CalendarSourceType,
  TaskScheduleRunState,
  TaskScheduleState,
  TaskStatus,
  TaskVisibility,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";

import {
  buildCoworkerVendorFamilySql,
  buildHumanTaskVisibilitySql,
} from "@/helpers/task-visibility";
import prisma from "@/lib/db/prisma";

import {
  type CalendarDay,
  calendarDayStart,
  calendarDays,
  calendarTimeZone,
} from "./read-days.js";
import type { CalendarCursor, CalendarReadContext } from "./read-shared.js";

function after(position: CalendarCursor | null | undefined) {
  if (!position) return PrismaRaw.empty;
  const at = PrismaRaw.sql`(${position.scheduledAt}::timestamptz AT TIME ZONE 'UTC')`;
  if (z.uuid().safeParse(position.id).success) {
    return PrismaRaw.sql`AND (r."effectiveScheduledAt", r.id) > (${at}, ${position.id}::uuid)`;
  }
  return PrismaRaw.sql`AND r."effectiveScheduledAt" > ${at}`;
}

export interface HydratedFoldedRun {
  id: string;
  count: number;
  originalScheduledAt: Date;
  effectiveScheduledAt: Date;
  state: TaskScheduleRunState;
  sourceWorkspaceId: string;
  sourceType: CalendarSourceType;
  sourceProjectId: string | null;
  schedule: {
    id: string;
    name: string;
    ownerId: string | null;
    visibility: TaskVisibility;
    state: TaskScheduleState;
    revision: number;
    creatorCoworkerId: string | null;
    assigneeId: string | null;
    assigneeUserId: string | null;
    assignee: { vendorId: string } | null;
    owner: { id: string; name: string; image: string | null } | null;
  } | null;
  releasedTask: {
    id: string;
    name: string;
    ownerId: string | null;
    status: TaskStatus;
    assigneeId: string | null;
    assigneeUserId: string | null;
    owner: { id: string; name: string; image: string | null } | null;
    assigneeUser: { id: string; name: string; image: string | null } | null;
  } | null;
}

interface FoldedRunSqlRow {
  id: string | null;
  count: number | null;
  total: number;
  originalScheduledAt: Date | null;
  effectiveScheduledAt: Date | null;
  state: TaskScheduleRunState | null;
  sourceWorkspaceId: string | null;
  sourceType: CalendarSourceType | null;
  sourceProjectId: string | null;
  scheduleId: string | null;
  scheduleName: string | null;
  scheduleOwnerId: string | null;
  scheduleVisibility: TaskVisibility | null;
  scheduleState: TaskScheduleState | null;
  scheduleRevision: number | null;
  scheduleCreatorCoworkerId: string | null;
  scheduleAssigneeId: string | null;
  scheduleAssigneeUserId: string | null;
  scheduleAssigneeVendorId: string | null;
  scheduleOwnerAccountId: string | null;
  scheduleOwnerName: string | null;
  scheduleOwnerImage: string | null;
  releasedTaskId: string | null;
  releasedTaskName: string | null;
  releasedTaskOwnerId: string | null;
  releasedTaskStatus: TaskStatus | null;
  releasedTaskAssigneeId: string | null;
  releasedTaskAssigneeUserId: string | null;
  releasedTaskOwnerAccountId: string | null;
  releasedTaskOwnerName: string | null;
  releasedTaskOwnerImage: string | null;
  releasedTaskAssigneeAccountId: string | null;
  releasedTaskAssigneeName: string | null;
  releasedTaskAssigneeImage: string | null;
}

function hydrateFoldedRun(row: FoldedRunSqlRow): HydratedFoldedRun | null {
  if (
    !row.id ||
    row.count === null ||
    !row.originalScheduledAt ||
    !row.effectiveScheduledAt ||
    !row.state ||
    !row.sourceWorkspaceId ||
    !row.sourceType
  ) {
    return null;
  }
  return {
    id: row.id,
    count: row.count,
    originalScheduledAt: row.originalScheduledAt,
    effectiveScheduledAt: row.effectiveScheduledAt,
    state: row.state,
    sourceWorkspaceId: row.sourceWorkspaceId,
    sourceType: row.sourceType,
    sourceProjectId: row.sourceProjectId,
    schedule:
      row.scheduleId &&
      row.scheduleName !== null &&
      row.scheduleVisibility &&
      row.scheduleState &&
      row.scheduleRevision !== null
        ? {
            id: row.scheduleId,
            name: row.scheduleName,
            ownerId: row.scheduleOwnerId,
            visibility: row.scheduleVisibility,
            state: row.scheduleState,
            revision: row.scheduleRevision,
            creatorCoworkerId: row.scheduleCreatorCoworkerId,
            assigneeId: row.scheduleAssigneeId,
            assigneeUserId: row.scheduleAssigneeUserId,
            assignee: row.scheduleAssigneeVendorId
              ? { vendorId: row.scheduleAssigneeVendorId }
              : null,
            owner: row.scheduleOwnerAccountId
              ? {
                  id: row.scheduleOwnerAccountId,
                  name: row.scheduleOwnerName ?? "",
                  image: row.scheduleOwnerImage,
                }
              : null,
          }
        : null,
    releasedTask:
      row.releasedTaskId &&
      row.releasedTaskName !== null &&
      row.releasedTaskStatus
        ? {
            id: row.releasedTaskId,
            name: row.releasedTaskName,
            ownerId: row.releasedTaskOwnerId,
            status: row.releasedTaskStatus,
            assigneeId: row.releasedTaskAssigneeId,
            assigneeUserId: row.releasedTaskAssigneeUserId,
            owner: row.releasedTaskOwnerAccountId
              ? {
                  id: row.releasedTaskOwnerAccountId,
                  name: row.releasedTaskOwnerName ?? "",
                  image: row.releasedTaskOwnerImage,
                }
              : null,
            assigneeUser: row.releasedTaskAssigneeAccountId
              ? {
                  id: row.releasedTaskAssigneeAccountId,
                  name: row.releasedTaskAssigneeName ?? "",
                  image: row.releasedTaskAssigneeImage,
                }
              : null,
          }
        : null,
  };
}

export async function readTaskDays(ctx: CalendarReadContext) {
  const { workspaceId, userId, query, options } = ctx;
  const timeZone = calendarTimeZone(query.timeZone);
  const countTotal = ctx.countTotal !== false;
  const cursorAt = query.cursor && new Date(query.cursor.scheduledAt);
  const dayStart = cursorAt && calendarDayStart(cursorAt, timeZone);
  const lower =
    !countTotal && dayStart && dayStart > query.from ? dayStart : query.from;
  // Use the same timezone rules as the other adapters, including Intl aliases
  // and fixed offsets which PostgreSQL interprets differently in AT TIME ZONE.
  const days = [...calendarDays(lower, query.to, timeZone)];
  const source = options.projectId
    ? PrismaRaw.sql`AND r."sourceProjectId" = ${options.projectId}::uuid AND r."sourceType" = 'PROJECT'`
    : options.sourceId
      ? PrismaRaw.sql`AND r."sourceType" = 'WORKSPACE'`
      : PrismaRaw.empty;
  const assignee = PrismaRaw.sql`
    ${query.scope === "owned" ? PrismaRaw.sql`AND t."ownerId" = ${userId}` : PrismaRaw.empty}
    ${query.assigneeId ? PrismaRaw.sql`AND t."assigneeId" = ${query.assigneeId}` : PrismaRaw.empty}
    ${query.assigneeUserId ? PrismaRaw.sql`AND t."assigneeUserId" = ${query.assigneeUserId}` : PrismaRaw.empty}
  `;
  const reader = options.access?.scheduleReader;
  const scheduleVisibility = reader
    ? buildHumanTaskVisibilitySql(reader.userId)
    : PrismaRaw.empty;
  const vendorVisibility =
    reader?.kind === "coworker"
      ? PrismaRaw.sql`AND (t.visibility = 'PUBLIC' OR ${buildCoworkerVendorFamilySql(reader.coworkerId, reader.vendorId)})`
      : PrismaRaw.empty;
  const planned =
    query.status || reader === null
      ? PrismaRaw.empty
      : PrismaRaw.sql`
    OR (r.state = 'PLANNED' AND EXISTS (
      SELECT 1 FROM ${sharedTable("task_schedule")} t
      WHERE t.id = r."scheduleId" AND t.state = 'ACTIVE'
      ${scheduleVisibility} ${vendorVisibility} ${assignee}
    ))
  `;
  const status = query.status
    ? PrismaRaw.sql`AND t.status = ${query.status}::${sharedType("TaskStatus")}`
    : PrismaRaw.empty;
  const total = countTotal
    ? PrismaRaw.sql`
    SELECT COUNT(*)::int AS total
    FROM (SELECT DISTINCT "scheduleId", date FROM visible) groups
  `
    : PrismaRaw.sql`SELECT 0 AS total`;
  function readWindows(windows: readonly CalendarDay[], limit: number) {
    const firstWindow = windows[0];
    const lastWindow = windows[windows.length - 1];
    if (!firstWindow || !lastWindow) {
      return Promise.resolve([] as FoldedRunSqlRow[]);
    }
    const windowFromIso = firstWindow.from.toISOString();
    const windowToIso = lastWindow.to.toISOString();
    return prisma.$queryRaw<FoldedRunSqlRow[]>`
    WITH visible AS (
      SELECT r.id, r."scheduleId", r."effectiveScheduledAt", d.date
      FROM jsonb_to_recordset(${JSON.stringify(windows)}::jsonb) d(date text, "from" timestamptz, "to" timestamptz)
      JOIN ${sharedTable("task_schedule_run")} r
        ON r."effectiveScheduledAt" >= (d."from" AT TIME ZONE 'UTC')
        AND r."effectiveScheduledAt" < (d."to" AT TIME ZONE 'UTC')
      WHERE r."sourceWorkspaceId" = ${workspaceId}::uuid
        AND r."effectiveScheduledAt" >= (${windowFromIso}::timestamptz AT TIME ZONE 'UTC')
        AND r."effectiveScheduledAt" < (${windowToIso}::timestamptz AT TIME ZONE 'UTC')
      ${source}
      AND (
        (r.state = 'RELEASED' AND EXISTS (
          SELECT 1 FROM ${sharedTable("task")} t
          WHERE t.id = r."releasedTaskId"
            AND t."workspaceId" = ${workspaceId}::uuid
            AND t."archivedAt" IS NULL
          ${options.access?.taskSql ?? PrismaRaw.empty} ${assignee} ${status}
        ))
        ${planned}
      )
    ), first_runs AS (
      SELECT DISTINCT ON (r."scheduleId", r.date)
        r.id, r."effectiveScheduledAt",
        COUNT(*) OVER (PARTITION BY r."scheduleId", r.date)::int AS count
      FROM visible r
      ORDER BY r."scheduleId", r.date, r."effectiveScheduledAt", r.id
    ), page AS (
      SELECT id, "effectiveScheduledAt", count FROM first_runs r
      WHERE TRUE ${after(query.cursor)}
      ORDER BY "effectiveScheduledAt", id LIMIT ${limit}
    )
    SELECT
      page.id,
      page.count,
      totals.total,
      run."originalScheduledAt",
      run."effectiveScheduledAt",
      run.state::text AS state,
      run."sourceWorkspaceId",
      run."sourceType"::text AS "sourceType",
      run."sourceProjectId",
      s.id AS "scheduleId",
      s.name AS "scheduleName",
      s."ownerId" AS "scheduleOwnerId",
      s.visibility::text AS "scheduleVisibility",
      s.state::text AS "scheduleState",
      s.revision AS "scheduleRevision",
      s."creatorCoworkerId" AS "scheduleCreatorCoworkerId",
      s."assigneeId" AS "scheduleAssigneeId",
      s."assigneeUserId" AS "scheduleAssigneeUserId",
      cw."vendorId" AS "scheduleAssigneeVendorId",
      su.id AS "scheduleOwnerAccountId",
      su.name AS "scheduleOwnerName",
      su.image AS "scheduleOwnerImage",
      rt.id AS "releasedTaskId",
      rt.name AS "releasedTaskName",
      rt."ownerId" AS "releasedTaskOwnerId",
      rt.status::text AS "releasedTaskStatus",
      rt."assigneeId" AS "releasedTaskAssigneeId",
      rt."assigneeUserId" AS "releasedTaskAssigneeUserId",
      rtu.id AS "releasedTaskOwnerAccountId",
      rtu.name AS "releasedTaskOwnerName",
      rtu.image AS "releasedTaskOwnerImage",
      rtau.id AS "releasedTaskAssigneeAccountId",
      rtau.name AS "releasedTaskAssigneeName",
      rtau.image AS "releasedTaskAssigneeImage"
    FROM (${total}) totals
    LEFT JOIN page ON TRUE
    LEFT JOIN ${sharedTable("task_schedule_run")} run ON run.id = page.id
    LEFT JOIN ${sharedTable("task_schedule")} s ON s.id = run."scheduleId"
    LEFT JOIN ${sharedTable("coworker")} cw ON cw.id = s."assigneeId"
    LEFT JOIN ${sharedTable("user")} su ON su.id = s."ownerId"
    LEFT JOIN ${sharedTable("task")} rt ON rt.id = run."releasedTaskId"
    LEFT JOIN ${sharedTable("user")} rtu ON rtu.id = rt."ownerId"
    LEFT JOIN ${sharedTable("user")} rtau ON rtau.id = rt."assigneeUserId"
    ORDER BY page."effectiveScheduledAt", page.id
    `;
  }

  const pageSize = query.limit + 1;
  const rows = countTotal ? await readWindows(days, pageSize) : [];
  if (!countTotal) {
    // Calendar dates can span multiple windows when the offset rolls back.
    const lastWindowByDate = new Map(
      days.map(({ date }, index) => [date, index]),
    );
    let batchSize = Math.max(7, pageSize);
    for (let start = 0; start < days.length && rows.length < pageSize; ) {
      let end = Math.min(start + batchSize, days.length);
      for (let index = start; index < end; index++) {
        end = Math.max(end, lastWindowByDate.get(days[index]!.date)! + 1);
      }
      const page = await readWindows(
        days.slice(start, end),
        pageSize - rows.length,
      );
      rows.push(...page.filter(({ id }) => id !== null));
      start = end;
      batchSize *= 2;
    }
  }
  const hydrated = rows.flatMap((row) => {
    const item = hydrateFoldedRun(row);
    return item ? [item] : [];
  });
  return {
    runs: hydrated,
    counts: new Map(hydrated.map((run) => [run.id, run.count])),
    total: rows[0]?.total ?? 0,
  };
}
