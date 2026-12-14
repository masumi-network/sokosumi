import type { CalendarVisibility } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { waitUntil } from "@vercel/functions";

import { announceMeetingsChanged } from "@/helpers/calendar-invalidation";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import { getRedisClient } from "@/lib/redis";
import {
  type ActiveIntegration,
  fetchCalendarEvents,
  resolveProvider,
} from "@/services/soko-bot-integrations.service";

/**
 * Connected calendar events: the events of members' connected Google
 * Calendars and Outlooks in a range. One module owns which connections are
 * read, how far the provider is paged, the event model, the meeting rule,
 * the cache and what a failed read means. The provider sits behind
 * `CalendarEventsAdapter`: Composio in production, memory in tests.
 */

/** The Composio toolkits whose events are meetings. */
export const CALENDAR_PROVIDERS = ["googlecalendar", "outlook"] as const;
export type CalendarProvider = (typeof CALENDAR_PROVIDERS)[number];

export function isCalendarProvider(value: string): value is CalendarProvider {
  return (CALENDAR_PROVIDERS as readonly string[]).includes(value);
}

/** A provider read is fresh for five minutes. */
const CACHE_TTL_MS = 5 * 60 * 1000;
/**
 * After that the last known events are served while they are read again in
 * the background, for at most a day; an older copy is never served.
 */
export const STALE_MAX_MS = 24 * 60 * 60 * 1000;
/** A read in a fresh copy's last two minutes already refreshes it. */
const REFRESH_AHEAD_MS = 2 * 60 * 1000;
/** After a failed read, the next attempt waits this long. */
export const RETRY_AFTER_MS = 60 * 1000;
/** Google and Outlook both page; one page of this size covers a 90-day range for most calendars. */
const EVENTS_PER_READ = 250;
/**
 * Provider pages read per calendar and range: 1,000 events. The Calendar and
 * Search read the same pages, so an event Search finds is on the Calendar.
 */
const PROVIDER_PAGES = 4;
// v3 stores `{ events }`, or `{ unreadable: true }` for a minute after a failed
// read; the copy's age comes from Redis's TTL.
const REDIS_KEY_PREFIX = "calendar:meetings:v3:";
/** Cap shared Redis cache ops so a hung connection cannot stall a calendar read slot. */
const REDIS_CACHE_TIMEOUT_MS = 150;
/** Ranges kept per instance: about a month of navigation across ten calendars. */
export const EVENT_CACHE_SIZE = 500;
/**
 * Events kept per instance, whatever the ranges: about 30 MB. A range holds
 * at most 1,000 events per calendar, so the entry count alone would not bound
 * memory once copies live for a day.
 */
export const EVENT_CACHE_EVENTS = 50_000;

export interface EventRange {
  from: Date;
  to: Date;
}

/** Reads one connection's events in a range from the calendar provider; throws when it cannot. */
export interface CalendarEventsAdapter {
  listEvents(
    connection: ActiveIntegration,
    range: EventRange,
  ): Promise<SokoBotCalendarEvent[]>;
}

/** Composio, paged to `PROVIDER_PAGES` of `EVENTS_PER_READ`. */
export const composioCalendarEvents: CalendarEventsAdapter = {
  listEvents: (connection, range) =>
    fetchCalendarEvents(connection, {
      ...range,
      limit: EVENTS_PER_READ,
      pages: PROVIDER_PAGES,
    }),
};

export interface ConnectedCalendarScope {
  workspaceId: string;
  /** Reads the viewer's own calendars and teammates' that are not private. */
  viewerId: string;
  /** Only the viewer's own calendars. */
  ownOnly?: boolean;
}

/**
 * - `read`: `events` are the provider's, as read at most a day ago.
 * - `loading`: being read; the workspace's open Calendars are told when it lands.
 * - `unreadable`: the provider failed and there is no copy. Its time is
 *   unknown, never free.
 */
export type ConnectedCalendarState = "read" | "loading" | "unreadable";

export interface ConnectedCalendar {
  id: string;
  provider: CalendarProvider;
  owner: { id: string; name: string; image: string | null };
  calendarVisibility: CalendarVisibility;
  hiddenCalendarEventIds: string[];
  state: ConnectedCalendarState;
  /** Never a declined or cancelled event; empty unless `state` is `read`. */
  events: SokoBotCalendarEvent[];
}

