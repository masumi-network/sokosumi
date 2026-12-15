import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { v7 as uuidv7 } from "uuid";

import prisma from "@/lib/db/prisma";
import {
  type ActiveIntegration,
  resolveProvider,
} from "@/services/soko-bot-integrations.service";

/**
 * The stored copy of connected calendars (ADR 0096): the SQL behind
 * `connected-calendar-events.ts`. One `connected_calendar_sync` row per
 * connection holds the window the copy covers, when it was last complete and
 * the back-off; `connected_calendar_event` holds the events. Both are deleted
 * with the connection.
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

/** After `failures` failed attempts in a row: 2, 4, 8 … minutes, at most an hour. */
export function backoffMs(failures: number): number {
  return Math.min(MINUTE * 2 ** failures, MAX_BACKOFF_MS);
}

const utc = (at: Date) =>
  PrismaRaw.sql`${at.toISOString()}::timestamptz AT TIME ZONE 'UTC'`;

/**
 * A connection whose copy may be kept: an active calendar on a live personal
 * bot whose owner is still in the bot's workspace. `i`, `b` and `w` are the
 * integration, its bot and the bot's workspace.
 */
const storable = () => PrismaRaw.sql`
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

const connectionJoin = () => PrismaRaw.sql`
  JOIN ${sharedTable("soko_bot")} b ON b.id = i."sokoBotId"
  JOIN ${sharedTable("workspace")} w ON w.id = b."workspaceId"
`;

/** Gives every storable connection (or the one given) a sync row, due now. */
export async function ensureSyncRows(integrationId?: string): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO ${sharedTable("connected_calendar_sync")} ("integrationId", "nextAttemptAt")
    SELECT i.id, ${utc(new Date())}
    FROM ${sharedTable("soko_bot_integration")} i
    ${connectionJoin()}
    WHERE ${storable()}
      ${integrationId ? PrismaRaw.sql`AND i.id = ${integrationId}::uuid` : PrismaRaw.empty}
    ON CONFLICT ("integrationId") DO NOTHING
  `;
}

export interface ClaimedConnection extends ActiveIntegration {
  workspaceId: string;
  syncedAt: Date | null;
  failures: number;
}

/**
 * Takes due connections for one sync run each: due when `nextAttemptAt` has
 * passed, or at once with `force`, and never while another run holds it.
 * Concurrent runs skip each other's rows, so each connection is read once.
 */
export async function claimConnections(options: {
  now: Date;
  limit: number;
  force?: boolean;
  integrationId?: string;
}): Promise<ClaimedConnection[]> {
  const { now, limit, force = false, integrationId } = options;
  const rows = await prisma.$queryRaw<
    (Omit<ClaimedConnection, "provider"> & { provider: string })[]
  >`
    UPDATE ${sharedTable("connected_calendar_sync")} s
    SET "leasedUntil" = ${utc(new Date(now.getTime() + LEASE_MS))}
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
      due.failures
  `;
  return rows.map((row) => ({
    ...row,
    provider: resolveProvider(row.provider),
  }));
}

/**
 * Deletes the copy of every connection that may no longer be kept: not
 * active (the provider revoked or expired the grant), on an archived or
 * deleted bot, or whose owner left the workspace. Returns how many
 * connections it cleared.
 */
export async function sweepUnstorable(): Promise<number> {
  const rows = await prisma.$queryRaw<{ cleared: bigint }[]>`
    WITH gone AS (
      DELETE FROM ${sharedTable("connected_calendar_sync")} s
      WHERE NOT EXISTS (
        SELECT 1
        FROM ${sharedTable("soko_bot_integration")} i
        ${connectionJoin()}
        WHERE i.id = s."integrationId" AND ${storable()}
      )
      RETURNING s."integrationId"
    ), events AS (
      DELETE FROM ${sharedTable("connected_calendar_event")} e
      USING gone
      WHERE e."integrationId" = gone."integrationId"
    )
    SELECT count(*) AS cleared FROM gone
  `;
  return Number(rows[0]?.cleared ?? 0);
}

type Db = Pick<
  typeof prisma,
  "connectedCalendarEvent" | "connectedCalendarSync"
>;

/** Deletes a connection's copy and sync state; the next sync starts over. */
export async function clearStoredCalendar(
  integrationIds: string[],
  db: Db = prisma,
): Promise<void> {
  if (integrationIds.length === 0) return;
  const where = { integrationId: { in: integrationIds } };
  await db.connectedCalendarEvent.deleteMany({ where });
  await db.connectedCalendarSync.deleteMany({ where });
}

/** Deletes the copy of a member's calendars in an Organization's workspaces, for a leaver. */
export async function clearStoredCalendarsOf(
  userId: string,
  organizationId: string,
): Promise<void> {
  const where = {
    integration: { sokoBot: { userId, workspace: { organizationId } } },
  };
  await prisma.connectedCalendarEvent.deleteMany({ where });
  await prisma.connectedCalendarSync.deleteMany({ where });
}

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
 * Upserts events in one statement, writing only rows that changed. With
 * `onlyIfSynced`, writes nothing unless the connection has a stored copy.
 * Returns the rows written.
 */
