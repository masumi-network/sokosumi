import { CalendarVisibility } from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";

import { forbidden } from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { escapeLikeText } from "@/helpers/query-params";
import prisma from "@/lib/db/prisma";
import {
  type ConnectedCalendarRef,
  type MeetingCalendarItem,
  meetingCalendarItemSchema,
  SOKOSUMI_CALENDAR_ID,
} from "@/schemas/workspace-calendar.schema";
import {
  type ConnectedCalendar,
  connectedCalendarEvents,
} from "@/services/connected-calendar-events";

import {
  type CalendarEntry,
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  pageInMemory,
} from "./read-shared.js";

/**
 * What a viewer may see of one event: everything on their own calendar; on
 * a teammate's, a busy block or the title too, as the owner chose, and never
 * an event the owner hid. Guests, notes, location and link stay with the
 * owner whatever the setting.
 */
export function meetingAsSeen(
  row: Pick<
    ConnectedCalendar,
    "id" | "provider" | "calendarVisibility" | "hiddenCalendarEventIds"
  >,
  owner: { id: string; name: string; image: string | null },
  event: SokoBotCalendarEvent,
  viewerId: string,
  workspaceId: string,
): MeetingCalendarItem | null {
  const own = owner.id === viewerId;
  if (!own && row.calendarVisibility === CalendarVisibility.PRIVATE)
    return null;
  if (!own && row.hiddenCalendarEventIds.includes(event.id)) return null;
  // Focus time and birthdays are the owner's business; a working location
  // is the owner's day chip, not something a teammate plans around.
  if (event.eventType === "focusTime" || event.eventType === "birthday")
    return null;
  if (event.eventType === "workingLocation" && !own) return null;
  const busy = !own && row.calendarVisibility === CalendarVisibility.BUSY;
  // A teammate's plain all-day event blocks no time; busy-only shows timed ones.
  if (busy && event.allDay && event.eventType !== "outOfOffice") return null;
  const eventType =
    event.eventType === "workingLocation" || event.eventType === "outOfOffice"
      ? event.eventType
      : "meeting";
  return meetingCalendarItemSchema.parse({
    kind: "meeting",
    id: `meeting:${row.id}:${event.id}`,
    scheduledAt: event.startsAt,
    endsAt: event.endsAt,
    allDay: event.allDay,
    connectionId: row.id,
    provider: row.provider,
    eventId: event.id,
    busy,
    eventType,
    workingLocation: event.workingLocation ?? null,
    title: busy ? null : event.title,
    own,
    visibility: own ? row.calendarVisibility : null,
    location: own ? event.location : null,
    guests: own ? event.attendees : [],
    description: own ? event.description : null,
    link: own ? event.link : null,
    joinUrl: own ? (event.joinUrl ?? null) : null,
    person: calendarPerson(owner),
    ...calendarEntrySource({ workspaceId, projectId: null }),
  });
}

type NativeEventRow = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  location: string | null;
  description: string | null;
  guests: string[];
  visibility: CalendarVisibility;
};

/** What a viewer may see of an event on someone's Sokosumi calendar: the same rules as a connected one. */
export function nativeEventAsSeen(
  row: NativeEventRow,
  owner: { id: string; name: string; image: string | null },
  viewerId: string,
  workspaceId: string,
): MeetingCalendarItem | null {
  const own = owner.id === viewerId;
  if (!own && row.visibility === CalendarVisibility.PRIVATE) return null;
  const busy = !own && row.visibility === CalendarVisibility.BUSY;
  if (busy && row.allDay) return null;
  return meetingCalendarItemSchema.parse({
    kind: "meeting",
    id: `meeting:${SOKOSUMI_CALENDAR_ID}:${row.id}`,
    scheduledAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    allDay: row.allDay,
    connectionId: SOKOSUMI_CALENDAR_ID,
    provider: "sokosumi",
    eventId: row.id,
    busy,
    eventType: "meeting",
    workingLocation: null,
    title: busy ? null : row.title,
    own,
    visibility: own ? row.visibility : null,
    location: own ? row.location : null,
    guests: own ? row.guests : [],
    description: own ? row.description : null,
    link: null,
    joinUrl: null,
    person: calendarPerson(owner),
    ...calendarEntrySource({ workspaceId, projectId: null }),
  });
}

interface NativeEventSqlRow extends NativeEventRow {
  ownerId: string;
  ownerName: string;
  ownerImage: string | null;
}

async function readNativeEvents(
  ctx: Parameters<CalendarReader>[0],
  viewerId: string,
): Promise<CalendarEntry[]> {
  const { workspaceId, query } = ctx;
  const rows = await prisma.$queryRaw<NativeEventSqlRow[]>`
    SELECT
      e.id,
      e.title,
      e."startsAt",
      e."endsAt",
      e."allDay",
      e.location,
      e.description,
      e.guests,
      e.visibility::text AS visibility,
      u.id AS "ownerId",
      u.name AS "ownerName",
      u.image AS "ownerImage"
    FROM ${sharedTable("calendar_event")} e
    JOIN ${sharedTable("user")} u ON u.id = e."userId"
    WHERE e."workspaceId" = ${workspaceId}::uuid
      AND e."startsAt" < (${query.to.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      AND e."endsAt" > (${query.from.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      AND (
        e."userId" = ${viewerId}
        OR e.visibility != 'PRIVATE'::${sharedType("CalendarVisibility")}
      )
  `;
  return rows.flatMap((row) => {
    const seen = nativeEventAsSeen(
      row,
      { id: row.ownerId, name: row.ownerName, image: row.ownerImage },
      viewerId,
      workspaceId,
    );
    return seen ? [seen] : [];
  });
}

