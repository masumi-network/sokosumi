import type { CalendarVisibility } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { waitUntil } from "@vercel/functions";

import { getEnv } from "@/config/env";
import { announceMeetingsChanged } from "@/helpers/calendar-invalidation";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import { getRedisClient } from "@/lib/redis";
import {
  COMPOSIO_TIMEOUT_MS,
  SokoBotIntegrationError,
} from "@/services/composio-integration-tools.service";
import {
  changeWebhookSecret,
  deleteChangeTriggers,
  listChangeTriggerPage,
  subscribeChanges,
} from "@/services/connected-calendar-changes";
import {
  type CalendarProvider,
  CHANGE_COALESCE_MS,
  CHANGE_SYNC_GAP_MS,
  type ClaimedConnection,
  changeSubscriptionsOf,
  claimConnections,
  connectionJoin,
  deleteExpiredDeliveries,
  dropOwnEvent,
  type EventRange,
  ensureSyncRows,
  isCalendarProvider,
  markSubscribed,
  noteChange,
  type OwnWriteConnection,
  pressRefresh,
  putOwnEvent,
  REFRESH_EVERY_MS,
  readChangeState,
  readStoredEvents,
  readSyncStates,
  recordSyncFailure,
  releaseLease,
  SYNC_EVERY_MS,
  type SyncOwners,
  type SyncState,
  saveSync,
  storable,
  sweepUnstorable,
  syncsOwner,
  syncWindow,
  type UnsubscribedConnection,
  unsubscribedConnections,
} from "@/services/connected-calendar-store";
import {
  type ActiveIntegration,
  activeIntegrationsForBot,
  fetchCalendarEvents,
  isGrantRevoked,
  readCalendarPages,
  resolveProvider,
} from "@/services/soko-bot-integrations.service";

/**
 * Connected calendar events: the events of members' connected Google
 * Calendars and Outlooks in a range. One module owns which connections are
 * read, how far the provider is paged, the event model, the meeting rule,
 * the cache, the stored copy and its sync (ADR 0096), and what a failed read
 * means. The provider sits behind `CalendarEventsAdapter`: Composio in
 * production, memory in tests.
 */

/** A provider read is fresh for five minutes. */
const CACHE_TTL_MS = 5 * 60 * 1000;
/**
 * After that the last known events are served while they are read again in
 * the background, for at most a day; an older copy is never served.
 */
export const STALE_MAX_MS = 24 * 60 * 60 * 1000;
/**
 * The stored copy answers a Calendar read only while its sync keeps it
 * current: synced within three quarter-hour runs (one run may be deferred or
 * slow), with no failure since. Anything else reads live.
 */
export const STORED_FRESH_MS = 3 * SYNC_EVERY_MS;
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

/**
 * Provider pages a sync reads for one connection's window: 5,000 events,
 * fifteen months of a busy calendar. Past it the read is incomplete, so the
 * sync deletes nothing.
 */
const SYNC_PAGES = 20;
/** Connections one sync run claims at a time. */
const SYNC_BATCH = 10;
/**
 * A sync run starts a provider call (a claim or a page) only with this much
 * of its budget left: the longest call, then the save. The function's own
 * limit is later still, so no call outlives the run.
 */
export const SYNC_CALL_RESERVE_MS = COMPOSIO_TIMEOUT_MS + 15_000;

export { CHANGE_COALESCE_MS, CHANGE_SYNC_GAP_MS };

/**
 * Syncs one notification's follow-up may start: changes arriving while it
 * syncs are read by the next; past the last, by the quarter-hour cron.
 */
const CHANGE_PASSES = 3;
/** Rounds of one follow-up, waits for another run's hold included. */
const CHANGE_ROUNDS = 30;
/** A follow-up ends well inside the API function's 300 s limit. */
const CHANGE_BUDGET_MS = 240_000;
/** Connections the cron run asks Composio to notify about, per run. */
const SUBSCRIBE_BATCH = 20;

