import { CalendarVisibility } from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { waitUntil } from "@vercel/functions";

import { forbidden } from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { escapeLikeText } from "@/helpers/query-params";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import { getRedisClient } from "@/lib/redis";
import {
  type MeetingCalendarItem,
  meetingCalendarItemSchema,
  SOKOSUMI_CALENDAR_ID,
} from "@/schemas/workspace-calendar.schema";
import {
  type ActiveIntegration,
  fetchCalendarEvents,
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

/** A provider read is fresh for five minutes. */
const CACHE_TTL_MS = 5 * 60 * 1000;
/**
 * After that the Calendar shows the last known events while it reads them
 * again in the background, for at most a day; an older copy is not shown,
 * and the read waits for the provider as when nothing is known.
 */
export const STALE_MAX_MS = 24 * 60 * 60 * 1000;
/** A read in a fresh entry's last two minutes already refreshes it. */
const REFRESH_AHEAD_MS = 2 * 60 * 1000;
/** After a failed background refresh, the next attempt waits this long. */
const REFRESH_RETRY_MS = 60 * 1000;
/** Google and Outlook both page; one page of this size covers a 90-day range for most calendars. */
const EVENTS_PER_READ = 250;
// v3 stores `{ events }` for a day; the copy's age comes from Redis's TTL.
const REDIS_KEY_PREFIX = "calendar:meetings:v3:";
/** Cap shared Redis cache ops so a hung connection cannot stall a calendar read slot. */
const REDIS_CACHE_TIMEOUT_MS = 150;

/** One provider read, local or shared: when it was made, and what it said. */
interface CachedEvents {
  fetchedAt: number;
  events: SokoBotCalendarEvent[];
}

interface CacheEntry {
  fetchedAt: number;
  events: Promise<SokoBotCalendarEvent[]>;
  /** Events held once the read resolved; counts against the budget. */
  size: number;
  /** Set while a background refresh of this entry runs. */
  refreshing?: boolean;
  /** No background refresh before this time, after one failed. */
  retryAt?: number;
}

const eventCache = new Map<string, CacheEntry>();
/** Ranges kept per instance: about a month of navigation across ten calendars. */
export const EVENT_CACHE_SIZE = 500;
/**
 * Events kept per instance, whatever the ranges: about 30 MB. A range holds
 * at most 1,000 events per calendar, so the entry count alone would not bound
 * memory once copies live for a day.
 */
export const EVENT_CACHE_EVENTS = 50_000;
let cachedEventCount = 0;

function forgetEntry(key: string) {
  const entry = eventCache.get(key);
  if (!entry) return;
  cachedEventCount -= entry.size;
  eventCache.delete(key);
}

/** Keeps `entry`, dropping copies too old to show, then the oldest past the bounds. */
function rememberEvents(key: string, entry: CacheEntry) {
  const now = Date.now();
  for (const [cachedKey, cached] of eventCache) {
    if (now - cached.fetchedAt >= STALE_MAX_MS) forgetEntry(cachedKey);
  }
  forgetEntry(key);
  while (
    eventCache.size > 0 &&
    (eventCache.size >= EVENT_CACHE_SIZE ||
      cachedEventCount + entry.size > EVENT_CACHE_EVENTS)
  ) {
    forgetEntry(eventCache.keys().next().value as string);
  }
  eventCache.set(key, entry);
  cachedEventCount += entry.size;
}

/** Counts a pending entry's events once they arrive, if it is still kept. */
function sizeEntry(key: string, entry: CacheEntry, events: unknown[]) {
  if (eventCache.get(key) !== entry) return;
  cachedEventCount += events.length - entry.size;
  entry.size = events.length;
  // Oldest first, keeping this entry wherever it sits in insertion order.
  for (const cachedKey of [...eventCache.keys()]) {
    if (cachedEventCount <= EVENT_CACHE_EVENTS) break;
    if (cachedKey !== key) forgetEntry(cachedKey);
  }
}

/** How many ranges and events this instance holds (tests). */
export function meetingsCacheSize() {
  return eventCache.size;
}
export function meetingsCacheEvents() {
  return cachedEventCount;
}

/** Forget what was read, for one connection after a write or for all. */
export function clearMeetingsCache(connectionId?: string) {
  for (const key of [...eventCache.keys()]) {
    if (!connectionId || key.startsWith(`${connectionId}:`)) forgetEntry(key);
  }
}

async function withRedisTimeout<T>(
  operation: Promise<T>,
  fallback: T,
): Promise<T> {
  // Attach catch before racing so a rejection after timeout never surfaces unhandled.
  const settled = operation.catch(() => fallback);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      settled,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), REDIS_CACHE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readCachedEventsFromRedis(
  redisKey: string,
): Promise<CachedEvents | null> {
  const redis = getRedisClient();
  if (!redis || redis.status !== "ready") return null;
  try {
    // The age comes from Redis's own TTL, not the writer's clock: a reader
    // whose clock lags the writer's would otherwise show the copy longer.
    const [raw, ttl] = await Promise.all([
      withRedisTimeout(redis.get(redisKey), null),
      withRedisTimeout(redis.pttl(redisKey), -2),
    ]);
    if (!raw || ttl <= 0) return null;
    const parsed = JSON.parse(raw) as Partial<CachedEvents> | null;
    if (!Array.isArray(parsed?.events)) return null;
    return {
      fetchedAt: Date.now() - (STALE_MAX_MS - Math.min(ttl, STALE_MAX_MS)),
      events: parsed.events,
    };
  } catch {
    return null;
  }
}

async function writeCachedEventsToRedis(
  redisKey: string,
  cached: CachedEvents,
): Promise<void> {
  const redis = getRedisClient();
  if (!redis || redis.status !== "ready") return;
  const ttl = cached.fetchedAt + STALE_MAX_MS - Date.now();
  if (ttl <= 0) return;
  try {
    await withRedisTimeout(
      redis.set(redisKey, JSON.stringify({ events: cached.events }), "PX", ttl),
      null,
    );
  } catch {
    // Shared cache write is best-effort; L1 still serves this instance.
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

/**
 * Provider pages read per calendar and range: 1,000 events. The Calendar and
 * Search read the same pages, so an event Search finds is on the Calendar.
 */
const PROVIDER_PAGES = 4;
interface CalendarConnectionSqlRow extends CalendarConnectionRow {
  ownerId: string;
  ownerName: string;
  ownerImage: string | null;
}

/** The provider's events, stamped before the request so their age never understates. */
async function fetchIntoRedis(
  integration: ActiveIntegration,
  from: Date,
  to: Date,
  redisKey: string,
): Promise<CachedEvents> {
  const fetchedAt = Date.now();
  const events = await fetchCalendarEvents(integration, {
    from,
    to,
    limit: EVENTS_PER_READ,
    pages: PROVIDER_PAGES,
  });
  await writeCachedEventsToRedis(redisKey, { fetchedAt, events });
  return { fetchedAt, events };
}

function warnCalendarUnread(connectionId: string, error: unknown) {
  recordCoreWarning(
    { operation: "calendar_meetings_read", connectionId },
    {
      message: "A connected calendar could not be read for the Calendar",
      why: "The provider refused or did not answer the events request",
      fix: "Reconnect the calendar in Settings if it keeps failing",
      cause: error,
    },
  );
}

/**
 * One connection's events in the range. A copy under five minutes old is
 * served as it is; an older one, up to a day, is served while it is read
 * again in the background. Only a read with no copy waits for the provider.
 */
function cachedEvents(
  row: CalendarConnectionRow,
  from: Date,
  to: Date,
): Promise<SokoBotCalendarEvent[]> {
  // The row's updatedAt is in the key: every write to the connection
  // (disconnect, reconnect, visibility, an event written from Sokosumi)
  // touches the row, so no instance shows a copy from before it.
  const key = `${row.id}:${row.updatedAt.getTime()}:${from.toISOString()}:${to.toISOString()}`;
  const redisKey = `${REDIS_KEY_PREFIX}${key}`;
  const integration: ActiveIntegration = {
    id: row.id,
    sokoBotId: row.sokoBotId,
    provider: resolveProvider(row.provider),
    composioAccountId: row.composioAccountId,
    connectorUserId: row.connectorUserId,
    cursor: row.cursor,
  };
  const refreshInBackground = (entry: CacheEntry) => {
    const now = Date.now();
    if (
      entry.refreshing ||
      (entry.retryAt !== undefined && now < entry.retryAt) ||
      now - entry.fetchedAt < CACHE_TTL_MS - REFRESH_AHEAD_MS
    )
      return;
    entry.refreshing = true;
    const refresh = runAsBackgroundWork(async () => {
      try {
        // Another instance may have refreshed the shared copy already.
        const shared = await readCachedEventsFromRedis(redisKey);
        const fresh =
          shared &&
          Date.now() - shared.fetchedAt < CACHE_TTL_MS - REFRESH_AHEAD_MS
            ? shared
            : await fetchIntoRedis(integration, from, to, redisKey);
        if (eventCache.get(key) === entry) {
          rememberEvents(key, {
            fetchedAt: fresh.fetchedAt,
            events: Promise.resolve(fresh.events),
            size: fresh.events.length,
          });
        }
      } catch (error) {
        // The copy keeps serving until it is a day old.
        entry.refreshing = false;
        entry.retryAt = Date.now() + REFRESH_RETRY_MS;
        warnCalendarUnread(row.id, error);
      }
    });
    if (process.env.VERCEL) waitUntil(refresh);
  };
  const hit = eventCache.get(key);
  if (hit && Date.now() - hit.fetchedAt < STALE_MAX_MS) {
    refreshInBackground(hit);
    return hit.events;
  }
  // Provisional until we know which read the events come from.
  const entry: CacheEntry = {
    fetchedAt: Date.now(),
    events: Promise.resolve([]),
    size: 0,
  };
  entry.events = readCachedEventsFromRedis(redisKey)
    .then(async (shared) => {
      const read =
        shared ?? (await fetchIntoRedis(integration, from, to, redisKey));
      entry.fetchedAt = read.fetchedAt;
      sizeEntry(key, entry, read.events);
      if (shared) refreshInBackground(entry);
      return read.events;
    })
    .catch((error: unknown) => {
      if (eventCache.get(key) === entry) forgetEntry(key);
      warnCalendarUnread(row.id, error);
      return [] as SokoBotCalendarEvent[];
    });
  rememberEvents(key, entry);
  return entry.events;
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
  const providers = [...CALENDAR_PROVIDERS];
  const connectionsRead = prisma.$queryRaw<CalendarConnectionSqlRow[]>`
    SELECT
      i.id,
      i."sokoBotId",
      i.provider,
      i."composioAccountId",
      i."connectorUserId",
      i.cursor,
      i."updatedAt",
      i."calendarVisibility"::text AS "calendarVisibility",
      i."hiddenCalendarEventIds",
      u.id AS "ownerId",
      u.name AS "ownerName",
      u.image AS "ownerImage"
    FROM ${sharedTable("soko_bot_integration")} i
    JOIN ${sharedTable("soko_bot")} b ON b.id = i."sokoBotId"
    JOIN ${sharedTable("user")} u ON u.id = b."userId"
    WHERE i.status = 'ACTIVE'::${sharedType("SokoBotIntegrationStatus")}
      AND i.provider = ANY(${providers}::text[])
      AND b."workspaceId" = ${workspaceId}::uuid
      AND b."archivedAt" IS NULL
      AND b."deletedAt" IS NULL
      AND (
        b."userId" = ${viewerId}
        OR i."calendarVisibility" != 'PRIVATE'::${sharedType("CalendarVisibility")}
      )
  `;
  const [nativeEvents, perConnection] = await Promise.all([
    readNativeEvents(ctx, viewerId),
    connectionsRead.then((connections) =>
      Promise.all(
        connections.map(async (row) => {
          const owner = {
            id: row.ownerId,
            name: row.ownerName,
            image: row.ownerImage,
          };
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
      const events = await cachedEvents(row, from, to);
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
