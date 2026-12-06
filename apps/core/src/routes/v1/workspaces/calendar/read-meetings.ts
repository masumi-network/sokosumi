import { CalendarVisibility } from "@sokosumi/database";
import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";

import { forbidden } from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { escapeLikeText } from "@/helpers/query-params";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import {
  type MeetingCalendarItem,
  meetingCalendarItemSchema,
  SOKOSUMI_CALENDAR_ID,
} from "@/schemas/workspace-calendar.schema";
import {
  type ActiveIntegration,
  fetchCalendarEvents,
  fetchCalendarPage,
  resolveProvider,
} from "@/services/soko-bot-integrations.service";

import {
  type CalendarEntry,
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  pageInMemory,
} from "./read-shared.js";

/** The Composio toolkits whose events the Calendar shows as meetings. */
export const CALENDAR_PROVIDERS = ["googlecalendar", "outlook"] as const;
export type CalendarProvider = (typeof CALENDAR_PROVIDERS)[number];

export function isCalendarProvider(value: string): value is CalendarProvider {
  return (CALENDAR_PROVIDERS as readonly string[]).includes(value);
}

const CACHE_TTL_MS = 5 * 60 * 1000;
/** Google and Outlook both page; one page of this size covers a 90-day range for most calendars. */
const EVENTS_PER_READ = 250;

// ponytail: per-instance cache keyed by connection and range; a shared cache
// (Redis, Global Config) when several Core instances serve one workspace.
const eventCache = new Map<
  string,
  { at: number; events: Promise<SokoBotCalendarEvent[]> }
>();

/** Forget what was read, for one connection after a write or for all. */
export function clearMeetingsCache(connectionId?: string) {
  if (!connectionId) {
    eventCache.clear();
    return;
  }
  for (const key of eventCache.keys()) {
    if (key.startsWith(`${connectionId}:`)) eventCache.delete(key);
  }
}

interface CalendarConnectionRow {
  id: string;
  sokoBotId: string;
  provider: string;
  composioAccountId: string;
  connectorUserId: string | null;
  cursor: ActiveIntegration["cursor"];
  /** Bumped by every write to the connection; part of the cache key. */
  updatedAt: Date;
  calendarVisibility: CalendarVisibility;
  hiddenCalendarEventIds: string[];
}

/** Search reads up to this many provider pages per calendar: 1,000 events. */
const SEARCH_PAGES = 4;

/** Up to `pages` provider pages of the range, following the provider's continuation. */
async function readEventPages(
  integration: ActiveIntegration,
  from: Date,
  to: Date,
  pages: number,
): Promise<SokoBotCalendarEvent[]> {
  if (pages === 1)
    return fetchCalendarEvents(integration, {
      from,
      to,
      limit: EVENTS_PER_READ,
    });
  const events: SokoBotCalendarEvent[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < pages; page++) {
    const result = await fetchCalendarPage(integration, {
      from,
      to,
      limit: EVENTS_PER_READ,
      pageToken,
    });
    events.push(...result.events);
    if (!result.nextPageToken) break;
    pageToken = result.nextPageToken;
  }
  return events;
}

/** One connection's events in the range, read at most once per five minutes. */
function cachedEvents(
  row: CalendarConnectionRow,
  from: Date,
  to: Date,
  pages = 1,
): Promise<SokoBotCalendarEvent[]> {
  // The row's updatedAt is in the key: a write touches the row, so every
  // Core instance reads fresh, not only the one whose cache was cleared.
  const key = `${row.id}:${row.updatedAt.getTime()}:${from.toISOString()}:${to.toISOString()}:${pages}`;
  const hit = eventCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.events;
  const integration: ActiveIntegration = {
    id: row.id,
    sokoBotId: row.sokoBotId,
    provider: resolveProvider(row.provider),
    composioAccountId: row.composioAccountId,
    connectorUserId: row.connectorUserId,
    cursor: row.cursor,
  };
  const events = readEventPages(integration, from, to, pages).catch(
    (error: unknown) => {
      eventCache.delete(key);
      recordCoreWarning(
        { operation: "calendar_meetings_read", connectionId: row.id },
        {
          message: "A connected calendar could not be read for the Calendar",
          why: "The provider refused or did not answer the events request",
          fix: "Reconnect the calendar in Settings if it keeps failing",
          cause: error,
        },
      );
      return [] as SokoBotCalendarEvent[];
    },
  );
  eventCache.set(key, { at: Date.now(), events });
  return events;
}

