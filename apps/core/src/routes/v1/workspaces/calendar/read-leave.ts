import {
  toLocalDateKey,
  zonedDateTimeLocalToUtc,
} from "@/helpers/task-schedule";
import prisma from "@/lib/db/prisma";
import { companyLeaveCalendarItemSchema } from "@/schemas/workspace-calendar.schema";
import { leaveVisibleToUserWhere } from "@/services/company.service";

import {
  type CalendarEntry,
  type CalendarReader,
  calendarEntrySource,
  pageInMemory,
} from "./read-shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Leave from the Company tab, one all-day entry per day away, for the people
 * the caller may see there: everyone for the organization's owner and
 * admins, themselves for a member. Each day sits at its start in the
 * caller's time zone.
 */
export const readLeave: CalendarReader = async (ctx) => {
  const { workspaceId, userId, query } = ctx;
  const timeZone = query.timeZone ?? "UTC";
  const firstDay = toLocalDateKey(query.from, timeZone);
  const lastDay = toLocalDateKey(new Date(query.to.getTime() - 1), timeZone);
  const rows = await prisma.companyLeave.findMany({
    where: {
      ...leaveVisibleToUserWhere(workspaceId, userId),
      startsOn: { lte: new Date(lastDay) },
      endsOn: { gte: new Date(firstDay) },
    },
    include: { person: { select: { name: true, userId: true } } },
  });
  const entries: CalendarEntry[] = [];
  for (const row of rows) {
    const from = row.startsOn.toISOString().slice(0, 10);
    const to = row.endsOn.toISOString().slice(0, 10);
    const start = Math.max(
      row.startsOn.getTime(),
      new Date(firstDay).getTime(),
    );
    const end = Math.min(row.endsOn.getTime(), new Date(lastDay).getTime());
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
          personName: row.person.name,
          userId: row.person.userId,
          leaveKind: row.kind,
          date,
          from,
          to,
          allDay: true,
          ...calendarEntrySource({ workspaceId, projectId: null }),
        }),
      );
    }
  }
  return pageInMemory(entries, ctx);
};
