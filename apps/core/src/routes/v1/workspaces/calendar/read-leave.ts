import {
  toLocalDateKey,
  zonedDateTimeLocalToUtc,
} from "@/helpers/task-schedule";
import prisma from "@/lib/db/prisma";
import { companyLeaveCalendarItemSchema } from "@/schemas/workspace-calendar.schema";
import { leaveVisibleWhere, managesCompany } from "@/services/company.service";

import {
  type CalendarEntry,
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  pageInMemory,
} from "./read-shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;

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
  const rows = await prisma.companyLeave.findMany({
    where: {
      ...leaveVisibleWhere(workspaceId, manage),
      startsOn: { lte: new Date(lastDay) },
      endsOn: { gte: new Date(firstDay) },
    },
    include: {
      person: {
        select: {
          name: true,
          userId: true,
          user: { select: { id: true, name: true, image: true } },
        },
      },
    },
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
          // A member sees a teammate's account name, not the Company record.
          personName: manage
            ? row.person.name
            : (row.person.user?.name ?? row.person.name),
          userId: row.person.userId,
          leaveKind: manage || row.person.userId === userId ? row.kind : null,
          date,
          from,
          to,
          allDay: true,
          ...calendarEntrySource({ workspaceId, projectId: null }),
          person: calendarPerson(row.person.user),
        }),
      );
    }
  }
  return pageInMemory(entries, ctx);
};
