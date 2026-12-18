import type { CalendarVisibility } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { v7 as uuidv7 } from "uuid";

import { enqueueMeetingsChanged } from "@/helpers/calendar-invalidation";
import prisma from "@/lib/db/prisma";
import {
  type ActiveIntegration,
  resolveProvider,
} from "@/services/soko-bot-integrations.service";

/**
 * The stored copy of connected calendars (ADR 0096): the SQL behind
 * `connected-calendar-events.ts`. One `connected_calendar_sync` row per
 * connection holds the window the copy covers, when it was last complete and
 * the back-off; `connected_calendar_event` holds the events, and goes with
 * the sync row (a foreign key), which goes with the connection.
 *
 * A sync run only writes under its lease: its `leaseId` still on the sync
 * row, the connection still on the account it read and still storable, both
 * locked for the write (`holdsLease`). Reconnecting, disconnecting, a leaver
 * clean-up or a newer run therefore either waits for the write or makes it
 * write nothing. Each event row is versioned (`syncedAt`): a read only
 * overwrites what was written before it started, so it never undoes an edit
 * or a delete Sokosumi made meanwhile (`deletedAt` keeps that delete).
 */

/** The Composio toolkits whose events are meetings. */
export const CALENDAR_PROVIDERS = ["googlecalendar", "outlook"] as const;
export type CalendarProvider = (typeof CALENDAR_PROVIDERS)[number];

export function isCalendarProvider(value: string): value is CalendarProvider {
  return (CALENDAR_PROVIDERS as readonly string[]).includes(value);
}

const MINUTE = 60 * 1000;
/** A healthy connection syncs this often. */
export const SYNC_EVERY_MS = 15 * MINUTE;
/** One Refresh press per connection per minute. */
export const REFRESH_EVERY_MS = MINUTE;
/** A sync run holds its connection this long; a crashed run frees it after. */
const LEASE_MS = 5 * MINUTE;
const MAX_BACKOFF_MS = 60 * MINUTE;
/**
 * A change notification makes its connection due this long after it, so the
 * burst one edit sends (Composio, Google and Outlook each may send several)
 * is one read.
 */
export const CHANGE_COALESCE_MS = 10_000;
/** A notified change is read at least this long after the last read started. */
export const CHANGE_SYNC_GAP_MS = 60_000;

/** When a notified change may be read: after the coalescing wait and the gap since the read at `lastReadAt`. */
export function changeDueAt(now: Date, lastReadAt: Date | null): Date {
  return new Date(
    Math.max(
      now.getTime() + CHANGE_COALESCE_MS,
      (lastReadAt?.getTime() ?? 0) + CHANGE_SYNC_GAP_MS,
    ),
  );
}
/** Two syncs of a connection are at least this far apart, Refresh aside. */
const MIN_SYNC_GAP_MS = 5 * MINUTE;

export interface EventRange {
  from: Date;
  to: Date;
}

/** The range a sync stores: three months back and twelve ahead. */
export function syncWindow(now: Date): EventRange {
  const from = new Date(now);
  from.setUTCMonth(from.getUTCMonth() - 3);
  const to = new Date(now);
  to.setUTCMonth(to.getUTCMonth() + 12);
  return { from, to };
}

/**
 * When a connection synced at `now` is next due. The cron runs on the quarter
 * hour, so the due time is that run's: a sync finishing at 12:00:05 is due at
 * 12:15, not 12:15:05, which the 12:15 run would miss until 12:30.
 */
export function nextSyncAt(now: Date): Date {
  const slot =
    Math.floor((now.getTime() + SYNC_EVERY_MS) / SYNC_EVERY_MS) * SYNC_EVERY_MS;
  return new Date(Math.max(slot, now.getTime() + MIN_SYNC_GAP_MS));
}

/** After `failures` failed attempts in a row: 2, 4, 8 … minutes, at most an hour. */
export function backoffMs(failures: number): number {
  return Math.min(MINUTE * 2 ** failures, MAX_BACKOFF_MS);
}

const utc = (at: Date) =>
  PrismaRaw.sql`${at.toISOString()}::timestamptz AT TIME ZONE 'UTC'`;

/**
 * A connection whose copy may be kept, and whose calendar may be shown: an
 * active calendar on a live personal bot whose owner is still in the bot's
 * workspace. `i`, `b` and `w` are the integration, its bot and the bot's
 * workspace.
 */
export const storable = () => PrismaRaw.sql`
  i.status = 'ACTIVE'::${sharedType("SokoBotIntegrationStatus")}
  AND i.provider = ANY(${[...CALENDAR_PROVIDERS]}::text[])
  AND b."userId" IS NOT NULL
  AND b."archivedAt" IS NULL
  AND b."deletedAt" IS NULL
  AND (
    w."userId" = b."userId"
    OR EXISTS (
      SELECT 1 FROM ${sharedTable("member")} m
      WHERE m."organizationId" = w."organizationId" AND m."userId" = b."userId"
    )
  )
`;