/** Reads one connection's events from the calendar provider; throws when it cannot. */
export interface CalendarEventsAdapter {
  /** A view's range, for a live read. */
  listEvents(
    connection: ActiveIntegration,
    range: EventRange,
  ): Promise<SokoBotCalendarEvent[]>;
  /**
   * The sync window, saying whether every page was read. Stops before any
   * page, the first too, once `shouldContinue` says the run is out of time:
   * incomplete and `deferred`, which no other stop is.
   */
  readWindow(
    connection: ActiveIntegration,
    range: EventRange,
    shouldContinue: () => boolean,
  ): Promise<{
    events: SokoBotCalendarEvent[];
    complete: boolean;
    deferred: boolean;
  }>;
}

/** Composio, paged to `PROVIDER_PAGES` of `EVENTS_PER_READ`, or `SYNC_PAGES` for a sync. */
export const composioCalendarEvents: CalendarEventsAdapter = {
  listEvents: (connection, range) =>
    fetchCalendarEvents(connection, {
      ...range,
      limit: EVENTS_PER_READ,
      pages: PROVIDER_PAGES,
    }),
  readWindow: (connection, range, shouldContinue) =>
    readCalendarPages(connection, {
      ...range,
      limit: EVENTS_PER_READ,
      pages: SYNC_PAGES,
      shouldContinue,
    }),
};

/** A short, fixed failure code for the sync row; never the provider's text. */
function failureCode(error: unknown): string {
  if (!(error instanceof SokoBotIntegrationError)) return "failed";
  return (
    error.details.connectionReason ??
    (error.details.status ? `http_${error.details.status}` : error.kind)
  ).toLowerCase();
}

/** What Connected calendars shows of a connection's sync: `null` while the sync is off. */
export interface CalendarSyncStatus {
  state: ConnectedCalendarState;
  syncedAt: Date | null;
  /** No Refresh press is taken before then. */
  refreshAvailableAt: Date | null;
}