export interface ReadConnectedCalendarsOptions {
  /**
   * `false` (a page read): never wait on the provider; a calendar with no
   * copy is `loading`. `true` (a full read): wait for each calendar the
   * provider must be asked for; none is `loading`.
   */
  wait: boolean;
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
  ownerId: string;
  ownerName: string;
  ownerImage: string | null;
}

interface CachedEvents {
  fetchedAt: number;
  events: SokoBotCalendarEvent[];
}

interface CacheEntry {
  copy: CachedEvents | null;
  /** The shared-cache lookup made when the entry was created. */
  lookup: Promise<void>;
  /** The provider read in flight: whether what a Calendar shows of it changed. */
  reading: Promise<boolean> | null;
  /** No provider read before this time, after one failed. */
  retryAt: number;
}

/** The meeting rule: an event the owner declined, or one cancelled, is no meeting. */
function isMeeting(event: SokoBotCalendarEvent): boolean {
  const status = event.status?.toLowerCase();
  return !event.declined && status !== "cancelled" && status !== "canceled";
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

type SharedRead =
  | { kind: "copy"; copy: CachedEvents }
  | { kind: "unreadable"; retryAt: number };

async function readShared(redisKey: string): Promise<SharedRead | null> {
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
    const parsed = JSON.parse(raw) as {
      events?: unknown;
      unreadable?: unknown;
    } | null;
    if (parsed?.unreadable === true)
      return { kind: "unreadable", retryAt: Date.now() + ttl };
    if (!Array.isArray(parsed?.events)) return null;
    return {
      kind: "copy",
      copy: {
        fetchedAt: Date.now() - (STALE_MAX_MS - Math.min(ttl, STALE_MAX_MS)),
        events: parsed.events as SokoBotCalendarEvent[],
      },
    };
  } catch {
    return null;
  }
}