/**
 * The accounts the sync is on for (`CONNECTED_CALENDAR_SYNC_USER_IDS`): the
 * listed user ids, or `"*"` for every account.
 */
export type SyncOwners = readonly string[] | "*";

export const syncsOwner = (owners: SyncOwners, userId: string) =>
  owners === "*" || owners.includes(userId);

/** The connection belongs to one of `owners`; `b` is its bot. */
const ownedBy = (owners: SyncOwners) =>
  owners === "*"
    ? PrismaRaw.sql`TRUE`
    : PrismaRaw.sql`b."userId" = ANY(${[...owners]}::text[])`;

export const connectionJoin = () => PrismaRaw.sql`
  JOIN ${sharedTable("soko_bot")} b ON b.id = i."sokoBotId"
  JOIN ${sharedTable("workspace")} w ON w.id = b."workspaceId"
`;

/** Gives every storable connection of `owners` (or the one given) a sync row, due now. */
export async function ensureSyncRows(
  owners: SyncOwners,
  integrationId?: string,
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO ${sharedTable("connected_calendar_sync")} ("integrationId", "nextAttemptAt")
    SELECT i.id, ${utc(new Date())}
    FROM ${sharedTable("soko_bot_integration")} i
    ${connectionJoin()}
    WHERE ${storable()}
      AND ${ownedBy(owners)}
      ${integrationId ? PrismaRaw.sql`AND i.id = ${integrationId}::uuid` : PrismaRaw.empty}
    ON CONFLICT ("integrationId") DO NOTHING
  `;
}

export interface ClaimedConnection extends ActiveIntegration {
  workspaceId: string;
  syncedAt: Date | null;
  failures: number;
  /** This run's lease; its writes count only while the sync row still holds it. */
  leaseId: string;
}

/**
 * Takes due connections for one sync run each: due when `nextAttemptAt` has
 * passed, or at once with `force`, and never while another run holds it.
 * Concurrent runs skip each other's rows, so each connection is read once.
 */
export async function claimConnections(options: {
  now: Date;
  limit: number;
  owners: SyncOwners;
  force?: boolean;
  integrationId?: string;
}): Promise<ClaimedConnection[]> {
  const { now, limit, owners, force = false, integrationId } = options;
  const rows = await prisma.$queryRaw<
    (Omit<ClaimedConnection, "provider"> & { provider: string })[]
  >`
    UPDATE ${sharedTable("connected_calendar_sync")} s
    SET "leasedUntil" = ${utc(new Date(now.getTime() + LEASE_MS))},
      "leaseId" = ${uuidv7()}::uuid,
      -- This read starts after every change notified so far.
      "changeNotifiedAt" = NULL
    FROM (
      SELECT
        s2."integrationId",
        i."sokoBotId",
        i.provider,
        i."composioAccountId",
        i."connectorUserId",
        i.cursor,
        b."workspaceId",
        s2."syncedAt",
        s2.failures
      FROM ${sharedTable("connected_calendar_sync")} s2
      JOIN ${sharedTable("soko_bot_integration")} i ON i.id = s2."integrationId"
      ${connectionJoin()}
      WHERE ${storable()}
        AND ${ownedBy(owners)}
        AND (s2."leasedUntil" IS NULL OR s2."leasedUntil" <= ${utc(now)})
        ${force ? PrismaRaw.empty : PrismaRaw.sql`AND s2."nextAttemptAt" <= ${utc(now)}`}
        ${integrationId ? PrismaRaw.sql`AND s2."integrationId" = ${integrationId}::uuid` : PrismaRaw.empty}
      ORDER BY s2."nextAttemptAt"
      LIMIT ${limit}
      FOR UPDATE OF s2 SKIP LOCKED
    ) due
    WHERE s."integrationId" = due."integrationId"
    RETURNING
      due."integrationId" AS id,
      due."sokoBotId",
      due.provider,
      due."composioAccountId",
      due."connectorUserId",
      due.cursor,
      due."workspaceId",
      due."syncedAt",
      due.failures,
      s."leaseId"
  `;
  return rows.map((row) => ({
    ...row,
    provider: resolveProvider(row.provider),
  }));
}

/**
 * Deletes the copy of every connection that may no longer be kept: not
 * active (the provider revoked or expired the grant), on an archived or
 * deleted bot, whose owner left the workspace, or whose owner is no longer
 * among `owners`. Returns how many connections it cleared, and the
 * workspaces that lost events, each with its invalidation queued.
 */
export async function sweepUnstorable(
  owners: SyncOwners,
): Promise<{ cleared: number; workspaceIds: string[] }> {
  return prisma.$transaction(async (tx) => {
    // The events go with their sync row; the outer SELECT still sees them.
    const gone = await tx.$queryRaw<
      { workspaceId: string; hadEvents: boolean }[]
    >`
      WITH gone AS (
        DELETE FROM ${sharedTable("connected_calendar_sync")} s
        WHERE NOT EXISTS (
          SELECT 1
          FROM ${sharedTable("soko_bot_integration")} i
          ${connectionJoin()}
          WHERE i.id = s."integrationId" AND ${storable()} AND ${ownedBy(owners)}
        )
        RETURNING s."integrationId"
      )
      SELECT
        b."workspaceId",
        EXISTS (
          SELECT 1 FROM ${sharedTable("connected_calendar_event")} e
          WHERE e."integrationId" = gone."integrationId" AND e."deletedAt" IS NULL
        ) AS "hadEvents"
      FROM gone
      JOIN ${sharedTable("soko_bot_integration")} i ON i.id = gone."integrationId"
      JOIN ${sharedTable("soko_bot")} b ON b.id = i."sokoBotId"
    `;
    const workspaceIds = [
      ...new Set(
        gone.filter((row) => row.hadEvents).map((row) => row.workspaceId),
      ),
    ];
    await enqueueMeetingsChanged(tx, workspaceIds);
    return { cleared: gone.length, workspaceIds };
  });
}

/**
 * Deletes a connection's copy and sync state; the next sync starts over. One
 * statement: the events go with the sync row, after any write holding it.
 */
export async function clearStoredCalendar(
  integrationIds: string[],
  db: Pick<typeof prisma, "connectedCalendarSync"> = prisma,
): Promise<void> {
  if (integrationIds.length === 0) return;
  await db.connectedCalendarSync.deleteMany({
    where: { integrationId: { in: integrationIds } },
  });
}

/** Deletes the copy of a member's calendars in an Organization's workspaces, for a leaver. */
export async function clearStoredCalendarsOf(
  userId: string,
  organizationId: string,
): Promise<void> {
  await prisma.connectedCalendarSync.deleteMany({
    where: {
      integration: { sokoBot: { userId, workspace: { organizationId } } },
    },
  });
}

type Tx = Pick<typeof prisma, "$executeRaw" | "$queryRaw">;

/**
 * Locks the connection for a write about it: still on `composioAccountId` and
 * still storable (the integration row, shared), and its sync row (for update)
 * still held by `leaseId`, or present at all without one, and its owner
 * still among `owners`. Integration first, then sync row: the order
 * reconnecting takes them in. Null when any of it changed, and then the
 * caller writes nothing; otherwise whether a change was notified since the
 * sync row was last claimed.
 */
async function lockConnection(
  tx: Tx,
  integrationId: string,
  composioAccountId: string,
  leaseId: string | null,
  owners: SyncOwners,
): Promise<{ changeNotified: boolean } | null> {
  const [connection] = await tx.$queryRaw<{ id: string }[]>`
    SELECT i.id
    FROM ${sharedTable("soko_bot_integration")} i
    ${connectionJoin()}
    WHERE i.id = ${integrationId}::uuid
      AND i."composioAccountId" = ${composioAccountId}
      AND ${storable()}
      AND ${ownedBy(owners)}
    FOR SHARE OF i
  `;
  if (!connection) return null;
  const [sync] = await tx.$queryRaw<{ changeNotifiedAt: Date | null }[]>`
    SELECT "changeNotifiedAt"
    FROM ${sharedTable("connected_calendar_sync")}
    WHERE "integrationId" = ${integrationId}::uuid
      ${leaseId === null ? PrismaRaw.empty : PrismaRaw.sql`AND "leaseId" = ${leaseId}::uuid`}
    FOR UPDATE
  `;
  return sync ? { changeNotified: sync.changeNotifiedAt !== null } : null;
}

const holdsLease = (
  tx: Tx,
  connection: ClaimedConnection,
  owners: SyncOwners,
) =>
  lockConnection(
    tx,
    connection.id,
    connection.composioAccountId,
    connection.leaseId,
    owners,
  );

/** The stored fields of an event, as written to `connected_calendar_event`. */
function storedFields(event: SokoBotCalendarEvent) {
  const startsAt = new Date(event.startsAt);
  const endsAt = event.endsAt ? new Date(event.endsAt) : null;
  if (!event.id || Number.isNaN(startsAt.getTime())) return null;
  return {
    providerEventId: event.id,
    title: event.title,
    startsAt: startsAt.toISOString(),
    endsAt:
      endsAt && !Number.isNaN(endsAt.getTime()) ? endsAt.toISOString() : null,
    allDay: event.allDay,
    location: event.location,
    link: event.link,
    joinUrl: event.joinUrl ?? null,
    attendees: event.attendees,
    description: event.description,
    eventType: event.eventType ?? null,
    workingLocation: event.workingLocation ?? null,
    status: event.status ?? null,
    declined: event.declined ?? false,
    visibility: event.visibility ?? null,
  };
}

/**
 * Upserts events in one statement as of `version`. A row is only overwritten
 * when it is older than `version`: a sync never undoes what Sokosumi wrote or
 * deleted after the sync's read started. A sync rewrites only rows that
 * changed; an own write always takes the newer version, and keeps a join link
 * or privacy flag its reply left out. Returns the rows written.
 */
async function upsertEvents(
  tx: Tx,
  integrationId: string,
  events: SokoBotCalendarEvent[],
  version: Date,
  own: boolean,
): Promise<number> {
  const byId = new Map<
    string,
    NonNullable<ReturnType<typeof storedFields>> & { id: string }
  >();
  for (const event of events) {
    const fields = storedFields(event);
    if (fields) byId.set(fields.providerEventId, { id: uuidv7(), ...fields });
  }
  if (byId.size === 0) return 0;
  const keep = (column: string) =>
    own
      ? PrismaRaw.raw(`COALESCE(excluded."${column}", t."${column}")`)
      : PrismaRaw.raw(`excluded."${column}"`);
  return tx.$executeRaw`
    INSERT INTO ${sharedTable("connected_calendar_event")} AS t (
      id, "integrationId", "providerEventId", title, "startsAt", "endsAt",
      "allDay", location, link, "joinUrl", attendees, description,
      "eventType", "workingLocation", status, declined, visibility, "syncedAt"
    )
    SELECT
      x.id,
      ${integrationId}::uuid,
      x."providerEventId",
      x.title,
      x."startsAt"::timestamptz AT TIME ZONE 'UTC',
      x."endsAt"::timestamptz AT TIME ZONE 'UTC',
      x."allDay",
      x.location,
      x.link,
      x."joinUrl",
      ARRAY(SELECT jsonb_array_elements_text(x.attendees)),
      x.description,
      x."eventType",
      x."workingLocation",
      x.status,
      x.declined,
      x.visibility,
      ${utc(version)}
    FROM jsonb_to_recordset(${JSON.stringify([...byId.values()])}::jsonb) AS x(
      id uuid, "providerEventId" text, title text, "startsAt" text, "endsAt" text,
      "allDay" boolean, location text, link text, "joinUrl" text,
      attendees jsonb, description text, "eventType" text,
      "workingLocation" text, status text, declined boolean, visibility text
    )
    ON CONFLICT ("integrationId", "providerEventId") DO UPDATE SET
      title = excluded.title,
      "startsAt" = excluded."startsAt",
      "endsAt" = excluded."endsAt",
      "allDay" = excluded."allDay",
      location = excluded.location,
      link = excluded.link,
      "joinUrl" = ${keep("joinUrl")},
      attendees = excluded.attendees,
      description = excluded.description,
      "eventType" = excluded."eventType",
      "workingLocation" = excluded."workingLocation",
      status = excluded.status,
      declined = excluded.declined,
      visibility = ${keep("visibility")},
      "syncedAt" = excluded."syncedAt",
      "deletedAt" = NULL
    WHERE ${
      own
        ? PrismaRaw.sql`t."syncedAt" <= excluded."syncedAt"`
        : PrismaRaw.sql`t."syncedAt" < excluded."syncedAt" AND (
            t."deletedAt" IS NOT NULL OR (
              t.title, t."startsAt", t."endsAt", t."allDay", t.location, t.link,
              t."joinUrl", t.attendees, t.description, t."eventType",
              t."workingLocation", t.status, t.declined, t.visibility
            ) IS DISTINCT FROM (
              excluded.title, excluded."startsAt", excluded."endsAt",
              excluded."allDay", excluded.location, excluded.link, excluded."joinUrl",
              excluded.attendees, excluded.description, excluded."eventType",
              excluded."workingLocation", excluded.status, excluded.declined,
              excluded.visibility
            )
          )`
    }
  `;
}

/**
 * Stores one sync's complete read, as of when it started, under the run's
 * lease. Events missing from it are deleted unless written after it started
 * (an own write racing it); events outside the window go whatever wrote them. An
 * incomplete read is never saved: it proves nothing gone and nothing fresh.
 * `null` when the lease was lost and nothing was written; otherwise whether
 * what a Calendar shows changed.
 */
export async function saveSync(
  connection: ClaimedConnection,
  events: SokoBotCalendarEvent[],
  window: EventRange,
  startedAt: Date,
  owners: SyncOwners,
): Promise<boolean | null> {
  const ids = events.map((event) => event.id).filter(Boolean);
  return prisma.$transaction(async (tx) => {
    const held = await holdsLease(tx, connection, owners);
    if (!held) return null;
    const written = await upsertEvents(
      tx,
      connection.id,
      events,
      startedAt,
      false,
    );
    // Missing from the read and older than it, or outside the window at all.
    const gone = await tx.$executeRaw`
      DELETE FROM ${sharedTable("connected_calendar_event")}
      WHERE "integrationId" = ${connection.id}::uuid
        AND (
          (
            "syncedAt" < ${utc(startedAt)}
            AND NOT ("providerEventId" = ANY(${ids}::text[]))
          )
          OR "startsAt" >= ${utc(window.to)}
          OR "endsAt" < ${utc(window.from)}
          OR ("endsAt" IS NULL AND "startsAt" < ${utc(window.from)})
        )
    `;
    const now = new Date();
    await tx.connectedCalendarSync.update({
      where: { integrationId: connection.id },
      data: {
        windowFrom: window.from,
        windowTo: window.to,
        // The copy is as fresh as the read's start, never fresher.
        syncedAt: startedAt,
        failedAt: null,
        lastError: null,
        failures: 0,
        // A change notified after this read started is read again, no sooner
        // than a notification would be.
        nextAttemptAt: held.changeNotified
          ? changeDueAt(now, startedAt)
          : nextSyncAt(now),
        leasedUntil: null,
        leaseId: null,
      },
    });
    const changed = written + gone > 0 || connection.syncedAt === null;
    if (changed) await enqueueMeetingsChanged(tx, [connection.workspaceId]);
    return changed;
  });
}

/**
 * Records a failed sync and backs off, under the run's lease. A `revoked`
 * grant also deletes the copy at once; any other failure keeps it. Whether
 * what a Calendar shows changed, with its invalidation queued; `false` when
 * the lease was lost and nothing was written.
 */
export async function recordSyncFailure(
  connection: ClaimedConnection,
  failure: { code: string; revoked: boolean },
  owners: SyncOwners,
): Promise<boolean> {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    if (!(await holdsLease(tx, connection, owners))) return false;
    const deleted = failure.revoked
      ? await tx.connectedCalendarEvent.deleteMany({
          where: { integrationId: connection.id },
        })
      : null;
    await tx.connectedCalendarSync.update({
      where: { integrationId: connection.id },
      data: {
        failedAt: now,
        lastError: failure.code,
        failures: { increment: 1 },
        nextAttemptAt: new Date(
          now.getTime() + backoffMs(connection.failures + 1),
        ),
        leasedUntil: null,
        leaseId: null,
        ...(failure.revoked
          ? { syncedAt: null, windowFrom: null, windowTo: null }
          : {}),
      },
    });
    // A revoked copy is gone; a first read that failed is now unreadable.
    // A retry that finds neither changes only the back-off.
    const changed =
      (connection.syncedAt === null && connection.failures === 0) ||
      (failure.revoked &&
        (connection.syncedAt !== null || (deleted?.count ?? 0) > 0));
    if (changed) await enqueueMeetingsChanged(tx, [connection.workspaceId]);
    return changed;
  });
}

/** Hands a run's connection back untouched, due again at once: the run ran out of time. */
export async function releaseLease(
  connection: ClaimedConnection,
): Promise<void> {
  await prisma.connectedCalendarSync.updateMany({
    where: { integrationId: connection.id, leaseId: connection.leaseId },
    data: { leasedUntil: null, leaseId: null },
  });
}

export interface SyncState {
  integrationId: string;
  windowFrom: Date | null;
  windowTo: Date | null;
  syncedAt: Date | null;
  failures: number;
  refreshRequestedAt: Date | null;
}

export async function readSyncStates(
  integrationIds: string[],
): Promise<Map<string, SyncState>> {
  if (integrationIds.length === 0) return new Map();
  const rows = await prisma.connectedCalendarSync.findMany({
    where: { integrationId: { in: integrationIds } },
    select: {
      integrationId: true,
      windowFrom: true,
      windowTo: true,
      syncedAt: true,
      failures: true,
      refreshRequestedAt: true,
    },
  });
  return new Map(rows.map((row) => [row.integrationId, row]));
}

/** The connection's settings now, not as an earlier statement saw them. */
interface ConnectionSnapshot
  extends Pick<
    ActiveIntegration,
    "composioAccountId" | "connectorUserId" | "cursor"
  > {
  updatedAt: Date;
  calendarVisibility: CalendarVisibility;
  hiddenCalendarEventIds: string[];
}

interface StoredEventRow extends ConnectionSnapshot {
  integrationId: string;
  provider: string;
  syncedAt: Date | null;
  failures: number | null;
  current: boolean;
  /** Null on the one row of a connection with no current event in the range. */
  providerEventId: string | null;
  title: string;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  location: string | null;
  attendees: string[];
  description: string | null;
  link: string | null;
  joinUrl: string | null;
  eventType: string | null;
  workingLocation: string | null;
  visibility: string | null;
  status: string | null;
  declined: boolean;
}

const isoText = (column: string) =>
  PrismaRaw.raw(
    `to_char(e."${column}", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "${column}"`,
  );

/** A listed connection the viewer may see, as of the statement that read it. */
export interface StoredConnection extends ConnectionSnapshot {
  /** Never synced and never failed: due a first sync. */
  neverSynced: boolean;
  /** The current copy's events in the range; `null` when the copy is not current. */
  events: SokoBotCalendarEvent[] | null;
}

/**
 * Each of the connections the viewer may see as the statement runs (still
 * storable, in the workspace, owner among `fresh.owners`, the viewer's own or
 * not private), with its settings and, when its copy is current, the stored
 * events overlapping the range: last sync complete at or after `fresh.since`,
 * no failure since, window covering the range. One statement, so who may see
 * it, its settings, the copy's state and its events are one snapshot. A
 * connection missing from the map may no longer be shown at all: it is not
 * read live either.
 */
export async function readStoredEvents(
  integrationIds: string[],
  range: EventRange,
  scope: { workspaceId: string; viewerId: string; ownOnly?: boolean },
  fresh: { since: Date; owners: SyncOwners },
): Promise<Map<string, StoredConnection>> {
  const byId = new Map<string, StoredConnection>();
  if (
    integrationIds.length === 0 ||
    (fresh.owners !== "*" && fresh.owners.length === 0)
  )
    return byId;
  const visible = scope.ownOnly
    ? PrismaRaw.sql`b."userId" = ${scope.viewerId}`
    : PrismaRaw.sql`(
        b."userId" = ${scope.viewerId}
        OR i."calendarVisibility" != 'PRIVATE'::${sharedType("CalendarVisibility")}
      )`;
  const current = PrismaRaw.sql`COALESCE(
    s."syncedAt" >= ${utc(fresh.since)}
    AND s.failures = 0
    AND s."windowFrom" <= ${utc(range.from)}
    AND s."windowTo" >= ${utc(range.to)},
    false
  )`;
  const rows = await prisma.$queryRaw<StoredEventRow[]>`
    SELECT
      i.id AS "integrationId",
      i.provider,
      i."composioAccountId",
      i."connectorUserId",
      i.cursor,
      i."updatedAt",
      i."calendarVisibility"::text AS "calendarVisibility",
      i."hiddenCalendarEventIds",
      s."syncedAt",
      s.failures,
      ${current} AS current,
      e."providerEventId",
      e.title,
      ${isoText("startsAt")},
      ${isoText("endsAt")},
      e."allDay",
      e.location,
      e.attendees,
      e.description,
      e.link,
      e."joinUrl",
      e."eventType",
      e."workingLocation",
      e.visibility,
      e.status,
      e.declined
    FROM ${sharedTable("soko_bot_integration")} i
    ${connectionJoin()}
    LEFT JOIN ${sharedTable("connected_calendar_sync")} s
      ON s."integrationId" = i.id
    LEFT JOIN ${sharedTable("connected_calendar_event")} e
      ON e."integrationId" = i.id
      AND ${current}
      AND e."deletedAt" IS NULL
      AND e."startsAt" < ${utc(range.to)}
      AND (
        e."endsAt" > ${utc(range.from)}
        OR (e."endsAt" IS NULL AND e."startsAt" >= ${utc(range.from)})
      )
    WHERE i.id = ANY(${integrationIds}::uuid[])
      AND b."workspaceId" = ${scope.workspaceId}::uuid
      AND ${storable()}
      AND ${ownedBy(fresh.owners)}
      AND ${visible}
    ORDER BY e."startsAt", e."providerEventId"
  `;
  for (const row of rows) {
    let connection = byId.get(row.integrationId);
    if (!connection) {
      connection = {
        composioAccountId: row.composioAccountId,
        connectorUserId: row.connectorUserId,
        cursor: row.cursor,
        updatedAt: row.updatedAt,
        calendarVisibility: row.calendarVisibility,
        hiddenCalendarEventIds: row.hiddenCalendarEventIds,
        neverSynced: row.syncedAt === null && !row.failures,
        events: row.current ? [] : null,
      };
      byId.set(row.integrationId, connection);
    }
    if (row.providerEventId === null || !connection.events) continue;
    connection.events.push({
      provider: row.provider,
      id: row.providerEventId,
      title: row.title,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      allDay: row.allDay,
      location: row.location,
      attendees: row.attendees,
      // Not stored: outside the fields the owner agreed to keep (ADR 0096).
      organizer: null,
      description: row.description,
      link: row.link,
      joinUrl: row.joinUrl,
      ...(row.eventType
        ? {
            eventType: row.eventType as NonNullable<
              SokoBotCalendarEvent["eventType"]
            >,
          }
        : {}),
      ...(row.workingLocation === null
        ? {}
        : { workingLocation: row.workingLocation }),
      ...(row.visibility ? { visibility: row.visibility } : {}),
      ...(row.status ? { status: row.status } : {}),
      declined: row.declined,
    });
  }
  return byId;
}

/**
 * Counts a Refresh press, at most one per connection per minute across
 * instances. Returns the seconds to wait when the press comes too soon.
 */
export async function pressRefresh(
  integrationId: string,
  now: Date,
  owners: SyncOwners,
): Promise<{ retryAfterSeconds: number } | null> {
  await ensureSyncRows(owners, integrationId);
  const since = new Date(now.getTime() - REFRESH_EVERY_MS);
  const pressed = await prisma.connectedCalendarSync.updateMany({
    where: {
      integrationId,
      OR: [
        { refreshRequestedAt: null },
        { refreshRequestedAt: { lte: since } },
      ],
    },
    data: { refreshRequestedAt: now },
  });
  if (pressed.count > 0) return null;
  const row = await prisma.connectedCalendarSync.findUnique({
    where: { integrationId },
    select: { refreshRequestedAt: true },
  });
  const last = row?.refreshRequestedAt?.getTime() ?? now.getTime();
  return {
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((last + REFRESH_EVERY_MS - now.getTime()) / 1000),
    ),
  };
}

/**
 * The connection an own write went through: it lands only while still on
 * that account and its owner is still among the accounts the sync is on for.
 */
export interface OwnWriteConnection {
  id: string;
  composioAccountId: string;
  ownerId: string;
}

/**
 * Writes an event Sokosumi itself wrote to the provider into the copy, as of
 * now, when the connection has a sync row and is still on the account written
 * through. False when it was not written.
 */
export async function putOwnEvent(
  connection: OwnWriteConnection,
  event: SokoBotCalendarEvent,
  owners: SyncOwners,
): Promise<boolean> {
  if (!syncsOwner(owners, connection.ownerId)) return false;
  return prisma.$transaction(async (tx) => {
    if (
      !(await lockConnection(
        tx,
        connection.id,
        connection.composioAccountId,
        null,
        owners,
      ))
    )
      return false;
    return (
      (await upsertEvents(tx, connection.id, [event], new Date(), true)) > 0
    );
  });
}

/**
 * Marks an event Sokosumi deleted at the provider as deleted, as of now, so a
 * read that started earlier cannot bring it back; the next complete read
 * removes the mark. Same conditions as `putOwnEvent`.
 */
export async function dropOwnEvent(
  connection: OwnWriteConnection,
  providerEventId: string,
  owners: SyncOwners,
): Promise<boolean> {
  if (!syncsOwner(owners, connection.ownerId)) return false;
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    if (
      !(await lockConnection(
        tx,
        connection.id,
        connection.composioAccountId,
        null,
        owners,
      ))
    )
      return false;
    await tx.$executeRaw`
      INSERT INTO ${sharedTable("connected_calendar_event")} AS t (
        id, "integrationId", "providerEventId", title, "startsAt", "allDay",
        attendees, declined, "syncedAt", "deletedAt"
      )
      VALUES (
        ${uuidv7()}::uuid, ${connection.id}::uuid, ${providerEventId}, '',
        ${utc(now)}, false, '{}', false, ${utc(now)}, ${utc(now)}
      )
      ON CONFLICT ("integrationId", "providerEventId") DO UPDATE SET
        "syncedAt" = excluded."syncedAt",
        "deletedAt" = excluded."deletedAt"
      WHERE t."syncedAt" <= excluded."syncedAt"
    `;
    return true;
  });
}

/**
 * Records a change notification for the connection on `composioAccountId`,
 * delivered as `deliveryId`: marked, and due once `changeDueAt` allows. One
 * statement accepts the delivery and sets the mark, so a replay of an
 * accepted delivery does nothing, and a failed write leaves it acceptable.
 * Only a storable connection of `owners` with a sync row, not backing off
 * after a failure, and not already marked: a flood writes once until the next
 * claim. The connection's id when this call set the mark, so its caller
 * follows it up.
 */
export async function noteChange(
  change: {
    composioAccountId: string;
    provider: CalendarProvider;
    deliveryId: string;
    /** When the delivery's signature window closes; a replay after it fails verification. */
    deliveryExpiresAt: Date;
  },
  owners: SyncOwners,
  now: Date,
): Promise<string | null> {
  const [row] = await prisma.$queryRaw<{ integrationId: string }[]>`
    WITH accepted AS (
      INSERT INTO ${sharedTable("composio_webhook_delivery")} (id, "expiresAt")
      VALUES (${change.deliveryId}, ${utc(change.deliveryExpiresAt)})
      ON CONFLICT (id) DO NOTHING
      RETURNING id
    )
    UPDATE ${sharedTable("connected_calendar_sync")} s
    SET "changeNotifiedAt" = ${utc(now)},
      "nextAttemptAt" = LEAST(
        s."nextAttemptAt",
        GREATEST(
          ${utc(new Date(now.getTime() + CHANGE_COALESCE_MS))},
          s."syncedAt" + make_interval(secs => ${CHANGE_SYNC_GAP_MS / 1000})
        )
      )
    FROM ${sharedTable("soko_bot_integration")} i
    ${connectionJoin()}
    WHERE EXISTS (SELECT 1 FROM accepted)
      AND i.id = s."integrationId"
      AND i."composioAccountId" = ${change.composioAccountId}
      AND i.provider = ${change.provider}
      AND ${storable()}
      AND ${ownedBy(owners)}
      AND s.failures = 0
      AND s."changeNotifiedAt" IS NULL
    RETURNING s."integrationId"
  `;
  return row?.integrationId ?? null;
}

/** Forgets deliveries whose signature window has closed. */
export async function deleteExpiredDeliveries(now: Date): Promise<number> {
  return (
    await prisma.composioWebhookDelivery.deleteMany({
      where: { expiresAt: { lt: now } },
    })
  ).count;
}

/** Whether a notified change still waits for a read, whether a run holds the connection, and when it is due. */
export async function readChangeState(
  integrationId: string,
  now: Date,
): Promise<{ pending: boolean; leased: boolean; dueAt: Date } | null> {
  const row = await prisma.connectedCalendarSync.findUnique({
    where: { integrationId },
    select: {
      changeNotifiedAt: true,
      leasedUntil: true,
      nextAttemptAt: true,
      syncedAt: true,
    },
  });
  if (!row) return null;
  return {
    pending: row.changeNotifiedAt !== null,
    leased: row.leasedUntil !== null && row.leasedUntil > now,
    dueAt: row.changeNotifiedAt
      ? new Date(
          Math.max(
            row.nextAttemptAt.getTime(),
            changeDueAt(row.changeNotifiedAt, row.syncedAt).getTime(),
          ),
        )
      : row.nextAttemptAt,
  };
}

/**
 * Of these Composio accounts, those of a connection in this database, each
 * with whether its sync row holds its change subscription. An account
 * missing from the map is not this database's: another environment on the
 * same Composio project may own its trigger.
 */
export async function changeSubscriptionsOf(
  composioAccountIds: string[],
): Promise<Map<string, boolean>> {
  if (composioAccountIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<
    { composioAccountId: string; subscribed: boolean }[]
  >`
    SELECT i."composioAccountId", s."changesSubscribedAt" IS NOT NULL AS subscribed
    FROM ${sharedTable("soko_bot_integration")} i
    LEFT JOIN ${sharedTable("connected_calendar_sync")} s
      ON s."integrationId" = i.id
    WHERE i."composioAccountId" = ANY(${composioAccountIds}::text[])
  `;
  return new Map(rows.map((row) => [row.composioAccountId, row.subscribed]));
}

export interface UnsubscribedConnection {
  integrationId: string;
  sokoBotId: string;
  provider: CalendarProvider;
  composioAccountId: string;
}

/** Synced connections of `owners` that Composio does not yet send change notifications for. */
export async function unsubscribedConnections(
  owners: SyncOwners,
  limit: number,
): Promise<UnsubscribedConnection[]> {
  return prisma.$queryRaw<UnsubscribedConnection[]>`
    SELECT s."integrationId", i."sokoBotId", i.provider, i."composioAccountId"
    FROM ${sharedTable("connected_calendar_sync")} s
    JOIN ${sharedTable("soko_bot_integration")} i ON i.id = s."integrationId"
    ${connectionJoin()}
    WHERE s."changesSubscribedAt" IS NULL
      AND ${storable()}
      AND ${ownedBy(owners)}
    -- Any order, so connections that keep failing cannot hold every place.
    ORDER BY random()
    LIMIT ${limit}
  `;
}

/** Records the subscription while the connection is still on the account it was made for. */
export async function markSubscribed(
  connection: Pick<
    UnsubscribedConnection,
    "integrationId" | "composioAccountId"
  >,
  now: Date,
): Promise<boolean> {
  const marked = await prisma.connectedCalendarSync.updateMany({
    where: {
      integrationId: connection.integrationId,
      integration: { composioAccountId: connection.composioAccountId },
    },
    data: { changesSubscribedAt: now },
  });
  return marked.count > 0;
}