async function upsertEvents(
  integrationId: string,
  events: SokoBotCalendarEvent[],
  now: Date,
  db: Pick<typeof prisma, "$executeRaw"> = prisma,
  onlyIfSynced = false,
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
  return db.$executeRaw`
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
      ${utc(now)}
    FROM jsonb_to_recordset(${JSON.stringify([...byId.values()])}::jsonb) AS x(
      id uuid, "providerEventId" text, title text, "startsAt" text, "endsAt" text,
      "allDay" boolean, location text, link text, "joinUrl" text,
      attendees jsonb, description text, "eventType" text,
      "workingLocation" text, status text, declined boolean, visibility text
    )
    ${
      onlyIfSynced
        ? PrismaRaw.sql`WHERE EXISTS (
            SELECT 1 FROM ${sharedTable("connected_calendar_sync")} s
            WHERE s."integrationId" = ${integrationId}::uuid AND s."syncedAt" IS NOT NULL
          )`
        : PrismaRaw.empty
    }
    ON CONFLICT ("integrationId", "providerEventId") DO UPDATE SET
      title = excluded.title,
      "startsAt" = excluded."startsAt",
      "endsAt" = excluded."endsAt",
      "allDay" = excluded."allDay",
      location = excluded.location,
      link = excluded.link,
      "joinUrl" = excluded."joinUrl",
      attendees = excluded.attendees,
      description = excluded.description,
      "eventType" = excluded."eventType",
      "workingLocation" = excluded."workingLocation",
      status = excluded.status,
      declined = excluded.declined,
      visibility = excluded.visibility,
      "syncedAt" = excluded."syncedAt"
    WHERE (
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
  `;
}

/**
 * Stores one sync's read. Events missing from a complete read are deleted,
 * unless written after the read started (an own write racing it); an
 * incomplete read deletes nothing. Events that left the window go either
 * way. Returns whether what a Calendar shows changed.
 */
export async function saveSync(
  connection: ClaimedConnection,
  read: { events: SokoBotCalendarEvent[]; complete: boolean },
  window: EventRange,
  startedAt: Date,
): Promise<boolean> {
  const now = new Date();
  const ids = read.events.map((event) => event.id).filter(Boolean);
  return prisma.$transaction(async (tx) => {
    const written = await upsertEvents(connection.id, read.events, now, tx);
    const missing = read.complete
      ? await tx.$executeRaw`
          DELETE FROM ${sharedTable("connected_calendar_event")}
          WHERE "integrationId" = ${connection.id}::uuid
            AND "syncedAt" < ${utc(startedAt)}
            AND NOT ("providerEventId" = ANY(${ids}::text[]))
        `
      : 0;
    const outside = await tx.connectedCalendarEvent.deleteMany({
      where: {
        integrationId: connection.id,
        OR: [
          { startsAt: { gte: window.to } },
          { endsAt: { lt: window.from } },
          { endsAt: null, startsAt: { lt: window.from } },
        ],
      },
    });
    await tx.connectedCalendarSync.update({
      where: { integrationId: connection.id },
      data: {
        windowFrom: window.from,
        windowTo: window.to,
        syncedAt: now,
        failedAt: null,
        lastError: null,
        failures: 0,
        nextAttemptAt: new Date(now.getTime() + SYNC_EVERY_MS),
        leasedUntil: null,
        truncated: !read.complete,
      },
    });
    return (
      written + missing + outside.count > 0 || connection.syncedAt === null
    );
  });
}

/**
 * Records a failed sync and backs off. A `revoked` grant also deletes the
 * copy at once; any other failure keeps it.
 */
export async function recordSyncFailure(
  connection: ClaimedConnection,
  failure: { code: string; revoked: boolean },
): Promise<void> {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    if (failure.revoked)
      await tx.connectedCalendarEvent.deleteMany({
        where: { integrationId: connection.id },
      });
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
        ...(failure.revoked
          ? {
              syncedAt: null,
              windowFrom: null,
              windowTo: null,
              truncated: false,
            }
          : {}),
      },
    });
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

/** The stored events of each connection that overlap the range, as the event model. */
export async function readStoredEvents(
  connections: { id: string; provider: string }[],
  range: EventRange,
): Promise<Map<string, SokoBotCalendarEvent[]>> {
  const byId = new Map<string, SokoBotCalendarEvent[]>(
    connections.map((connection) => [connection.id, []]),
  );
  if (connections.length === 0) return byId;
  const provider = new Map(
    connections.map(({ id, provider }) => [id, provider]),
  );
  const rows = await prisma.connectedCalendarEvent.findMany({
    where: {
      integrationId: { in: [...byId.keys()] },
      startsAt: { lt: range.to },
      OR: [
        { endsAt: { gt: range.from } },
        { endsAt: null, startsAt: { gte: range.from } },
      ],
    },
    orderBy: [{ startsAt: "asc" }, { providerEventId: "asc" }],
  });
  for (const row of rows) {
    byId.get(row.integrationId)?.push({
      provider: provider.get(row.integrationId) ?? "",
      id: row.providerEventId,
      title: row.title,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt?.toISOString() ?? null,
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
): Promise<{ retryAfterSeconds: number } | null> {
  await ensureSyncRows(integrationId);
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

/** Writes an event Sokosumi itself wrote to the provider, when the connection has a copy. */
export async function putOwnEvent(
  integrationId: string,
  event: SokoBotCalendarEvent,
): Promise<void> {
  await upsertEvents(integrationId, [event], new Date(), prisma, true);
}

export async function dropOwnEvent(
  integrationId: string,
  providerEventId: string,
): Promise<void> {
  await prisma.connectedCalendarEvent.deleteMany({
    where: { integrationId, providerEventId },
  });
}