/** A calendar as the Calendar names it when its meetings are missing. */
function calendarRef(calendar: ConnectedCalendar): ConnectedCalendarRef {
  return {
    connectionId: calendar.id,
    provider: calendar.provider,
    person: calendar.owner,
  };
}

/** The calendar's events a viewer may see, as meeting entries. */
function meetingsAsSeen(
  calendar: ConnectedCalendar,
  viewerId: string,
  workspaceId: string,
): MeetingCalendarItem[] {
  return calendar.events.flatMap((event) => {
    const seen = meetingAsSeen(
      calendar,
      calendar.owner,
      event,
      viewerId,
      workspaceId,
    );
    return seen ? [seen] : [];
  });
}

/**
 * Meetings from each member's connected Google Calendar or Outlook, read
 * through the connection their personal Soko Bot already has. The owner's
 * visibility is applied here, before anything leaves Core. The read never
 * waits on a provider: a calendar with nothing saved yet is reported as
 * loading, and one that cannot be read as unreadable.
 */
export const readMeetings: CalendarReader = async (ctx) => {
  const { workspaceId, userId, query } = ctx;
  const viewerId = query.viewAs ?? userId;
  const [nativeEvents, calendars] = await Promise.all([
    readNativeEvents(ctx, viewerId),
    connectedCalendarEvents.read(
      { workspaceId, viewerId },
      { from: query.from, to: query.to },
      { wait: false },
    ),
  ]);
  return {
    ...pageInMemory(
      [
        ...nativeEvents,
        ...calendars.flatMap((calendar) =>
          meetingsAsSeen(calendar, viewerId, workspaceId),
        ),
      ],
      ctx,
    ),
    connectedCalendars: {
      loading: calendars
        .filter((calendar) => calendar.state === "loading")
        .map(calendarRef),
      unreadable: calendars
        .filter((calendar) => calendar.state === "unreadable")
        .map(calendarRef),
    },
  };
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** What Search looks through: one provider page covers about 90 days. */
export const SEARCH_DAYS_BACK = 30;
export const SEARCH_DAYS_AHEAD = 60;

/**
 * The caller's own events, Sokosumi and connected, whose title holds `q`,
 * within 30 days back and 60 ahead: upcoming first, soonest first, then
 * past ones, latest first. The window starts at a UTC day so repeated
 * searches reuse the connection cache. Teammates' calendars are not read.
 */
export async function searchOwnMeetings(
  workspaceId: string,
  userId: string,
  q: string,
  limit: number,
  now = new Date(),
): Promise<MeetingCalendarItem[]> {
  const needle = q.trim();
  const day = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const from = new Date(day - SEARCH_DAYS_BACK * DAY_MS);
  const to = new Date(day + (SEARCH_DAYS_AHEAD + 1) * DAY_MS);
  const [nativeRows, calendars] = await Promise.all([
    prisma.calendarEvent.findMany({
      where: {
        workspaceId,
        userId,
        // Prisma's contains is ILIKE: % and _ in a search are literal text.
        title: { contains: escapeLikeText(needle), mode: "insensitive" },
        startsAt: { lt: to },
        endsAt: { gt: from },
      },
      include: { user: { select: { id: true, name: true, image: true } } },
    }),
    connectedCalendarEvents.read(
      { workspaceId, viewerId: userId, ownOnly: true },
      { from, to },
      { wait: true },
    ),
  ]);
  const lowered = needle.toLowerCase();
  const connected = calendars.flatMap((calendar) =>
    meetingsAsSeen(calendar, userId, workspaceId).filter((meeting) =>
      meeting.title?.toLowerCase().includes(lowered),
    ),
  );
  const native = nativeRows.flatMap((row) => {
    const seen = nativeEventAsSeen(row, row.user, userId, workspaceId);
    return seen ? [seen] : [];
  });
  const nowMs = now.getTime();
  const endOf = (entry: MeetingCalendarItem) =>
    Date.parse(entry.endsAt ?? entry.scheduledAt);
  const startOf = (entry: MeetingCalendarItem) => Date.parse(entry.scheduledAt);
  return [...native, ...connected]
    .sort((a, b) => {
      const aNext = endOf(a) >= nowMs;
      const bNext = endOf(b) >= nowMs;
      if (aNext !== bNext) return aNext ? -1 : 1;
      return aNext ? startOf(a) - startOf(b) : startOf(b) - startOf(a);
    })
    .slice(0, limit);
}

/** Owners and admins may read the Calendar as another member sees it. */
export async function assertCanViewAs(
  userId: string,
  organizationId: string | null,
  membershipRole?: string,
): Promise<void> {
  const role = organizationId
    ? (membershipRole ??
      (
        await prisma.member.findUnique({
          where: { userId_organizationId: { userId, organizationId } },
          select: { role: true },
        })
      )?.role)
    : null;
  if (!role || !isOrganizationOwnerOrAdmin(role)) {
    throw forbidden(
      "Only the organization's owner or an admin may view as someone else",
    );
  }
}