/**
 * What a viewer may see of one event: everything on their own calendar; on
 * a teammate's, a busy block or the title too, as the owner chose, and never
 * an event the owner hid. Guests, notes, location and link stay with the
 * owner whatever the setting.
 */
export function meetingAsSeen(
  row: Pick<
    CalendarConnectionRow,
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
  if (!isCalendarProvider(row.provider)) return null;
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

async function readNativeEvents(
  ctx: Parameters<CalendarReader>[0],
  viewerId: string,
): Promise<CalendarEntry[]> {
  const { workspaceId, query } = ctx;
  const rows = await prisma.calendarEvent.findMany({
    where: {
      workspaceId,
      startsAt: { lt: query.to },
      endsAt: { gt: query.from },
      // A private event is not even read for a teammate.
      OR: [{ userId: viewerId }, { visibility: { not: "PRIVATE" } }],
    },
    include: { user: { select: { id: true, name: true, image: true } } },
  });
  return rows.flatMap((row) => {
    const seen = nativeEventAsSeen(row, row.user, viewerId, workspaceId);
    return seen ? [seen] : [];
  });
}

const CONNECTION_SELECT = {
  id: true,
  sokoBotId: true,
  provider: true,
  composioAccountId: true,
  connectorUserId: true,
  cursor: true,
  updatedAt: true,
  calendarVisibility: true,
  hiddenCalendarEventIds: true,
  sokoBot: {
    select: { user: { select: { id: true, name: true, image: true } } },
  },
} as const;

/**
 * Meetings from each member's connected Google Calendar or Outlook, read
 * through the connection their personal Soko Bot already has. The owner's
 * visibility is applied here, before anything leaves Core.
 */
export const readMeetings: CalendarReader = async (ctx) => {
  const { workspaceId, userId, query } = ctx;
  const viewerId = query.viewAs ?? userId;
  const connectionsRead = prisma.sokoBotIntegration.findMany({
    where: {
      status: "ACTIVE",
      provider: { in: [...CALENDAR_PROVIDERS] },
      sokoBot: {
        workspaceId,
        userId: { not: null },
        archivedAt: null,
        deletedAt: null,
      },
    },
    select: CONNECTION_SELECT,
  });
  const [nativeEvents, perConnection] = await Promise.all([
    readNativeEvents(ctx, viewerId),
    connectionsRead.then((connections) =>
      Promise.all(
        connections.map(async (row) => {
          const owner = row.sokoBot.user;
          if (!owner) return [];
          // A private calendar is not even read for a teammate.
          if (
            owner.id !== viewerId &&
            row.calendarVisibility === CalendarVisibility.PRIVATE
          )
            return [];
          const events = await cachedEvents(row, query.from, query.to);
          return events.flatMap((event) => {
            const seen = meetingAsSeen(
              row,
              owner,
              event,
              viewerId,
              workspaceId,
            );
            return seen ? [seen] : [];
          });
        }),
      ),
    ),
  ]);
  return pageInMemory([...nativeEvents, ...perConnection.flat()], ctx);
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
  const [nativeRows, connections] = await Promise.all([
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
    prisma.sokoBotIntegration.findMany({
      where: {
        status: "ACTIVE",
        provider: { in: [...CALENDAR_PROVIDERS] },
        sokoBot: { workspaceId, userId, archivedAt: null, deletedAt: null },
      },
      select: CONNECTION_SELECT,
    }),
  ]);
  const lowered = needle.toLowerCase();
  const connected = await Promise.all(
    connections.map(async (row) => {
      const owner = row.sokoBot.user;
      if (!owner) return [];
      const events = await cachedEvents(row, from, to, SEARCH_PAGES);
      return events.flatMap((event) => {
        if (!event.title?.toLowerCase().includes(lowered)) return [];
        const seen = meetingAsSeen(row, owner, event, userId, workspaceId);
        return seen ? [seen] : [];
      });
    }),
  );
  const native = nativeRows.flatMap((row) => {
    const seen = nativeEventAsSeen(row, row.user, userId, workspaceId);
    return seen ? [seen] : [];
  });
  const nowMs = now.getTime();
  const endOf = (entry: MeetingCalendarItem) =>
    Date.parse(entry.endsAt ?? entry.scheduledAt);
  const startOf = (entry: MeetingCalendarItem) => Date.parse(entry.scheduledAt);
  return [...native, ...connected.flat()]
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