export interface ConnectedCalendarScope {
  workspaceId: string;
  /** Reads the viewer's own calendars and teammates' that are not private. */
  viewerId: string;
  /** Only the viewer's own calendars. */
  ownOnly?: boolean;
  /** Only this Soko Bot's connections. */
  sokoBotId?: string;
  /** Only this provider's connections. */
  provider?: string;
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
  /**
   * A provider copy older than this is never an answer: the read waits for
   * the provider, and a calendar it cannot answer is `unreadable`. Without
   * it a copy up to a day old is served while it is read again.
   */
  maxAgeMs?: number;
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

/** The stored copy's state: never synced is loading, unless that failed. */
function copyState(
  sync: SyncState | undefined,
  now: Date,
): ConnectedCalendarState {
  if (sync?.syncedAt)
    // A copy a day old is not shown: a lost calendar is never free time.
    return now.getTime() - sync.syncedAt.getTime() >= STALE_MAX_MS
      ? "unreadable"
      : "read";
  return sync && sync.failures > 0 ? "unreadable" : "loading";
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

function warnSyncFailed(connectionId: string, error: unknown) {
  recordCoreWarning(
    { operation: "calendar_sync", connectionId },
    {
      message: "A connected calendar's stored copy could not be written",
      why: "Saving the sync's read or its failure failed",
      fix: "The connection is synced again once its five-minute hold ends; check the database if it repeats",
      cause: error,
    },
  );
}

function warnSubscribeFailed(connectionId: string, error: unknown) {
  recordCoreWarning(
    { operation: "calendar_changes_subscribe", connectionId },
    {
      message: "Composio did not take a calendar's change notifications",
      why: "Creating the connection's change trigger failed",
      fix: "None needed: the next sync run tries again, and the calendar still syncs every 15 minutes",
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
  sokoBotId,
  provider,
}: ConnectedCalendarScope): Promise<CalendarConnectionRow[]> {
  // A private calendar is not even read for a teammate, nor the calendar of
  // a member who left the workspace.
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
    ${connectionJoin()}
    JOIN ${sharedTable("user")} u ON u.id = b."userId"
    WHERE b."workspaceId" = ${workspaceId}::uuid
      AND ${storable()}
      ${whose}
      ${sokoBotId ? PrismaRaw.sql`AND i."sokoBotId" = ${sokoBotId}::uuid` : PrismaRaw.empty}
      ${provider ? PrismaRaw.sql`AND i.provider = ${provider}` : PrismaRaw.empty}
  `;
}

/** Composio's change triggers, behind an interface so tests need no Composio. */
export interface CalendarChangeSubscriptions {
  /** Whether change notifications are configured at all. */
  enabled(): boolean;
  /** Creates the connection's trigger within the remaining time; its id. */
  subscribe(
    connection: UnsubscribedConnection,
    msRemaining: () => number,
  ): Promise<string>;
  list(
    cursor: string | undefined,
    msRemaining: () => number,
  ): Promise<{
    items: { id: string; connectedAccountId: string }[];
    nextCursor?: string | null;
  }>;
  /** Deletes triggers within the remaining time and returns the ids left. */
  remove(triggerIds: string[], msRemaining: () => number): Promise<string[]>;
}

const noSubscriptions: CalendarChangeSubscriptions = {
  enabled: () => false,
  subscribe: async () => "",
  list: async () => ({ items: [] }),
  remove: async () => [],
};

export function createConnectedCalendarEvents(
  adapter: CalendarEventsAdapter,
  {
    /** Read the Calendar from the stored copy and sync it (ADR 0096). */
    syncEnabled = () => false,
    /** The accounts whose calendars are synced and read from the copy: empty, none; `"*"`, all. */
    syncUserIds = () => [],
    /** Provider change notifications (ADR 0089); none by default. */
    changes = noSubscriptions,
    /** Waits between a notification and its sync; a test passes a quicker one. */
    sleep = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms)),
  }: {
    syncEnabled?: () => boolean;
    syncUserIds?: () => SyncOwners;
    changes?: CalendarChangeSubscriptions;
    sleep?: (ms: number) => Promise<void>;
  } = {},
) {
  /** The accounts the sync is on for: none while it is off. */
  const syncOwners = (): SyncOwners => (syncEnabled() ? syncUserIds() : []);
  const syncsFor = (userId: string) => syncsOwner(syncOwners(), userId);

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

  /**
   * Syncs one claimed connection: whether what a Calendar shows of it
   * changed, and whether the provider failed it. Writes nothing once the run
   * lost the connection's lease.
   */
  async function syncClaimed(
    connection: ClaimedConnection,
    shouldContinue: () => boolean = () => true,
  ): Promise<{ changed: boolean; outcome: "synced" | "failed" | "deferred" }> {
    const startedAt = new Date();
    const window = syncWindow(startedAt);
    let read: Awaited<ReturnType<CalendarEventsAdapter["readWindow"]>>;
    try {
      read = await adapter.readWindow(connection, window, shouldContinue);
    } catch (error) {
      // One warning per failure streak.
      if (connection.failures === 0) warnCalendarUnread(connection.id, error);
      const revoked = isGrantRevoked(error);
      const recorded = await recordSyncFailure(
        connection,
        { code: failureCode(error), revoked },
        syncOwners(),
      );
      // A revoked copy is gone; a first read that failed is now unreadable.
      return {
        changed: recorded && (revoked || connection.syncedAt === null),
        outcome: "failed",
      };
    }
    if (!read.complete) {
      // Out of time before a page: the next run reads it again, no failure
      // counted. Never inferred from the clock: a page that failed after the
      // deadline passed is still a failure.
      if (read.deferred) {
        await releaseLease(connection);
        return { changed: false, outcome: "deferred" };
      }
      // A page cap or a later page failing: nothing proven gone or fresh.
      const recorded = await recordSyncFailure(
        connection,
        { code: "incomplete", revoked: false },
        syncOwners(),
      );
      return {
        changed: recorded && connection.syncedAt === null,
        outcome: "failed",
      };
    }
    const saved = await saveSync(
      connection,
      read.events,
      window,
      startedAt,
      syncOwners(),
    );
    return { changed: saved ?? false, outcome: "synced" };
  }

  /** Syncs one connection now unless a run holds it; `null` when one does. */
  async function syncNow(
    integrationId: string,
  ): Promise<{ changed: boolean; workspaceId: string } | null> {
    const owners = syncOwners();
    await ensureSyncRows(owners, integrationId);
    const [claimed] = await claimConnections({
      now: new Date(),
      limit: 1,
      owners,
      force: true,
      integrationId,
    });
    if (!claimed) return null;
    try {
      return {
        changed: (await syncClaimed(claimed)).changed,
        workspaceId: claimed.workspaceId,
      };
    } catch (error) {
      warnSyncFailed(integrationId, error);
      return null;
    }
  }

  /** The first sync of a connection a page read found never synced. */
  function syncFirst(integrationId: string): Promise<boolean> {
    const first = runAsBackgroundWork(async () => {
      try {
        return (await syncNow(integrationId))?.changed ?? false;
      } catch (error) {
        warnSyncFailed(integrationId, error);
        return false;
      }
    });
    // Counted like a live read, so a telling already under way goes again.
    void first.then(() => {
      landed++;
    });
    return first;
  }

  /**
   * Syncs a connection after a change notification marked it, at most
   * `CHANGE_PASSES` times while changes keep arriving. Each round waits until
   * the row says the change is due (`changeDueAt`, read afresh), or another
   * run's hold ends, and claims it only through the claim's own due check.
   */
  async function followChange(integrationId: string): Promise<void> {
    const deadline = Date.now() + CHANGE_BUDGET_MS;
    const shouldContinue = () => deadline - Date.now() > SYNC_CALL_RESERVE_MS;
    let syncs = 0;
    for (
      let round = 0;
      round < CHANGE_ROUNDS && syncs < CHANGE_PASSES;
      round++
    ) {
      const state = await readChangeState(integrationId, new Date());
      if (!state?.pending) return;
      const wait = state.leased
        ? CHANGE_COALESCE_MS
        : Math.max(0, state.dueAt.getTime() - Date.now());
      if (deadline - (Date.now() + wait) <= SYNC_CALL_RESERVE_MS) return;
      await sleep(wait);
      const [claimed] = await claimConnections({
        now: new Date(),
        limit: 1,
        owners: syncOwners(),
        integrationId,
      });
      if (!claimed) {
        // Held by another run: its save keeps the change due; wait it out.
        // Anything else (not due, backing off, gone) is the cron's.
        if ((await readChangeState(integrationId, new Date()))?.leased)
          continue;
        return;
      }
      syncs++;
      const result = await syncClaimed(claimed, shouldContinue);
      if (result.changed) {
        try {
          await announceMeetingsChanged(claimed.workspaceId);
        } catch (error) {
          warnAnnounceFailed(claimed.workspaceId, error);
        }
      }
    }
  }

  /** Leaves time after maintenance to finish database writes and return the cron response. */
  async function maintainSubscriptions(
    owners: SyncOwners,
    msRemaining: () => number,
  ): Promise<{ subscribed: number; removed: number }> {
    const cleanupTime = () => msRemaining() - 5_000;
    let subscribed = 0;
    let removed = 0;
    try {
      if (cleanupTime() > 0) {
        const pending = await prisma.calendarTriggerCleanup.findMany({
          orderBy: { id: "asc" },
          take: SUBSCRIBE_BATCH,
        });
        removed += await retryTriggerCleanup(pending.map(({ id }) => id));
      }
      let cursor: string | undefined;
      while (cleanupTime() > 0) {
        const page = await changes.list(cursor, cleanupTime);
        const held = await changeSubscriptionsOf([
          ...new Set(
            page.items.map(({ connectedAccountId }) => connectedAccountId),
          ),
        ]);
        const stale = page.items
          .filter(
            ({ connectedAccountId }) => held.get(connectedAccountId) === false,
          )
          .map(({ id }) => id);
        const left = await changes.remove(stale, cleanupTime);
        removed += stale.length - left.length;
        cursor = page.nextCursor ?? undefined;
        if (!cursor) break;
      }
    } catch (error) {
      warnSubscribeFailed("reconcile", error);
    }

    if (msRemaining() <= SYNC_CALL_RESERVE_MS) return { subscribed, removed };
    const unsubscribed = await unsubscribedConnections(owners, SUBSCRIBE_BATCH);
    // Together: a create can take a minute, and in turn one slow connection
    // would spend the time of every connection after it, run after run.
    await Promise.all(
      unsubscribed.map(async (connection) => {
        try {
          const triggerId = await changes.subscribe(connection, cleanupTime);
          if (await markSubscribed(connection, new Date())) subscribed++;
          else {
            await prisma.calendarTriggerCleanup.createMany({
              data: [{ id: triggerId }],
              skipDuplicates: true,
            });
            // Not `removed +=`: it reads the count before the await, and
            // another connection's cleanup may add to it meanwhile.
            const deleted = await retryTriggerCleanup([triggerId]);
            removed += deleted;
          }
        } catch (error) {
          warnSubscribeFailed(connection.integrationId, error);
        }
      }),
    );
    return { subscribed, removed };

    async function retryTriggerCleanup(ids: string[]): Promise<number> {
      if (ids.length === 0 || cleanupTime() <= 0) return 0;
      const left = new Set(await changes.remove(ids, cleanupTime));
      const deleted = ids.filter((id) => !left.has(id));
      if (deleted.length > 0)
        await prisma.calendarTriggerCleanup.deleteMany({
          where: { id: { in: deleted } },
        });
      return deleted.length;
    }
  }

  /**
   * Each of an owner's connections' sync status for Connected calendars;
   * empty while the sync is off for the owner.
   */
  async function syncStatus(
    ownerId: string,
    integrationIds: string[],
    now = new Date(),
  ): Promise<Map<string, CalendarSyncStatus>> {
    if (!syncsFor(ownerId)) return new Map();
    const syncs = await readSyncStates(integrationIds);
    return new Map(
      integrationIds.map((id): [string, CalendarSyncStatus] => {
        const sync = syncs.get(id);
        const pressedAt = sync?.refreshRequestedAt?.getTime();
        return [
          id,
          {
            state: copyState(sync, now),
            syncedAt: sync?.syncedAt ?? null,
            refreshAvailableAt:
              pressedAt !== undefined &&
              pressedAt + REFRESH_EVERY_MS > now.getTime()
                ? new Date(pressedAt + REFRESH_EVERY_MS)
                : null,
          },
        ];
      }),
    );
  }

  type StoredRead = Pick<ConnectedCalendar, "state" | "events"> & {
    landing: Promise<boolean> | null;
    /** The read waited for the provider, so the connection's settings may have changed. */
    waited?: boolean;
  };

  /**
   * The rows to answer for and the copy's answers among them. A listed
   * owner's row is re-read with the copy in one statement: one the viewer may
   * no longer see (made private, owner left or taken off the list) is dropped,
   * never read live with the earlier settings; the rest carry their settings
   * as of now, and those whose copy is not current read live with them. A row
   * never synced starts its first sync.
   */
  async function readStored(
    rows: CalendarConnectionRow[],
    range: EventRange,
    scope: ConnectedCalendarScope,
  ): Promise<{
    rows: CalendarConnectionRow[];
    answers: Map<string, StoredRead>;
    firsts: Promise<boolean>[];
  }> {
    const answers = new Map<string, StoredRead>();
    const firsts: Promise<boolean>[] = [];
    const owners = syncOwners();
    const listed = rows.filter((row) => syncsOwner(owners, row.ownerId));
    if (listed.length === 0) return { rows, answers, firsts };
    const stored = await readStoredEvents(
      listed.map((row) => row.id),
      range,
      scope,
      { since: new Date(Date.now() - STORED_FRESH_MS), owners },
    );
    const kept = rows.flatMap((row) => {
      if (!syncsOwner(owners, row.ownerId)) return [row];
      const now = stored.get(row.id);
      if (!now) return [];
      if (now.events)
        answers.set(row.id, {
          state: "read",
          events: now.events.filter(isMeeting),
          landing: null,
        });
      else if (now.neverSynced) firsts.push(syncFirst(row.id));
      return [
        {
          ...row,
          // A reconnect can replace the provider account between statements.
          // Cache only the account read alongside this version.
          composioAccountId: now.composioAccountId,
          connectorUserId: now.connectorUserId,
          cursor: now.cursor,
          updatedAt: now.updatedAt,
          calendarVisibility: now.calendarVisibility,
          hiddenCalendarEventIds: now.hiddenCalendarEventIds,
        },
      ];
    });
    return { rows: kept, answers, firsts };
  }

  async function readOne(
    row: CalendarConnectionRow,
    range: EventRange,
    wait: boolean,
    maxAgeMs = STALE_MAX_MS,
  ): Promise<StoredRead> {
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
    const young = (copy: CachedEvents | null): copy is CachedEvents =>
      copy !== null && Date.now() - copy.fetchedAt < maxAgeMs;
    const copy = entry.copy;
    const due = !entry.reading && now >= entry.retryAt;
    if (young(copy)) {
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
      // A refresh that failed leaves the earlier copy: too old is no answer.
      return young(entry.copy)
        ? {
            state: "read",
            events: entry.copy.events.filter(isMeeting),
            landing: null,
            waited: true,
          }
        : { state: "unreadable", events: [], landing: null, waited: true };
    }
    return {
      state: landing ? "loading" : "unreadable",
      events: [],
      landing,
    };
  }

  const api = {
    /**
     * The scope's connected calendars and their events in the range. A copy
     * under five minutes old is served as it is; an older one, up to a day,
     * is served while it is read again in the background. A calendar that
     * cannot be read is `unreadable` and the others still answer.
     */
    async read(
      scope: ConnectedCalendarScope,
      range: EventRange,
      { wait, maxAgeMs }: ReadConnectedCalendarsOptions,
    ): Promise<ConnectedCalendar[]> {
      const {
        rows,
        answers: stored,
        firsts,
      } = await readStored(await findConnections(scope), range, scope);
      const calendars = await Promise.all(
        rows.flatMap((row) => {
          const provider = row.provider;
          if (!isCalendarProvider(provider)) return [];
          const copy = stored.get(row.id);
          return (
            copy ? Promise.resolve(copy) : readOne(row, range, wait, maxAgeMs)
          ).then(
            ({
              landing,
              waited,
              ...read
            }): [ConnectedCalendar, typeof landing, boolean] => [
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
              waited ?? false,
            ],
          );
        }),
      );
      // The read answered with what it had; open Calendars hear once when the
      // rest lands. A full read leaves only refreshes of stale copies behind,
      // and those need waitUntil as much as a page's reads do.
      // A first sync reads 15 months: it is told on its own, so it never
      // holds back the live reads' message.
      const landings = [
        calendars.flatMap(([, read]) => (read ? [read] : [])),
        firsts,
      ];
      for (const landing of landings) {
        if (landing.length === 0) continue;
        const announced = runAsBackgroundWork(() =>
          announceWhenLanded(scope.workspaceId, landing),
        );
        if (process.env.VERCEL) waitUntil(announced);
      }
      if (!calendars.some(([, , waited]) => waited))
        return calendars.map(([calendar]) => calendar);
      // A wait for a sync gives the owner time to change who sees what:
      // answer with the settings and connections as they are now.
      const now = new Map(
        (await findConnections(scope)).map((row) => [row.id, row]),
      );
      return calendars.flatMap(([calendar]) => {
        const row = now.get(calendar.id);
        if (!row) return [];
        return [
          {
            ...calendar,
            calendarVisibility: row.calendarVisibility,
            hiddenCalendarEventIds: row.hiddenCalendarEventIds,
          },
        ];
      });
    },

    /** Forget what this instance read, for one connection after a write or for all. */
    forget(connectionId?: string) {
      for (const key of [...cache.keys()]) {
        if (!connectionId || key.startsWith(`${connectionId}:`))
          forgetEntry(key);
      }
    },

    /**
     * The sync run (cron `/sync/connected-calendars`): first deletes the copy
     * of every connection that may no longer be kept, then syncs each due
     * connection once and tells each workspace whose meetings changed, once.
     */
    async sync({ msRemaining }: { msRemaining: () => number }) {
      if (!syncEnabled()) return { enabled: false as const };
      const shouldContinue = () => msRemaining() > SYNC_CALL_RESERVE_MS;
      const owners = syncOwners();
      // Also clears the copy of an account taken off the list.
      const cleared = await sweepUnstorable(owners);
      await deleteExpiredDeliveries(new Date());
      await ensureSyncRows(owners);
      const changed = new Set<string>();
      let synced = 0;
      let failed = 0;
      while (shouldContinue()) {
        const batch = await claimConnections({
          now: new Date(),
          limit: SYNC_BATCH,
          owners,
        });
        if (batch.length === 0) break;
        await Promise.all(
          batch.map(async (connection) => {
            try {
              const result = await syncClaimed(connection, shouldContinue);
              if (result.changed) changed.add(connection.workspaceId);
              // A provider failure is recorded, not synced: the cron's
              // work report counts it as failed.
              if (result.outcome === "failed") failed++;
              if (result.outcome === "synced") synced++;
            } catch (error) {
              failed++;
              warnSyncFailed(connection.id, error);
            }
          }),
        );
      }
      for (const workspaceId of changed) {
        try {
          await announceMeetingsChanged(workspaceId);
        } catch (error) {
          warnAnnounceFailed(workspaceId, error);
        }
      }
      // After the reads: a slow Composio never costs a calendar its sync.
      const { subscribed, removed } = changes.enabled()
        ? await maintainSubscriptions(owners, msRemaining)
        : { subscribed: 0, removed: 0 };
      return {
        enabled: true as const,
        cleared,
        subscribed,
        unsubscribed: removed,
        synced,
        failed,
        announced: changed.size,
      };
    },

    /**
     * The Refresh action: syncs the connection now, at most once a minute.
     * Open Calendars hear when it lands. `retryAfterSeconds` when pressed
     * too soon; `null` while the sync is off for the owner.
     */
    async refresh(
      integrationId: string,
      ownerId: string,
    ): Promise<
      | { refreshed: true; status: CalendarSyncStatus }
      | { refreshed: false; retryAfterSeconds: number }
      | null
    > {
      if (!syncsFor(ownerId)) return null;
      const now = new Date();
      const limited = await pressRefresh(integrationId, now, syncOwners());
      if (limited) return { refreshed: false, ...limited };
      const run = runAsBackgroundWork(async () => {
        let workspaceId: string | undefined;
        try {
          const result = await syncNow(integrationId);
          if (!result?.changed) return;
          workspaceId = result.workspaceId;
          await announceMeetingsChanged(workspaceId);
        } catch (error) {
          if (workspaceId) warnAnnounceFailed(workspaceId, error);
          else warnSyncFailed(integrationId, error);
        }
      });
      if (process.env.VERCEL) waitUntil(run);
      const status = (await syncStatus(ownerId, [integrationId], now)).get(
        integrationId,
      );
      return {
        refreshed: true,
        status: status ?? {
          state: "loading",
          syncedAt: null,
          refreshAvailableAt: null,
        },
      };
    },

    syncStatus,

    /**
     * A change notification for the connection on `composioAccountId`: marks
     * it and, unless a notification already waits for it, syncs it in the
     * background once due. False when nothing was done (sync off, a replayed
     * delivery, an unknown or unsynced connection, backing off, already
     * waiting).
     */
    async noteChange(
      change: Parameters<typeof noteChange>[0],
    ): Promise<boolean> {
      const owners = syncOwners();
      if (owners !== "*" && owners.length === 0) return false;
      const integrationId = await noteChange(change, owners, new Date());
      if (!integrationId) return false;
      const run = runAsBackgroundWork(async () => {
        try {
          await followChange(integrationId);
        } catch (error) {
          warnSyncFailed(integrationId, error);
        }
      });
      if (process.env.VERCEL) waitUntil(run);
      return true;
    },

    /** An event Sokosumi wrote to the provider: the copy shows it before the next sync. */
    async recordOwnWrite(
      connection: OwnWriteConnection,
      event: SokoBotCalendarEvent,
    ): Promise<void> {
      // Never a lock for an account the sync is not on for.
      if (syncsFor(connection.ownerId))
        await putOwnEvent(connection, event, syncOwners());
    },

    async recordOwnDelete(
      connection: OwnWriteConnection,
      providerEventId: string,
    ): Promise<void> {
      if (syncsFor(connection.ownerId))
        await dropOwnEvent(connection, providerEventId, syncOwners());
    },
  };

  /**
   * A Soko Bot's own calendars in the range, one answer per calendar, for the
   * bot's readers that need no organizer (briefing, stand-up and end-of-day
   * rhythms): the stored copy while current, the provider otherwise, as the
   * Calendar reads, but never a provider copy older than a stored one may be
   * (`STORED_FRESH_MS`). Only the bot's own connections, as its owner sees
   * them; one the Calendar drops meanwhile (disconnected, revoked, owner
   * gone) is not read at all. A bot with no owner is outside the Calendar
   * and reads live. Writes stay live.
   */
  async function readForBot(
    sokoBotId: string,
    range: EventRange,
    provider?: string,
  ): Promise<({ events: SokoBotCalendarEvent[] } | { error: unknown })[]> {
    const [integrations, bot] = await Promise.all([
      activeIntegrationsForBot(sokoBotId, "calendar", provider),
      prisma.sokoBot.findUnique({
        where: { id: sokoBotId },
        select: { userId: true, workspaceId: true },
      }),
    ]);
    if (integrations.length === 0 || !bot) return [];
    if (!bot.userId)
      return Promise.all(
        integrations.map(async (integration) => {
          try {
            return {
              events: (await adapter.listEvents(integration, range)).filter(
                isMeeting,
              ),
            };
          } catch (error) {
            return { error };
          }
        }),
      );
    const calendars = await api.read(
      {
        workspaceId: bot.workspaceId,
        viewerId: bot.userId,
        ownOnly: true,
        sokoBotId,
        provider,
      },
      range,
      { wait: true, maxAgeMs: STORED_FRESH_MS },
    );
    return calendars.map((calendar) =>
      calendar.state === "read"
        ? { events: calendar.events }
        : {
            error: new SokoBotIntegrationError(
              "The calendar could not be read",
            ),
          },
    );
  }

  return { ...api, readForBot };
}

export type ConnectedCalendarEvents = ReturnType<
  typeof createConnectedCalendarEvents
>;

export const connectedCalendarEvents = createConnectedCalendarEvents(
  composioCalendarEvents,
  {
    syncEnabled: () => getEnv().CONNECTED_CALENDAR_SYNC_ENABLED,
    syncUserIds: () => getEnv().CONNECTED_CALENDAR_SYNC_USER_IDS,
    changes: {
      enabled: () => changeWebhookSecret() !== null,
      subscribe: subscribeChanges,
      list: listChangeTriggerPage,
      remove: deleteChangeTriggers,
    },
  },
);
