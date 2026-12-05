import { z } from "@hono/zod-openapi";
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

interface FoldedRunRow {
  id: string | null;
  count: number | null;
  total: number;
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
    return prisma.$queryRaw<FoldedRunRow[]>`
    WITH visible AS (
      SELECT r.id, r."scheduleId", r."effectiveScheduledAt", d.date
      FROM jsonb_to_recordset(${JSON.stringify(windows)}::jsonb) d(date text, "from" timestamptz, "to" timestamptz)
      JOIN ${sharedTable("task_schedule_run")} r
        ON r."effectiveScheduledAt" >= (d."from" AT TIME ZONE 'UTC')
        AND r."effectiveScheduledAt" < (d."to" AT TIME ZONE 'UTC')
      WHERE r."sourceWorkspaceId" = ${workspaceId}::uuid
      ${source}
      AND (
        (r.state = 'RELEASED' AND EXISTS (
          SELECT 1 FROM ${sharedTable("task")} t
          WHERE t.id = r."releasedTaskId" AND t."archivedAt" IS NULL
          ${options.access?.taskSql ?? PrismaRaw.empty} ${assignee} ${status}
        ))
        ${planned}
      )
    ), first_runs AS (
      SELECT DISTINCT ON (r."scheduleId", r.date)
        r.id, r."effectiveScheduledAt",
        COUNT(*) OVER (PARTITION BY r."scheduleId", r.date)::int AS count
      FROM visible r WHERE TRUE ${after(ctx.legacyFoldFrom)}
      ORDER BY r."scheduleId", r.date, r."effectiveScheduledAt", r.id
    ), page AS (
      SELECT id, "effectiveScheduledAt", count FROM first_runs r
      WHERE TRUE ${after(query.cursor)}
      ORDER BY "effectiveScheduledAt", id LIMIT ${limit}
    )
    SELECT page.id, page.count, totals.total
    FROM (${total}) totals LEFT JOIN page ON TRUE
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
  return {
    counts: new Map(
      rows.flatMap(({ id, count }) =>
        id && count !== null ? [[id, count]] : [],
      ),
    ),
    total: rows[0]?.total ?? 0,
  };
}