async function writeShared(
  redisKey: string,
  value: { events: SokoBotCalendarEvent[] } | { unreadable: true },
  ttl: number,
): Promise<void> {
  const redis = getRedisClient();
  if (!redis || redis.status !== "ready" || ttl <= 0) return;
  try {
    await withRedisTimeout(
      "unreadable" in value
        ? // Never over a copy another instance read meanwhile.
          redis.set(redisKey, JSON.stringify(value), "PX", ttl, "NX")
        : redis.set(redisKey, JSON.stringify(value), "PX", ttl),
      null,
    );
  } catch {
    // Shared cache write is best-effort; this instance's copy still serves.
  }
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

function warnAnnounceFailed(workspaceId: string, error: unknown) {
  recordCoreWarning(
    { operation: "calendar_meetings_announce", workspaceId },
    {
      message: "Open Calendars were not told that meetings arrived",
      why: "The Calendar invalidation could not be queued or delivered",
      fix: "Check the calendar invalidation outbox; the next Calendar read shows the meetings",
      cause: error,
    },
  );
}

async function findConnections({
  workspaceId,
  viewerId,
  ownOnly,
}: ConnectedCalendarScope): Promise<CalendarConnectionRow[]> {
  const providers = [...CALENDAR_PROVIDERS];
  // A private calendar is not even read for a teammate.
  const whose = ownOnly
    ? PrismaRaw.sql`AND b."userId" = ${viewerId}`
    : PrismaRaw.sql`AND (
        b."userId" = ${viewerId}
        OR i."calendarVisibility" != 'PRIVATE'::${sharedType("CalendarVisibility")}
      )`;
  return prisma.$queryRaw<CalendarConnectionRow[]>`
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
      ${whose}
  `;
}

export function createConnectedCalendarEvents(adapter: CalendarEventsAdapter) {
  const cache = new Map<string, CacheEntry>();
  let cachedEventCount = 0;

  const sizeOf = (entry: CacheEntry) => entry.copy?.events.length ?? 0;

  function forgetEntry(key: string) {
    const entry = cache.get(key);
    if (!entry) return;
    cachedEventCount -= sizeOf(entry);
    cache.delete(key);
  }

  /** Keeps `entry`, dropping copies too old to show, then the oldest past the bounds. */
  function remember(key: string, entry: CacheEntry) {
    const now = Date.now();
    for (const [cachedKey, cached] of cache) {
      if (cached.copy && now - cached.copy.fetchedAt >= STALE_MAX_MS)
        forgetEntry(cachedKey);
    }
    forgetEntry(key);
    while (cache.size >= EVENT_CACHE_SIZE) {
      forgetEntry(cache.keys().next().value as string);
    }
    cache.set(key, entry);
  }

  /** Sets an entry's copy and keeps the event budget, oldest first, keeping this entry. */
  function setCopy(key: string, entry: CacheEntry, copy: CachedEvents) {
    const kept = cache.get(key) === entry;
    if (kept) cachedEventCount -= sizeOf(entry);
    entry.copy = copy;
    if (!kept) return;
    cachedEventCount += sizeOf(entry);
    for (const cachedKey of [...cache.keys()]) {
      if (cachedEventCount <= EVENT_CACHE_EVENTS) break;
      if (cachedKey !== key) forgetEntry(cachedKey);
    }
  }

  function startRead(
    key: string,
    entry: CacheEntry,
    row: CalendarConnectionRow,
    range: EventRange,
  ) {
    const redisKey = `${REDIS_KEY_PREFIX}${key}`;
    const connection: ActiveIntegration = {
      id: row.id,
      sokoBotId: row.sokoBotId,
      provider: resolveProvider(row.provider),
      composioAccountId: row.composioAccountId,
      connectorUserId: row.connectorUserId,
      cursor: row.cursor,
    };
    const before = entry.copy;
    /** Whether what open Calendars show of this calendar changed. */
    const read = runAsBackgroundWork(async (): Promise<boolean> => {
      // Stamped before the request so the copy's age never understates.
      const fetchedAt = Date.now();
      try {
        // Another instance may have refreshed the shared copy already.
        const shared = before ? await readShared(redisKey) : null;
        const copy =
          shared?.kind === "copy" &&
          Date.now() - shared.copy.fetchedAt < CACHE_TTL_MS - REFRESH_AHEAD_MS
            ? shared.copy
            : {
                fetchedAt,
                events: await adapter.listEvents(connection, range),
              };
        setCopy(key, entry, copy);
        if (copy.fetchedAt === fetchedAt)
          await writeShared(
            redisKey,
            { events: copy.events },
            fetchedAt + STALE_MAX_MS - Date.now(),
          );
        return (
          !before ||
          JSON.stringify(before.events) !== JSON.stringify(copy.events)
        );
      } catch (error) {
        warnCalendarUnread(row.id, error);
        entry.retryAt = Date.now() + RETRY_AFTER_MS;
        // A copy keeps serving until it is a day old; without one the
        // calendar is unreadable, on every instance, until the retry.
        if (before) return false;
        await writeShared(redisKey, { unreadable: true }, RETRY_AFTER_MS);
        return true;
      }
    });
    entry.reading = read;
    void read.then(() => {
      landed++;
      if (entry.reading === read) entry.reading = null;
    });
  }

  /** Reads landed on this instance so far; a telling covers those before it. */
  let landed = 0;
  /**
   * Workspaces whose open Calendars are being told: how many reads had landed
   * when the message went out, and whether one landed after it. A Calendar may
   * re-read on that message before the later landing, so it is told again.
   */
  const announcing = new Map<string, { covers: number; again: boolean }>();

  /** Tells the workspace's open Calendars once, after every read a page started or joined lands. */
  async function announceWhenLanded(
    workspaceId: string,
    landing: Promise<boolean>[],
  ) {
    const changed = (await Promise.all(landing)).some(Boolean);
    if (!changed) return;
    const running = announcing.get(workspaceId);
    if (running) {
      if (landed > running.covers) running.again = true;
      return;
    }
    const pass = { covers: landed, again: true };
    announcing.set(workspaceId, pass);
    try {
      while (pass.again) {
        pass.again = false;
        pass.covers = landed;
        try {
          await announceMeetingsChanged(workspaceId);
        } catch (error) {
          warnAnnounceFailed(workspaceId, error);
        }
      }
    } finally {
      announcing.delete(workspaceId);
    }
  }

  async function readOne(
    row: CalendarConnectionRow,
    range: EventRange,
    wait: boolean,
  ): Promise<
    Pick<ConnectedCalendar, "state" | "events"> & {
      landing: Promise<boolean> | null;
    }
  > {
    // The row's updatedAt is in the key: every write to the connection
    // (disconnect, reconnect, visibility, an event written from Sokosumi)
    // touches the row, so no instance shows a copy from before it.
    const key = `${row.id}:${row.updatedAt.getTime()}:${range.from.toISOString()}:${range.to.toISOString()}`;
    let entry = cache.get(key);
    if (entry?.copy && Date.now() - entry.copy.fetchedAt >= STALE_MAX_MS) {
      forgetEntry(key);
      entry = undefined;
    }
    if (!entry) {
      const created: CacheEntry = {
        copy: null,
        lookup: Promise.resolve(),
        reading: null,
        retryAt: 0,
      };
      created.lookup = readShared(`${REDIS_KEY_PREFIX}${key}`).then(
        (shared) => {
          if (shared?.kind === "copy") setCopy(key, created, shared.copy);
          if (shared?.kind === "unreadable") created.retryAt = shared.retryAt;
        },
      );
      remember(key, created);
      entry = created;
    }
    await entry.lookup;
    const now = Date.now();
    const copy = entry.copy;
    const due = !entry.reading && now >= entry.retryAt;
    if (copy) {
      if (due && now - copy.fetchedAt >= CACHE_TTL_MS - REFRESH_AHEAD_MS)
        startRead(key, entry, row, range);
      return {
        state: "read",
        events: copy.events.filter(isMeeting),
        landing: entry.reading,
      };
    }
    if (due) startRead(key, entry, row, range);
    const landing = entry.reading;
    if (wait && landing) {
      await landing;
      return entry.copy
        ? {
            state: "read",
            events: entry.copy.events.filter(isMeeting),
            landing: null,
          }
        : { state: "unreadable", events: [], landing: null };
    }
    return {
      state: landing ? "loading" : "unreadable",
      events: [],
      landing,
    };
  }

  return {
    /**
     * The scope's connected calendars and their events in the range. A copy
     * under five minutes old is served as it is; an older one, up to a day,
     * is served while it is read again in the background. A calendar that
     * cannot be read is `unreadable` and the others still answer.
     */
    async read(
      scope: ConnectedCalendarScope,
      range: EventRange,
      { wait }: ReadConnectedCalendarsOptions,
    ): Promise<ConnectedCalendar[]> {
      const rows = await findConnections(scope);
      const calendars = await Promise.all(
        rows.flatMap((row) => {
          const provider = row.provider;
          if (!isCalendarProvider(provider)) return [];
          return readOne(row, range, wait).then(
            ({ landing, ...read }): [ConnectedCalendar, typeof landing] => [
              {
                id: row.id,
                provider,
                owner: {
                  id: row.ownerId,
                  name: row.ownerName,
                  image: row.ownerImage,
                },
                calendarVisibility: row.calendarVisibility,
                hiddenCalendarEventIds: row.hiddenCalendarEventIds,
                ...read,
              },
              landing,
            ],
          );
        }),
      );
      // The read answered with what it had; open Calendars hear once when the
      // rest lands. A full read leaves only refreshes of stale copies behind,
      // and those need waitUntil as much as a page's reads do.
      const landing = calendars.flatMap(([, read]) => (read ? [read] : []));
      if (landing.length > 0) {
        const announced = runAsBackgroundWork(() =>
          announceWhenLanded(scope.workspaceId, landing),
        );
        if (process.env.VERCEL) waitUntil(announced);
      }
      return calendars.map(([calendar]) => calendar);
    },

    /** Forget what this instance read, for one connection after a write or for all. */
    forget(connectionId?: string) {
      for (const key of [...cache.keys()]) {
        if (!connectionId || key.startsWith(`${connectionId}:`))
          forgetEntry(key);
      }
    },
  };
}

export type ConnectedCalendarEvents = ReturnType<
  typeof createConnectedCalendarEvents
>;

export const connectedCalendarEvents = createConnectedCalendarEvents(
  composioCalendarEvents,
);
