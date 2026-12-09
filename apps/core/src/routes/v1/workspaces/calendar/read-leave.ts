import type { CompanyLeaveKind } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";

import {
  toLocalDateKey,
  zonedDateTimeLocalToUtc,
} from "@/helpers/task-schedule";
import prisma from "@/lib/db/prisma";
import { companyLeaveCalendarItemSchema } from "@/schemas/workspace-calendar.schema";
import { managesCompany } from "@/services/company.service";

import {
  type CalendarEntry,
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  pageInMemory,
} from "./read-shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;

interface CompanyLeaveRow {
  id: string;
  personId: string;
  startsOn: Date;
  endsOn: Date;
  kind: CompanyLeaveKind;
  personName: string;
  userId: string | null;
  accountId: string | null;
  accountName: string | null;
  accountImage: string | null;
}

/**
 * Leave from the Company tab, one all-day entry per day away: everyone's for
 * the organization's owner and admins; for a member, teammates' who are
 * still members, with their account name and dates only (the kind stays null
 * unless it is their own).
 * Each day sits at its start in the caller's time zone.
 */
export const readLeave: CalendarReader = async (ctx) => {
  const { workspaceId, userId, query, options } = ctx;
  const timeZone = query.timeZone ?? "UTC";
  const firstDay = toLocalDateKey(query.from, timeZone);
  const lastDay = toLocalDateKey(new Date(query.to.getTime() - 1), timeZone);
  const manage =
    options.viewerManagesCompany ?? (await managesCompany(workspaceId, userId));
  // Still a member: someone who left the organization keeps no dates.
  const memberVisibility = manage
    ? PrismaRaw.empty
    : PrismaRaw.sql`
      AND EXISTS (
        SELECT 1
        FROM ${sharedTable("member")} m
        JOIN ${sharedTable("workspace")} w ON w."organizationId" = m."organizationId"
        WHERE m."userId" = cp."userId"
          AND w.id = ${workspaceId}::uuid
      )
    `;
  const rows = await prisma.$queryRaw<CompanyLeaveRow[]>`
    SELECT
      cl.id,
      cl."personId",
      cl."startsOn",
      cl."endsOn",
      cl.kind::text AS kind,
      cp.name AS "personName",
      cp."userId",
      u.id AS "accountId",
      u.name AS "accountName",
      u.image AS "accountImage"
    FROM ${sharedTable("company_leave")} cl
    JOIN ${sharedTable("company_people")} cp ON cp.id = cl."personId"
    LEFT JOIN ${sharedTable("user")} u ON u.id = cp."userId"
    WHERE cl."workspaceId" = ${workspaceId}::uuid
      AND cl."startsOn" <= ${lastDay}::date
      AND cl."endsOn" >= ${firstDay}::date
      ${memberVisibility}
  `;
  const entries: CalendarEntry[] = [];
  for (const row of rows) {
    const from = row.startsOn.toISOString().slice(0, 10);
    const to = row.endsOn.toISOString().slice(0, 10);
    const start = Math.max(
      row.startsOn.getTime(),
      new Date(firstDay).getTime(),
    );
    const end = Math.min(row.endsOn.getTime(), new Date(lastDay).getTime());
    const account = row.accountId
      ? {
          id: row.accountId,
          name: row.accountName ?? "",
          image: row.accountImage,
        }
      : null;
    for (let day = start; day <= end; day += DAY_MS) {
      const date = new Date(day).toISOString().slice(0, 10);
      const scheduledAt = zonedDateTimeLocalToUtc(`${date}T00:00`, timeZone);
      if (!scheduledAt) continue;
      entries.push(
        companyLeaveCalendarItemSchema.parse({
          kind: "companyLeave",
          id: `leave:${row.id}:${date}`,
          scheduledAt: scheduledAt.toISOString(),
          leaveId: row.id,
          personId: row.personId,
          // A member sees a teammate's account name, not the Company record.
          personName: manage
            ? row.personName
            : (account?.name ?? row.personName),
          userId: row.userId,
          leaveKind: manage || row.userId === userId ? row.kind : null,
          date,
          from,
          to,
          allDay: true,
          ...calendarEntrySource({ workspaceId, projectId: null }),
          person: calendarPerson(account),
        }),
      );
    }
  }
  return pageInMemory(entries, ctx);
};
