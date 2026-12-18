import { randomUUID } from "node:crypto";
import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const {
  announceMeetingsChanged,
  deliverCalendarInvalidationsNow,
  enqueueFails,
  waitUntil,
} = vi.hoisted(() => ({
  announceMeetingsChanged: vi.fn(async () => {}),
  // Never delivers: what is in the outbox is what survives a run cut off here.
  deliverCalendarInvalidationsNow: vi.fn(async () => {}),
  enqueueFails: { now: false },
  waitUntil: vi.fn((_: Promise<unknown>) => {}),
}));
vi.mock("@/helpers/calendar-invalidation", async (load) => {
  const actual = await load<typeof import("@/helpers/calendar-invalidation")>();
  return {
    announceMeetingsChanged,
    deliverCalendarInvalidationsNow,
    enqueueMeetingsChanged: async (
      ...args: Parameters<typeof actual.enqueueMeetingsChanged>
    ) => {
      // An empty list queues nothing, so it cannot fail.
      if (enqueueFails.now && args[1].length > 0)
        throw new Error("outbox down");
      await actual.enqueueMeetingsChanged(...args);
    },
  };
});
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  waitUntil,
}));

import prisma from "@/lib/db/prisma";
import {
  COMPOSIO_TIMEOUT_MS,
  SokoBotIntegrationError,
} from "@/services/composio-integration-tools.service";
import { memoryCalendarEvents } from "@/test/calendar-events-adapter";
import { expectCoreLog } from "@/test/core-log";

import {
  CHANGE_COALESCE_MS,
  CHANGE_SYNC_GAP_MS,
  createConnectedCalendarEvents,
  STORED_FRESH_MS,
  SYNC_CALL_RESERVE_MS,
} from "./connected-calendar-events";
import {
  clearStoredCalendar,
  clearStoredCalendarsOf,
  ensureSyncRows,
  putOwnEvent,
  syncWindow,
} from "./connected-calendar-store";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const DAY = 24 * 60 * 60 * 1000;
/** A sync run with no deadline. */
const UNTIMED = { msRemaining: () => Number.POSITIVE_INFINITY };
const NOW = Date.now();
/** A week from tomorrow: inside every window this file uses. */
const RANGE = {
  from: new Date(NOW + DAY),
  to: new Date(NOW + 8 * DAY),
};
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

function event(
  id: string,
  extra: Partial<SokoBotCalendarEvent> = {},
): SokoBotCalendarEvent {
  return {
    provider: "googlecalendar",
    id,
    title: `Event ${id}`,
    startsAt: at(2),
    endsAt: at(2.05),
    allDay: false,
    location: null,
    attendees: [],
    organizer: null,
    description: null,
    link: null,
    ...extra,
  };
}

function upstream(status: number, connectionReason?: "invalid_grant") {
  return new SokoBotIntegrationError("Composio said no", "UPSTREAM", {
    operation: "GOOGLECALENDAR_EVENTS_LIST",
    status,
    ...(connectionReason ? { connectionReason } : {}),
  });
}

describe.runIf(enabled)("connected calendar sync", () => {
  const provider = memoryCalendarEvents();
  let calendars = createConnectedCalendarEvents(provider.adapter, {
    syncEnabled: () => true,
    syncUserIds: () => [ownerId, teammateId],
  });
  const ownerId = randomUUID();
  const teammateId = randomUUID();
  const organizationId = randomUUID();
  let workspaceId = "";
  let ownerBot = "";
  let teammateBot = "";
  let connection = "";
  let teammateConnection = "";

  /** The owner's own calendars: one row, the owner's connection. */
  const scope = () => ({ workspaceId, viewerId: ownerId, ownOnly: true });
  /** The events a Calendar may show: deletion marks left out. */
  const stored = (integrationId = connection) =>
    prisma.connectedCalendarEvent.findMany({
      where: { integrationId, deletedAt: null },
      orderBy: { providerEventId: "asc" },
    });
  const titles = async (integrationId = connection) =>
    (await stored(integrationId)).map(({ providerEventId, title }) => [
      providerEventId,
      title,
    ]);
  /** The connection an own write goes through. */
  const account = async (id = connection) => {
    const row = await prisma.sokoBotIntegration.findUniqueOrThrow({
      where: { id },
      select: {
        id: true,
        composioAccountId: true,
        sokoBot: { select: { userId: true } },
      },
    });
    return {
      id: row.id,
      composioAccountId: row.composioAccountId,
      ownerId: row.sokoBot.userId ?? "",
    };
  };
  /** Reconnects to another account the way finalizing does, then lets a run see it. */
  async function reconnect(id = connection) {
    await prisma.$transaction(async (tx) => {
      await tx.sokoBotIntegration.update({
        where: { id },
        data: { composioAccountId: randomUUID() },
      });
      await clearStoredCalendar([id], tx);
    });
    await ensureSyncRows([ownerId, teammateId], id);
  }
  /** A second instance with its own provider, never held. */
  function otherInstance() {
    const other = memoryCalendarEvents();
    return {
      provider: other,
      calendars: createConnectedCalendarEvents(other.adapter, {
        syncEnabled: () => true,
        syncUserIds: () => [ownerId, teammateId],
      }),
    };
  }
  /** Starts a sync run whose provider read waits until `release()`. */
  async function heldSync(options = UNTIMED) {
    const readsBefore = provider.reads.length;
    const release = provider.hold();
    const run = calendars.sync(options);
    await vi.waitFor(() =>
      expect(provider.reads.length).toBeGreaterThan(readsBefore),
    );
    return { release, run };
  }
  const syncRow = (integrationId = connection) =>
    prisma.connectedCalendarSync.findUnique({ where: { integrationId } });
  /** Makes every connection due now, as if its next sync time had come. */
  const due = () =>
    prisma.connectedCalendarSync.updateMany({
      data: { nextAttemptAt: new Date(Date.now() - 1000), leasedUntil: null },
    });

  /** The payloads queued for the workspace's open Calendars. */
  const queued = async () =>
    (
      await prisma.calendarInvalidationOutbox.findMany({
        where: {
          workspaceId,
          payload: { path: ["kind"], equals: "meetings_changed" },
        },
        select: { payload: true },
      })
    ).map(({ payload }) => payload);
  const clearQueued = () =>
    prisma.calendarInvalidationOutbox.deleteMany({ where: { workspaceId } });

  async function connect(sokoBotId: string, calendarVisibility = "BUSY") {
    return (
      await prisma.sokoBotIntegration.create({
        data: {
          sokoBotId,
          provider: "googlecalendar",
          status: "ACTIVE",
          composioAccountId: randomUUID(),
          calendarVisibility: calendarVisibility as "BUSY",
        },
      })
    ).id;
  }

  beforeAll(async () => {
    for (const id of [ownerId, teammateId])
      await prisma.user.create({
        data: {
          id,
          name: id === ownerId ? "Owner" : "Teammate",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Calendar sync",
        slug: `calendar-sync-${organizationId.slice(0, 8)}`,
        createdAt: new Date(),
      },
    });
    await prisma.member.createMany({
      data: [ownerId, teammateId].map((userId) => ({ userId, organizationId })),
    });
    workspaceId = (await prisma.workspace.create({ data: { organizationId } }))
      .id;
    const bot = async (userId: string) =>
      (
        await prisma.sokoBot.create({
          data: { userId, workspaceId, versionId: "v36", status: "RUNNING" },
        })
      ).id;
    ownerBot = await bot(ownerId);
    teammateBot = await bot(teammateId);
  });

  beforeEach(async () => {
    provider.reset();
    announceMeetingsChanged.mockClear();
    deliverCalendarInvalidationsNow.mockClear();
    enqueueFails.now = false;
    await clearQueued();
    calendars = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => [ownerId, teammateId],
    });
    connection = await connect(ownerBot);
    teammateConnection = await connect(teammateBot, "SHARED");
  });

  afterEach(async () => {
    await prisma.sokoBotIntegration.deleteMany({
      where: { sokoBotId: { in: [ownerBot, teammateBot] } },
    });
  });

  afterAll(async () => {
    await prisma.sokoBot.deleteMany({
      where: { id: { in: [ownerBot, teammateBot] } },
    });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, teammateId] } },
    });
  });

  it("is loading until the first sync lands, then reads the copy without asking the provider", async () => {
    provider.set(connection, [
      event("a", {
        organizer: "boss@example.test",
        attendeesIncomplete: true,
        contactReferences: [{ email: "x@example.test", link: "l" }],
        attendees: ["ada@example.test"],
        joinUrl: "https://meet.example/a",
        visibility: "private",
      }),
      event("declined", { declined: true }),
      event("cancelled", { status: "cancelled" }),
    ]);
    const release = provider.hold();
    const [first] = await calendars.read(scope(), RANGE, { wait: false });
    expect(first).toMatchObject({ id: connection, state: "loading" });
    release();
    // The live read and the first sync are each told when they land.
    await vi.waitFor(async () => {
      expect(announceMeetingsChanged).toHaveBeenCalledWith(workspaceId);
      expect((await syncRow())?.syncedAt).not.toBeNull();
    });

    const readsBefore = provider.reads.length;
    const [second] = await calendars.read(scope(), RANGE, { wait: false });
    expect(provider.reads).toHaveLength(readsBefore);
    expect(second?.state).toBe("read");
    // The meeting rule still drops declined and cancelled events, and only
    // the owner's fields come back: no organizer, contacts or raw details.
    expect(second?.events).toEqual([
      {
        ...event("a"),
        attendees: ["ada@example.test"],
        joinUrl: "https://meet.example/a",
        visibility: "private",
        declined: false,
      },
    ]);
    // Declined and cancelled events are stored; the rule is applied on read.
    expect((await stored()).map((row) => row.providerEventId)).toEqual([
      "a",
      "cancelled",
      "declined",
    ]);
  });

  it("answers a full read live before the first sync lands", async () => {
    provider.set(connection, [event("a")]);
    const [read] = await calendars.read(scope(), RANGE, { wait: true });
    expect(read).toMatchObject({ state: "read" });
    expect(read?.events.map((e) => e.id)).toEqual(["a"]);
    expect(provider.reads).toContainEqual({
      connectionId: connection,
      range: RANGE,
    });
  });

  it("reads a range outside the stored window live and stores none of it", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    const far = {
      from: new Date(NOW + 400 * DAY),
      to: new Date(NOW + 407 * DAY),
    };
    const readsBefore = provider.reads.length;
    const [read] = await calendars.read(scope(), far, { wait: true });
    expect(read?.state).toBe("read");
    expect(provider.reads.slice(readsBefore)).toEqual([
      { connectionId: connection, range: far },
    ]);
    expect(await stored()).toHaveLength(1);
  });

  it("syncs each connection every 15 minutes, updates and deletes from a complete read, and tells each workspace once", async () => {
    provider.set(connection, [event("a"), event("b")]);
    provider.set(teammateConnection, [event("t")]);
    const first = await calendars.sync(UNTIMED);
    expect(first).toMatchObject({ synced: 2, failed: 0, announced: 1 });
    expect(deliverCalendarInvalidationsNow).toHaveBeenCalledExactlyOnceWith(
      workspaceId,
    );
    const row = await syncRow();
    expect(row?.syncedAt).not.toBeNull();
    expect(row?.leaseId).toBeNull();
    expect(row?.nextAttemptAt.getTime()).toBeGreaterThan(
      Date.now() + 4 * 60_000,
    );

    // Not due again yet: nothing is read.
    const reads = provider.reads.length;
    expect(await calendars.sync(UNTIMED)).toMatchObject({ synced: 0 });
    expect(provider.reads).toHaveLength(reads);

    provider.set(connection, [event("a", { title: "Renamed" })]);
    await due();
    deliverCalendarInvalidationsNow.mockClear();
    await calendars.sync(UNTIMED);
    expect(
      (await stored()).map(({ providerEventId, title }) => [
        providerEventId,
        title,
      ]),
    ).toEqual([["a", "Renamed"]]);
    expect(deliverCalendarInvalidationsNow).toHaveBeenCalledExactlyOnceWith(
      workspaceId,
    );
  });

  it("queues the invalidation with the write, with no event content", async () => {
    // Both first syncs, so the next runs change one calendar only.
    await calendars.sync(UNTIMED);
    await clearQueued();
    provider.set(connection, [event("a")]);
    await due();
    await calendars.sync(UNTIMED);
    expect(await queued()).toEqual([
      {
        kind: "meetings_changed",
        workspaceId,
        calendarRevision: expect.any(Number),
        projectIds: [],
      },
    ]);

    await clearQueued();
    await due();
    await calendars.sync(UNTIMED);
    expect(await queued()).toEqual([]);

    provider.set(connection, []);
    await due();
    await calendars.sync(UNTIMED);
    expect(await queued()).toHaveLength(1);
  });

  it("stores nothing when the invalidation cannot be queued", async () => {
    expectCoreLog("warn", "A connected calendar's stored copy could not");
    await calendars.sync(UNTIMED);
    provider.set(connection, [event("a")]);
    await due();
    enqueueFails.now = true;
    expect(await calendars.sync(UNTIMED)).toMatchObject({ failed: 1 });
    expect(await stored()).toEqual([]);
  });

  it("queues an invalidation when the sweep deletes stored events, not an empty copy", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await clearQueued();
    deliverCalendarInvalidationsNow.mockClear();

    // The teammate's copy holds no events: nothing a Calendar shows goes.
    await prisma.sokoBotIntegration.update({
      where: { id: teammateConnection },
      data: { status: "REVOKED" },
    });
    expect(await calendars.sync(UNTIMED)).toMatchObject({ cleared: 1 });
    expect(await queued()).toEqual([]);

    await prisma.sokoBotIntegration.update({
      where: { id: connection },
      data: { status: "REVOKED" },
    });
    expect(await calendars.sync(UNTIMED)).toMatchObject({
      cleared: 1,
      announced: 1,
    });
    expect(await queued()).toHaveLength(1);
    expect(deliverCalendarInvalidationsNow).toHaveBeenCalledExactlyOnceWith(
      workspaceId,
    );
  });

  it("keeps a revoked copy when its invalidation cannot be queued", async () => {
    expectCoreLog("warn", "A connected calendar could not be read");
    expectCoreLog("warn", "A connected calendar's stored copy could not");
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await clearQueued();
    provider.set(connection, upstream(400, "invalid_grant"));
    await due();
    enqueueFails.now = true;
    expect(await calendars.sync(UNTIMED)).toMatchObject({ failed: 1 });
    expect(await stored()).toHaveLength(1);
    expect((await syncRow())?.syncedAt).not.toBeNull();
    expect(await queued()).toEqual([]);
  });

  it("keeps what the sweep would delete when its invalidation cannot be queued", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await clearQueued();
    await prisma.sokoBotIntegration.update({
      where: { id: connection },
      data: { status: "REVOKED" },
    });
    enqueueFails.now = true;
    await expect(calendars.sync(UNTIMED)).rejects.toThrow("outbox down");
    expect(await stored()).toHaveLength(1);
    expect(await syncRow()).not.toBeNull();
    expect(await queued()).toEqual([]);
  });

  it.each([
    ["a failing", upstream(500)],
    ["a revoked", upstream(400, "invalid_grant")],
  ])(
    "queues once for %s first sync, not for its retries",
    async (_name, error) => {
      expectCoreLog("warn", "A connected calendar could not be read");
      await calendars.sync(UNTIMED);
      await prisma.connectedCalendarSync.update({
        where: { integrationId: connection },
        data: { syncedAt: null },
      });
      await prisma.connectedCalendarEvent.deleteMany({
        where: { integrationId: connection },
      });
      await clearQueued();
      provider.set(connection, error);
      await due();
      await calendars.sync(UNTIMED);
      expect(await queued()).toHaveLength(1);

      await clearQueued();
      await due();
      expect(await calendars.sync(UNTIMED)).toMatchObject({ failed: 1 });
      expect(await queued()).toEqual([]);
    },
  );

  it("claims nothing once the sync deadline has passed", async () => {
    provider.set(connection, [event("a")]);
    expect(
      await calendars.sync({ msRemaining: () => SYNC_CALL_RESERVE_MS }),
    ).toMatchObject({ synced: 0 });
    expect(provider.reads).toEqual([]);
    expect((await syncRow())?.leasedUntil).toBeNull();
  });

  it("writes nothing and tells no one when the calendar did not change", async () => {
    provider.set(connection, [event("a"), event("b")]);
    await calendars.sync(UNTIMED);
    const before = await stored();
    await due();
    deliverCalendarInvalidationsNow.mockClear();
    await calendars.sync(UNTIMED);
    expect(await stored()).toEqual(before);
    expect(deliverCalendarInvalidationsNow).not.toHaveBeenCalled();
  });

  it("saves nothing from an incomplete read: no deletes, no prune, no freshness", async () => {
    provider.set(connection, [event("a"), event("b")]);
    await calendars.sync(UNTIMED);
    const before = await syncRow();
    // An event that has since left the window, as an older copy holds it.
    await prisma.connectedCalendarEvent.create({
      data: {
        integrationId: connection,
        providerEventId: "left",
        title: "Left the window",
        startsAt: new Date(NOW - 400 * DAY),
        endsAt: new Date(NOW - 399 * DAY),
        allDay: false,
        declined: false,
        syncedAt: new Date(NOW - DAY),
      },
    });
    provider.set(connection, [event("a", { title: "Renamed" })]);
    provider.incomplete(connection);
    await due();
    await calendars.sync(UNTIMED);
    expect(await titles()).toEqual([
      ["a", "Event a"],
      ["b", "Event b"],
      ["left", "Left the window"],
    ]);
    expect(await syncRow()).toMatchObject({
      syncedAt: before?.syncedAt,
      windowFrom: before?.windowFrom,
      failures: 1,
      lastError: "incomplete",
      leaseId: null,
    });
  });

  it("hands a connection back untouched when the run runs out of time mid-read", async () => {
    provider.set(connection, [event("a")]);
    let calls = 0;
    // Time for the claim, then too little for another provider call.
    const result = await calendars.sync({
      msRemaining: () =>
        calls++ < 1 ? Number.POSITIVE_INFINITY : SYNC_CALL_RESERVE_MS,
    });
    expect(result).toMatchObject({ synced: 0, failed: 0 });
    expect(await stored()).toEqual([]);
    expect(await syncRow()).toMatchObject({
      syncedAt: null,
      failures: 0,
      leasedUntil: null,
      leaseId: null,
    });
    // Due again at once for the next run.
    expect((await syncRow())?.nextAttemptAt.getTime()).toBeLessThanOrEqual(
      Date.now(),
    );
  });

  it.each([
    ["a rate limit", upstream(429)],
    ["a provider 5xx", upstream(503)],
    ["a 401 without an account code", upstream(401)],
    ["a timeout", new DOMException("The operation timed out", "TimeoutError")],
  ])("keeps the copy after %s and backs off", async (_, error) => {
    expectCoreLog("warn", "A connected calendar could not be read");
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    provider.set(connection, error as Error);
    await due();
    await calendars.sync(UNTIMED);
    expect(await stored()).toHaveLength(1);
    const row = await syncRow();
    expect(row).toMatchObject({ failures: 1 });
    expect(row?.syncedAt).not.toBeNull();
    expect(row?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
    // Until the next complete sync the calendar reads live, not from the copy.
    provider.set(connection, [event("b")]);
    const [read] = await calendars.read(scope(), RANGE, { wait: true });
    expect(read?.events.map((e) => e.id)).toEqual(["b"]);
  });

  it("deletes the copy at once when the provider says the grant is revoked", async () => {
    // The failed sync, then the live read that still fails.
    expectCoreLog("warn", "A connected calendar could not be read", 2);
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    provider.set(connection, upstream(400, "invalid_grant"));
    await due();
    deliverCalendarInvalidationsNow.mockClear();
    await calendars.sync(UNTIMED);
    expect(await stored()).toEqual([]);
    expect(await syncRow()).toMatchObject({
      syncedAt: null,
      failures: 1,
      lastError: "invalid_grant",
    });
    expect(deliverCalendarInvalidationsNow).toHaveBeenCalledOnce();
    const [read] = await calendars.read(scope(), RANGE, { wait: true });
    expect(read?.state).toBe("unreadable");
  });

  it("reads live while the sync has failed, and is unreadable, never free, when live fails too", async () => {
    expectCoreLog("warn", "A connected calendar could not be read", 2);
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await due();
    provider.set(connection, upstream(503));
    await calendars.sync(UNTIMED);
    expect((await syncRow())?.failures).toBe(1);
    // The copy still holds "a", but a failed sync is not read from.
    const [failing] = await calendars.read(scope(), RANGE, { wait: true });
    expect(failing).toMatchObject({ state: "unreadable", events: [] });
    calendars.forget();
    provider.set(connection, [event("b")]);
    const [live] = await calendars.read(scope(), RANGE, { wait: true });
    expect(live).toMatchObject({ state: "read" });
    expect(live?.events.map((e) => e.id)).toEqual(["b"]);
  });

  it("reads a stale copy's calendar live, not from the copy", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await prisma.connectedCalendarSync.update({
      where: { integrationId: connection },
      data: { syncedAt: new Date(Date.now() - STORED_FRESH_MS - 1000) },
    });
    provider.set(connection, [event("b")]);
    const readsBefore = provider.reads.length;
    const [read] = await calendars.read(scope(), RANGE, { wait: true });
    expect(provider.reads.slice(readsBefore)).toEqual([
      { connectionId: connection, range: RANGE },
    ]);
    expect(read).toMatchObject({ state: "read" });
    expect(read?.events.map((e) => e.id)).toEqual(["b"]);
  });

  it("answers a current copy with nothing in the range as read and empty, without the provider", async () => {
    provider.set(connection, []);
    await calendars.sync(UNTIMED);
    const readsBefore = provider.reads.length;
    const [read] = await calendars.read(scope(), RANGE, { wait: false });
    expect(provider.reads).toHaveLength(readsBefore);
    expect(read).toMatchObject({ state: "read", events: [] });
  });

  it("never answers read with the events a revocation deleted between a state check and the event read", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    provider.set(connection, [event("live")]);
    // The revocation commits right after any read of the sync state that is
    // not the event read itself: where a two-step read checked freshness.
    const findMany = prisma.connectedCalendarSync.findMany.bind(
      prisma.connectedCalendarSync,
    );
    const between = vi
      .spyOn(prisma.connectedCalendarSync, "findMany")
      .mockImplementationOnce((async (args: Parameters<typeof findMany>[0]) => {
        const states = await findMany(args);
        await prisma.$transaction([
          prisma.connectedCalendarEvent.deleteMany({
            where: { integrationId: connection },
          }),
          prisma.connectedCalendarSync.update({
            where: { integrationId: connection },
            data: { syncedAt: null, failures: 1 },
          }),
        ]);
        return states;
      }) as unknown as typeof findMany);
    try {
      const [read] = await calendars.read(scope(), RANGE, { wait: true });
      // The whole copy as it was, or live: never "read" and empty.
      expect([["a"], ["live"]]).toContainEqual(read?.events.map((e) => e.id));
    } finally {
      between.mockRestore();
    }
  });

  it("drops a calendar made private between listing and the copy read, and never reads it live with the old settings", async () => {
    provider.set(connection, [event("a")]);
    provider.set(teammateConnection, [event("t")]);
    await calendars.sync(UNTIMED);
    // A stale copy: the teammate's calendar is read live and the cache warmed.
    await prisma.connectedCalendarSync.update({
      where: { integrationId: teammateConnection },
      data: { syncedAt: new Date(Date.now() - STORED_FRESH_MS - 1000) },
    });
    const ownerView = { workspaceId, viewerId: ownerId };
    const warm = await calendars.read(ownerView, RANGE, { wait: true });
    expect(warm.map(({ id }) => id)).toContain(teammateConnection);
    // The teammate goes private just after the Calendar listed the
    // connections, before the copy is read.
    const queryRaw = prisma.$queryRaw.bind(prisma);
    const after = vi.spyOn(prisma, "$queryRaw").mockImplementationOnce((async (
      ...args: Parameters<typeof queryRaw>
    ) => {
      const rows = await queryRaw(...args);
      await prisma.sokoBotIntegration.update({
        where: { id: teammateConnection },
        data: { calendarVisibility: "PRIVATE" },
      });
      return rows;
    }) as typeof queryRaw);
    const readsBefore = provider.reads.length;
    try {
      const read = await calendars.read(ownerView, RANGE, { wait: true });
      expect(read.map(({ id }) => id)).toEqual([connection]);
    } finally {
      after.mockRestore();
    }
    expect(provider.reads.slice(readsBefore)).toEqual([]);
  });

  it("reads a stale copy live with the sharing settings as the copy read saw them", async () => {
    provider.set(teammateConnection, [event("t")]);
    await calendars.sync(UNTIMED);
    await prisma.connectedCalendarSync.update({
      where: { integrationId: teammateConnection },
      data: { syncedAt: new Date(Date.now() - STORED_FRESH_MS - 1000) },
    });
    const queryRaw = prisma.$queryRaw.bind(prisma);
    const after = vi.spyOn(prisma, "$queryRaw").mockImplementationOnce((async (
      ...args: Parameters<typeof queryRaw>
    ) => {
      const rows = await queryRaw(...args);
      await prisma.sokoBotIntegration.update({
        where: { id: teammateConnection },
        data: { calendarVisibility: "BUSY", hiddenCalendarEventIds: ["t"] },
      });
      return rows;
    }) as typeof queryRaw);
    try {
      const read = await calendars.read(
        { workspaceId, viewerId: ownerId },
        RANGE,
        { wait: false },
      );
      expect(read.find(({ id }) => id === teammateConnection)).toMatchObject({
        calendarVisibility: "BUSY",
        hiddenCalendarEventIds: ["t"],
      });
    } finally {
      after.mockRestore();
    }
  });

  it("reads a listed owner's calendar from the copy for a teammate, and an unlisted teammate's live for the owner", async () => {
    provider.set(connection, [event("a")]);
    provider.set(teammateConnection, [event("t")]);
    const ownerOnly = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => [ownerId],
    });
    await ownerOnly.sync(UNTIMED);
    expect(await syncRow(teammateConnection)).toBeNull();
    provider.set(connection, [event("changed")]);
    provider.set(teammateConnection, [event("t2")]);

    const readsBefore = provider.reads.length;
    const asTeammate = await ownerOnly.read(
      { workspaceId, viewerId: teammateId },
      RANGE,
      { wait: true },
    );
    const asOwner = await ownerOnly.read(
      { workspaceId, viewerId: ownerId },
      RANGE,
      { wait: true },
    );
    const ids = (read: typeof asOwner, id: string) =>
      read.find((calendar) => calendar.id === id)?.events.map((e) => e.id);
    // The owner's calendar is the copy for both viewers.
    expect(ids(asTeammate, connection)).toEqual(["a"]);
    expect(ids(asOwner, connection)).toEqual(["a"]);
    // The teammate's calendar is live for both, read from the provider only.
    expect(ids(asTeammate, teammateConnection)).toEqual(["t2"]);
    expect(ids(asOwner, teammateConnection)).toEqual(["t2"]);
    expect(
      provider.reads
        .slice(readsBefore)
        .every((read) => read.connectionId === teammateConnection),
    ).toBe(true);
  });

  it("tells open Calendars of a first sync while the live read's telling is under way", async () => {
    provider.set(connection, [event("a")]);
    let announced = () => {};
    announceMeetingsChanged.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          announced = resolve;
        }),
    );
    // Both are handed to waitUntil, so neither is cut off with the response.
    vi.stubEnv("VERCEL", "1");
    waitUntil.mockClear();
    try {
      const releaseSync = provider.holdWindows();
      const [first] = await calendars.read(scope(), RANGE, { wait: false });
      expect(first?.state).toBe("loading");
      expect(waitUntil).toHaveBeenCalledTimes(2);
      await vi.waitFor(() =>
        expect(announceMeetingsChanged).toHaveBeenCalledOnce(),
      );
      releaseSync();
      await vi.waitFor(() =>
        expect(deliverCalendarInvalidationsNow).toHaveBeenCalledExactlyOnceWith(
          workspaceId,
        ),
      );
      expect(await queued()).toHaveLength(1);
      announced();
      await Promise.all(waitUntil.mock.calls.map(([run]) => run));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("starts no provider call with less than one call's time left, and keeps the reserve above the call's timeout", async () => {
    expect(SYNC_CALL_RESERVE_MS).toBeGreaterThan(COMPOSIO_TIMEOUT_MS);
    provider.set(connection, [event("a")]);
    expect(
      await calendars.sync({ msRemaining: () => SYNC_CALL_RESERVE_MS }),
    ).toMatchObject({ synced: 0 });
    expect(provider.reads).toEqual([]);
  });

  it("hands back a connection whose call is in flight when the run reaches its reserve", async () => {
    provider.set(connection, [event("a")]);
    let remaining = Number.POSITIVE_INFINITY;
    const { release, run } = await heldSync({ msRemaining: () => remaining });
    remaining = SYNC_CALL_RESERVE_MS;
    release();
    expect(await run).toMatchObject({ synced: 0, failed: 0 });
    expect(await stored()).toEqual([]);
    expect(await syncRow()).toMatchObject({ failures: 0, leaseId: null });
  });

  it("records a read that stopped short after the reserve passed as a failure, not a deferral", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await due();
    provider.incomplete(connection);
    let remaining = Number.POSITIVE_INFINITY;
    const { release, run } = await heldSync({ msRemaining: () => remaining });
    remaining = SYNC_CALL_RESERVE_MS;
    release();
    expect(await run).toMatchObject({ synced: 0, failed: 1 });
    expect(await syncRow()).toMatchObject({
      failures: 1,
      lastError: "incomplete",
    });
    // A failed copy is not read: the calendar reads live.
    const readsBefore = provider.reads.length;
    await calendars.read(scope(), RANGE, { wait: true });
    expect(provider.reads.length).toBeGreaterThan(readsBefore);
  });

  it("writes no own event for an account off the list, without a transaction", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    const teammateOnly = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => [teammateId],
    });
    const transactions = vi.spyOn(prisma, "$transaction");
    try {
      await teammateOnly.recordOwnWrite(await account(), event("mine"));
      await teammateOnly.recordOwnDelete(await account(), "a");
      expect(transactions).not.toHaveBeenCalled();
    } finally {
      transactions.mockRestore();
    }
    expect(await titles()).toEqual([["a", "Event a"]]);
    // The store checks the list inside its lock as well.
    expect(
      await putOwnEvent(await account(), event("mine"), [teammateId]),
    ).toBe(false);
    expect(await titles()).toEqual([["a", "Event a"]]);
  });

  it("saves nothing from a run whose account left the list while it read", async () => {
    provider.set(connection, [event("a")]);
    let owners = [ownerId, teammateId];
    calendars = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => owners,
    });
    const { release, run } = await heldSync();
    owners = [teammateId];
    release();
    await run;
    expect(await stored()).toEqual([]);
    expect((await syncRow())?.syncedAt ?? null).toBeNull();
  });

  it("reads a healthy, fresh copy without asking the provider", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    provider.set(connection, [event("b")]);
    const readsBefore = provider.reads.length;
    const [read] = await calendars.read(scope(), RANGE, { wait: true });
    expect(provider.reads).toHaveLength(readsBefore);
    expect(read?.events.map((e) => e.id)).toEqual(["a"]);
  });

  it("moves the window forward and drops events that left it", async () => {
    const window = syncWindow(new Date());
    provider.set(connection, [
      event("old", {
        startsAt: new Date(window.from.getTime() - 2 * DAY).toISOString(),
        endsAt: new Date(window.from.getTime() - DAY).toISOString(),
      }),
      event("far", {
        startsAt: new Date(window.to.getTime() + DAY).toISOString(),
        endsAt: null,
      }),
      event("kept"),
    ]);
    await calendars.sync(UNTIMED);
    expect((await stored()).map((row) => row.providerEventId)).toEqual([
      "kept",
    ]);
    const row = await syncRow();
    expect(row?.windowFrom?.getTime()).toBeLessThanOrEqual(
      window.from.getTime() + 60_000,
    );
    expect(row?.windowTo?.getTime()).toBeGreaterThanOrEqual(
      window.to.getTime(),
    );
  });

  it("never reads a teammate's private calendar from the copy", async () => {
    provider.set(teammateConnection, [event("t")]);
    await calendars.sync(UNTIMED);
    await prisma.sokoBotIntegration.update({
      where: { id: teammateConnection },
      data: { calendarVisibility: "PRIVATE" },
    });
    const read = await calendars.read(
      { workspaceId, viewerId: ownerId },
      RANGE,
      { wait: false },
    );
    expect(read.map(({ id }) => id)).toEqual([connection]);
    const asOwner = await calendars.read(
      { workspaceId, viewerId: teammateId },
      RANGE,
      { wait: false },
    );
    expect(
      asOwner.find(({ id }) => id === teammateConnection)?.events,
    ).toHaveLength(1);
  });

  it("reads each connection once when two sync runs race", async () => {
    provider.set(connection, [event("a")]);
    provider.set(teammateConnection, [event("t")]);
    const other = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => [ownerId, teammateId],
    });
    const release = provider.hold();
    const runs = Promise.all([calendars.sync(UNTIMED), other.sync(UNTIMED)]);
    await vi.waitFor(() => expect(provider.reads).toHaveLength(2));
    release();
    await runs;
    expect(provider.reads.map((read) => read.connectionId).sort()).toEqual(
      [connection, teammateConnection].sort(),
    );
  });

  it("keeps an own write that lands while a sync reads", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await due();
    const readsBefore = provider.reads.length;
    const release = provider.hold();
    const run = calendars.sync(UNTIMED);
    await vi.waitFor(() =>
      expect(provider.reads.length).toBeGreaterThan(readsBefore),
    );
    // Written from Sokosumi after the provider answered the sync's read.
    await calendars.recordOwnWrite(await account(), event("mine"));
    release();
    await run;
    expect((await stored()).map((row) => row.providerEventId)).toEqual([
      "a",
      "mine",
    ]);
  });

  it("writes an own event only into a calendar the sync keeps, and deletes one", async () => {
    await calendars.recordOwnWrite(await account(), event("early"));
    expect(
      await prisma.connectedCalendarEvent.count({
        where: { integrationId: connection },
      }),
    ).toBe(0);
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await calendars.recordOwnWrite(await account(), event("mine"));
    await calendars.recordOwnDelete(await account(), "a");
    expect((await stored()).map((row) => row.providerEventId)).toEqual([
      "mine",
    ]);
    // The delete is a mark until the next complete read proves it gone.
    await due();
    provider.set(connection, [event("mine")]);
    await calendars.sync(UNTIMED);
    expect(
      await prisma.connectedCalendarEvent.findMany({
        where: { integrationId: connection },
        select: { providerEventId: true },
      }),
    ).toEqual([{ providerEventId: "mine" }]);
  });

  it("keeps a join link and privacy flag an own write's reply left out", async () => {
    provider.set(connection, [
      event("a", { joinUrl: "https://meet.example/a", visibility: "private" }),
    ]);
    await calendars.sync(UNTIMED);
    await calendars.recordOwnWrite(
      await account(),
      event("a", { title: "Edited" }),
    );
    expect(await stored()).toMatchObject([
      {
        title: "Edited",
        joinUrl: "https://meet.example/a",
        visibility: "private",
      },
    ]);
  });

  it("takes one Refresh press a minute, across instances", async () => {
    provider.set(connection, [event("a")]);
    const first = await calendars.refresh(connection, ownerId);
    expect(first).toMatchObject({ refreshed: true });
    const other = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => [ownerId, teammateId],
    });
    const second = await other.refresh(connection, ownerId);
    expect(second).toMatchObject({ refreshed: false });
    if (second?.refreshed !== false) throw new Error("expected a refusal");
    expect(second.retryAfterSeconds).toBeGreaterThan(0);
    expect(second.retryAfterSeconds).toBeLessThanOrEqual(60);
    await vi.waitFor(async () =>
      expect((await syncRow())?.syncedAt).not.toBeNull(),
    );
    const status = (await calendars.syncStatus(ownerId, [connection])).get(
      connection,
    );
    expect(status?.state).toBe("read");
    expect(status?.refreshAvailableAt?.getTime()).toBeGreaterThan(Date.now());
  });

  it("does nothing while the sync is off", async () => {
    const off = createConnectedCalendarEvents(provider.adapter);
    expect(await off.sync(UNTIMED)).toEqual({ enabled: false });
    expect(await off.refresh(connection, ownerId)).toBeNull();
    expect((await off.syncStatus(ownerId, [connection])).size).toBe(0);
    const readsBefore = provider.reads.length;
    const [read] = await off.read(scope(), RANGE, { wait: true });
    expect(read).toMatchObject({ state: "read" });
    expect(provider.reads.slice(readsBefore)).toEqual([
      { connectionId: connection, range: RANGE },
    ]);
    expect(await syncRow()).toBeNull();
  });

  it("leaves an account not in CONNECTED_CALENDAR_SYNC_USER_IDS as it was, and clears its copy once taken off", async () => {
    provider.set(connection, [event("a")]);
    provider.set(teammateConnection, [event("t")]);
    let owners = [ownerId, teammateId];
    const gated = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => owners,
    });
    await gated.sync(UNTIMED);
    expect(await titles()).toEqual([["a", "Event a"]]);

    owners = [teammateId];
    expect(await gated.sync(UNTIMED)).toMatchObject({ cleared: 1 });
    expect(await syncRow()).toBeNull();
    expect(await syncRow(teammateConnection)).not.toBeNull();
    expect(await gated.refresh(connection, ownerId)).toBeNull();
    expect((await gated.syncStatus(ownerId, [connection])).size).toBe(0);
    const readsBefore = provider.reads.length;
    const [read] = await gated.read(scope(), RANGE, { wait: false });
    // Live, as with the sync off, and no first sync started for it.
    expect(provider.reads.slice(readsBefore)).toEqual([
      { connectionId: connection, range: RANGE },
    ]);
    expect(read?.state).toBe("loading");
    await vi.waitFor(() => expect(announceMeetingsChanged).toHaveBeenCalled());
    expect(await syncRow()).toBeNull();
  });

  it('syncs every account with "*", and clears the copies a list no longer covers', async () => {
    provider.set(connection, [event("a")]);
    provider.set(teammateConnection, [event("t")]);
    let owners: "*" | string[] = "*";
    const everyone = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => owners,
    });
    await everyone.sync(UNTIMED);
    expect(await titles()).toEqual([["a", "Event a"]]);
    expect(await titles(teammateConnection)).toEqual([["t", "Event t"]]);
    expect((await everyone.syncStatus(ownerId, [connection])).size).toBe(1);
    const readsBefore = provider.reads.length;
    const [read] = await everyone.read(scope(), RANGE, { wait: false });
    // From the copy: no provider read.
    expect(provider.reads.length).toBe(readsBefore);
    expect(read?.state).toBe("read");

    owners = [teammateId];
    expect(await everyone.sync(UNTIMED)).toMatchObject({ cleared: 1 });
    expect(await syncRow()).toBeNull();
    expect(await syncRow(teammateConnection)).not.toBeNull();

    owners = [];
    expect(await everyone.sync(UNTIMED)).toMatchObject({ cleared: 1 });
    expect(await syncRow(teammateConnection)).toBeNull();
  });

  it("deletes the copy with the connection, on disconnect", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await prisma.sokoBotIntegration.delete({ where: { id: connection } });
    expect(await stored()).toEqual([]);
    expect(await syncRow()).toBeNull();
  });

  it("clears the copy on reconnect to another account", async () => {
    provider.set(connection, [event("a")]);
    await calendars.sync(UNTIMED);
    await prisma.$transaction((tx) => clearStoredCalendar([connection], tx));
    expect(await stored()).toEqual([]);
    expect(await syncRow()).toBeNull();
  });

  it("deletes a member's copy once they leave the workspace or the grant is revoked", async () => {
    provider.set(connection, [event("a")]);
    provider.set(teammateConnection, [event("t")]);
    await calendars.sync(UNTIMED);
    await prisma.member.deleteMany({
      where: { userId: teammateId, organizationId },
    });
    await prisma.sokoBotIntegration.update({
      where: { id: connection },
      data: { status: "REVOKED" },
    });
    try {
      expect(await calendars.sync(UNTIMED)).toMatchObject({ cleared: 2 });
      expect(await stored(teammateConnection)).toEqual([]);
      expect(await stored()).toEqual([]);
    } finally {
      await prisma.member.create({
        data: { userId: teammateId, organizationId },
      });
    }
  });

  it("deletes the copy with the account", async () => {
    const leaverId = randomUUID();
    await prisma.user.create({
      data: {
        id: leaverId,
        name: "Leaver",
        email: `${leaverId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.member.create({ data: { userId: leaverId, organizationId } });
    const bot = await prisma.sokoBot.create({
      data: {
        userId: leaverId,
        workspaceId,
        versionId: "v36",
        status: "RUNNING",
      },
    });
    const id = await connect(bot.id);
    provider.set(id, [event("a")]);
    await createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => [leaverId],
    }).sync(UNTIMED);
    expect(await stored(id)).toHaveLength(1);
    // Account deletion hard-deletes the user (user-deletion-tasks.ts).
    await prisma.user.delete({ where: { id: leaverId } });
    expect(await stored(id)).toEqual([]);
    expect(await syncRow(id)).toBeNull();
  });

  describe("races", () => {
    it("writes nothing from a read of the account a reconnect replaced", async () => {
      provider.set(connection, [event("old-account")]);
      const { release, run } = await heldSync();
      await reconnect();
      // The new account's calendar; the same run may claim it next.
      provider.set(connection, [event("new-account")]);
      release();
      await run;
      const left = await prisma.connectedCalendarEvent.findMany({
        where: { integrationId: connection },
        select: { providerEventId: true },
      });
      expect(left.map((row) => row.providerEventId)).not.toContain(
        "old-account",
      );
    });

    it("keeps the new account's copy when the replaced account's read says invalid_grant", async () => {
      expectCoreLog("warn", "A connected calendar could not be read");
      provider.set(connection, upstream(400, "invalid_grant"));
      const { release, run } = await heldSync();
      await reconnect();
      // Another instance syncs the new account meanwhile.
      const other = otherInstance();
      other.provider.set(connection, [event("new-account")]);
      await other.calendars.sync(UNTIMED);
      release();
      await run;
      expect(await titles()).toEqual([["new-account", "Event new-account"]]);
      expect(await syncRow()).toMatchObject({ failures: 0, lastError: null });
    });

    it("lets only the newest lease save once an older run outlived its lease", async () => {
      provider.set(connection, [event("stale")]);
      const { release, run } = await heldSync();
      // The older run's lease runs out; another run claims and saves.
      await prisma.connectedCalendarSync.update({
        where: { integrationId: connection },
        data: { leasedUntil: new Date(Date.now() - 1000) },
      });
      const other = otherInstance();
      other.provider.set(connection, [event("fresh")]);
      await other.calendars.sync(UNTIMED);
      release();
      await run;
      expect(await titles()).toEqual([["fresh", "Event fresh"]]);
    });

    it("leaves no events behind when a member leaves while their sync reads", async () => {
      provider.set(teammateConnection, [event("t")]);
      const { release, run } = await heldSync();
      await prisma.member.deleteMany({
        where: { userId: teammateId, organizationId },
      });
      try {
        await clearStoredCalendarsOf(teammateId, organizationId);
        release();
        await run;
        expect(
          await prisma.connectedCalendarEvent.count({
            where: { integrationId: teammateConnection },
          }),
        ).toBe(0);
        expect(await syncRow(teammateConnection)).toBeNull();
        // Nor does a later run bring the copy back.
        await calendars.sync(UNTIMED);
        expect(await syncRow(teammateConnection)).toBeNull();
      } finally {
        await prisma.member.create({
          data: { userId: teammateId, organizationId },
        });
      }
    });

    it("deletes the events with the sync row, whatever a run wrote first", async () => {
      provider.set(connection, [event("a")]);
      await calendars.sync(UNTIMED);
      await prisma.connectedCalendarSync.delete({
        where: { integrationId: connection },
      });
      expect(
        await prisma.connectedCalendarEvent.count({
          where: { integrationId: connection },
        }),
      ).toBe(0);
    });

    it("shows a member who left nothing before the sweep, and the rest still read", async () => {
      provider.set(connection, [event("a")]);
      provider.set(teammateConnection, [event("t")]);
      await calendars.sync(UNTIMED);
      await prisma.member.deleteMany({
        where: { userId: teammateId, organizationId },
      });
      try {
        const read = await calendars.read(
          { workspaceId, viewerId: ownerId },
          RANGE,
          { wait: false },
        );
        expect(read.map(({ id, state }) => [id, state])).toEqual([
          [connection, "read"],
        ]);
      } finally {
        await prisma.member.create({
          data: { userId: teammateId, organizationId },
        });
      }
    });

    it("shows nothing of a calendar made private while a full read waited for the provider", async () => {
      provider.set(connection, [event("a")]);
      provider.set(teammateConnection, [event("t")]);
      const readsBefore = provider.reads.length;
      const release = provider.hold();
      const reading = calendars.read(
        { workspaceId, viewerId: ownerId },
        RANGE,
        { wait: true },
      );
      await vi.waitFor(() =>
        expect(provider.reads.length).toBeGreaterThanOrEqual(readsBefore + 2),
      );
      await prisma.sokoBotIntegration.update({
        where: { id: teammateConnection },
        data: { calendarVisibility: "PRIVATE" },
      });
      release();
      const read = await reading;
      expect(read.map(({ id }) => id)).toEqual([connection]);
      expect(read[0]?.events).toHaveLength(1);
    });

    it("answers with the settings as they are after a full read waited for the provider", async () => {
      provider.set(teammateConnection, [event("t"), event("u")]);
      const readsBefore = provider.reads.length;
      const release = provider.hold();
      const reading = calendars.read(
        { workspaceId, viewerId: ownerId },
        RANGE,
        { wait: true },
      );
      await vi.waitFor(() =>
        expect(provider.reads.length).toBeGreaterThan(readsBefore),
      );
      await prisma.sokoBotIntegration.update({
        where: { id: teammateConnection },
        data: { calendarVisibility: "BUSY", hiddenCalendarEventIds: ["t"] },
      });
      release();
      const read = await reading;
      expect(read.find(({ id }) => id === teammateConnection)).toMatchObject({
        calendarVisibility: "BUSY",
        hiddenCalendarEventIds: ["t"],
      });
    });

    it("counts a provider failure as failed cron work, not synced", async () => {
      expectCoreLog("warn", "A connected calendar could not be read");
      provider.set(connection, upstream(503));
      provider.set(teammateConnection, [event("t")]);
      await expect(calendars.sync(UNTIMED)).resolves.toMatchObject({
        synced: 1,
        failed: 1,
      });
      provider.set(connection, [event("a")]);
      provider.incomplete(connection);
      await due();
      await expect(calendars.sync(UNTIMED)).resolves.toMatchObject({
        synced: 1,
        failed: 1,
      });
    });

    it("does not undo an own edit with a read that started before it", async () => {
      provider.set(connection, [event("a")]);
      await calendars.sync(UNTIMED);
      await due();
      // The read starts before the edit, so it answers the event as it was.
      const { release, run } = await heldSync();
      await calendars.recordOwnWrite(
        await account(),
        event("a", { title: "Edited" }),
      );
      release();
      await run;
      expect(await titles()).toEqual([["a", "Edited"]]);
    });

    it("does not bring back an own delete with a read that started before it", async () => {
      provider.set(connection, [event("a"), event("b")]);
      await calendars.sync(UNTIMED);
      await due();
      // The read starts before the deletes, so it still answers a and c.
      provider.set(connection, [event("a"), event("b"), event("c")]);
      const { release, run } = await heldSync();
      await calendars.recordOwnDelete(await account(), "a");
      // Nor one the copy never held: created and deleted while the read ran.
      await calendars.recordOwnDelete(await account(), "c");
      release();
      await run;
      expect(await titles()).toEqual([["b", "Event b"]]);
    });

    it("writes no own event through an account a reconnect replaced", async () => {
      provider.set(connection, [event("a")]);
      await calendars.sync(UNTIMED);
      const before = await account();
      await reconnect();
      await calendars.recordOwnWrite(before, event("mine"));
      await calendars.recordOwnDelete(before, "a");
      expect(
        await prisma.connectedCalendarEvent.count({
          where: { integrationId: connection },
        }),
      ).toBe(0);
    });
  });

  describe("change notifications", () => {
    /**
     * Composio's triggers as a map, and a follow-up whose waits end at once
     * as if the time had come (`wait` replaces that). `beforeCreate` runs
     * inside a trigger create, for races.
     */
    function notified(
      options: {
        on?: boolean;
        wait?: (ms: number) => Promise<void>;
        beforeCreate?: (accountId: string) => Promise<void>;
        afterCreate?: (accountId: string) => Promise<void>;
        pageSize?: number;
        beforeList?: (cursor: string | undefined, remaining: number) => void;
      } = {},
    ) {
      const triggers = new Map<string, string>();
      const sleeps: number[] = [];
      const readsAtSubscribe: number[] = [];
      let owners: string[] = [ownerId, teammateId];
      const followed = createConnectedCalendarEvents(provider.adapter, {
        syncEnabled: () => true,
        syncUserIds: () => owners,
        changes: {
          enabled: () => options.on ?? true,
          // Composio's create is an upsert: one trigger per account.
          subscribe: async ({ composioAccountId }) => {
            readsAtSubscribe.push(provider.reads.length);
            await options.beforeCreate?.(composioAccountId);
            const id =
              [...triggers].find(
                ([, held]) => held === composioAccountId,
              )?.[0] ?? `ti_${randomUUID()}`;
            triggers.set(id, composioAccountId);
            await options.afterCreate?.(composioAccountId);
            return id;
          },
          list: async (cursor, msRemaining) => {
            options.beforeList?.(cursor, msRemaining());
            const ids = [...triggers.keys()]
              .sort()
              .filter((id) => !cursor || id > cursor);
            const page = ids.slice(0, options.pageSize);
            return {
              items: page.map((id) => ({
                id,
                connectedAccountId: triggers.get(id) ?? "",
              })),
              nextCursor: page.length < ids.length ? page.at(-1) : undefined,
            };
          },
          remove: async (ids, msRemaining) => {
            const left: string[] = [];
            for (const id of ids) {
              if (msRemaining() <= 0) left.push(id);
              else triggers.delete(id);
            }
            return left;
          },
        },
        sleep: async (ms) => {
          sleeps.push(ms);
          await (options.wait ? options.wait(ms) : arrive());
        },
      });
      return {
        followed,
        triggers,
        sleeps,
        readsAtSubscribe,
        accounts: () => [...triggers.values()],
        setOwners: (next: string[]) => {
          owners = next;
        },
      };
    }
    /** The time a notified change waits for has come. */
    const arrive = () =>
      prisma.connectedCalendarSync.updateMany({
        where: {
          changeNotifiedAt: { not: null },
          nextAttemptAt: { gt: new Date() },
        },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      });
    /** A follow-up that never wakes: only what the notification wrote is under test. */
    const never = () => new Promise<void>(() => {});
    const note = async (
      calendars: ReturnType<typeof notified>["followed"],
      {
        deliveryId = `msg_${randomUUID()}`,
        provider: toolkit = "googlecalendar" as const,
        composioAccountId,
      }: {
        deliveryId?: string;
        provider?: "googlecalendar" | "outlook";
        composioAccountId?: string;
      } = {},
    ) =>
      calendars.noteChange({
        composioAccountId:
          composioAccountId ?? (await account()).composioAccountId,
        provider: toolkit,
        deliveryId,
        deliveryExpiresAt: new Date(Date.now() + 360_000),
      });
    const readsOf = (id: string, since: number) =>
      provider.reads.slice(since).filter((read) => read.connectionId === id);
    /** Waits until no follow-up still waits on the connection. */
    const settled = (id = connection) =>
      vi.waitFor(async () =>
        expect((await syncRow(id))?.changeNotifiedAt).toBeNull(),
      );

    it("asks Composio once per synced connection, only while configured", async () => {
      const off = notified({ on: false });
      await off.followed.sync(UNTIMED);
      expect(off.triggers.size).toBe(0);
      expect((await syncRow())?.changesSubscribedAt).toBeNull();

      const on = notified();
      expect(await on.followed.sync(UNTIMED)).toMatchObject({ subscribed: 2 });
      expect(on.accounts()).toContain((await account()).composioAccountId);
      await on.followed.sync(UNTIMED);
      expect(on.triggers.size).toBe(2);
    });

    it("reads the calendars before it touches Composio", async () => {
      provider.set(connection, [event("a")]);
      const { followed, readsAtSubscribe } = notified();
      const readsBefore = provider.reads.length;
      await followed.sync(UNTIMED);
      // Both calendars were read before the first trigger was asked for.
      expect(readsAtSubscribe[0]).toBe(readsBefore + 2);
    });

    it("syncs a notified calendar once it is due, and a burst is one read", async () => {
      provider.set(connection, [event("a")]);
      // The wait ends once the whole burst is in.
      let burstIn = () => {};
      const burst = new Promise<void>((resolve) => {
        burstIn = resolve;
      });
      const { followed, sleeps } = notified({
        wait: async () => {
          await burst;
          await arrive();
        },
      });
      await followed.sync(UNTIMED);
      deliverCalendarInvalidationsNow.mockClear();
      provider.set(connection, [event("a", { title: "Moved" })]);
      const readsBefore = provider.reads.length;

      expect(await note(followed)).toBe(true);
      // The rest of the burst finds the mark and does nothing.
      expect(await note(followed)).toBe(false);
      expect(await note(followed)).toBe(false);
      burstIn();
      await vi.waitFor(async () =>
        expect(await titles()).toEqual([["a", "Moved"]]),
      );
      await settled();
      expect(readsOf(connection, readsBefore)).toHaveLength(1);
      // Just synced: the wait covers the gap since that read, not only the window.
      expect(sleeps[0]).toBeGreaterThan(CHANGE_SYNC_GAP_MS - 30_000);
      expect(sleeps[0]).toBeGreaterThanOrEqual(CHANGE_COALESCE_MS - 1000);
      expect(deliverCalendarInvalidationsNow).toHaveBeenCalledWith(workspaceId);
    });

    it("does nothing for an unknown account, another provider, a calendar not synced or one backing off", async () => {
      const { followed } = notified({ wait: never });
      // Not synced yet: no sync row.
      expect(await note(followed)).toBe(false);
      await followed.sync(UNTIMED);
      expect(await note(followed, { composioAccountId: randomUUID() })).toBe(
        false,
      );
      expect(await note(followed, { provider: "outlook" })).toBe(false);
      await prisma.connectedCalendarSync.update({
        where: { integrationId: connection },
        data: { failures: 2 },
      });
      expect(await note(followed)).toBe(false);
      expect((await syncRow())?.changeNotifiedAt).toBeNull();
      // Off: nothing at all.
      const off = createConnectedCalendarEvents(provider.adapter);
      expect(await note(off)).toBe(false);
    });

    it("does nothing for a replayed delivery, also after a run claimed its change", async () => {
      const { followed } = notified({ wait: never });
      await followed.sync(UNTIMED);
      const deliveryId = `msg_${randomUUID()}`;
      expect(await note(followed, { deliveryId })).toBe(true);
      // A run reads the change and clears the mark.
      await due();
      await calendars.sync(UNTIMED);
      expect((await syncRow())?.changeNotifiedAt).toBeNull();

      expect(await note(followed, { deliveryId })).toBe(false);
      expect((await syncRow())?.changeNotifiedAt).toBeNull();
      // A new delivery still counts.
      expect(await note(followed)).toBe(true);
    });

    it("waits for coalescing in the webhook follow-up when the periodic slot is already due", async () => {
      const { followed, sleeps } = notified();
      await followed.sync(UNTIMED);
      await prisma.connectedCalendarSync.update({
        where: { integrationId: connection },
        data: {
          syncedAt: new Date(Date.now() - CHANGE_SYNC_GAP_MS - 1_000),
          nextAttemptAt: new Date(Date.now() - 1_000),
        },
      });

      expect(await note(followed)).toBe(true);
      await settled();
      expect(sleeps[0]).toBeGreaterThanOrEqual(CHANGE_COALESCE_MS - 1_000);
    });

    it("makes a change notified right after a read due only after the gap, so a run then reads nothing", async () => {
      provider.set(connection, [event("a")]);
      const { followed } = notified({ wait: never });
      await followed.sync(UNTIMED);
      const syncedAt = (await syncRow())?.syncedAt?.getTime() ?? 0;
      expect(await note(followed)).toBe(true);
      expect((await syncRow())?.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
        syncedAt + CHANGE_SYNC_GAP_MS - 1000,
      );
      const readsBefore = provider.reads.length;
      await calendars.sync(UNTIMED);
      expect(readsOf(connection, readsBefore)).toEqual([]);
    });

    it("keeps a change notified while a run reads for later, not for that run's next claim", async () => {
      provider.set(connection, [event("a")]);
      const { followed } = notified({ wait: never });
      await followed.sync(UNTIMED);
      await due();
      const readsBefore = provider.reads.length;
      const startedAt = Date.now();
      const { release, run } = await heldSync();
      expect(await note(followed)).toBe(true);
      release();
      await run;
      // The run read it once and did not take it again at once.
      expect(readsOf(connection, readsBefore)).toHaveLength(1);
      const row = await syncRow();
      expect(row?.changeNotifiedAt).not.toBeNull();
      expect(row?.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
        startedAt + CHANGE_SYNC_GAP_MS - 1000,
      );
    });

    it("does not make one connection wait for another's slow trigger", async () => {
      // The first create answers only once the second has started.
      let started = 0;
      const second = Promise.withResolvers<void>();
      const { followed } = notified({
        beforeCreate: async () => {
          if (++started === 2) second.resolve();
          else await second.promise;
        },
      });
      expect(await followed.sync(UNTIMED)).toMatchObject({ subscribed: 2 });
    });

    it("keeps one trigger per connection when a create lands after the run gave up", async () => {
      let abort = true;
      let listing = true;
      const { followed, triggers } = notified({
        afterCreate: async () => {
          if (abort) throw new Error("cancelled");
        },
        beforeList: () => {
          if (!listing) throw new Error("listing refused");
        },
      });
      expectCoreLog(
        "warn",
        "Composio did not take a calendar's change notifications",
        3,
      );
      expect(await followed.sync(UNTIMED)).toMatchObject({ subscribed: 0 });
      const first = [...triggers.keys()].sort();
      expect(first).toHaveLength(2);
      abort = false;
      // The sweep could not delete them, so the next create meets them.
      listing = false;
      expect(await followed.sync(UNTIMED)).toMatchObject({ subscribed: 2 });
      expect([...triggers.keys()].sort()).toEqual(first);
    });

    it("deletes the trigger of a member who left once the run finds its copy gone", async () => {
      const { followed, accounts, triggers } = notified();
      await followed.sync(UNTIMED);
      const { composioAccountId } = await account();
      expect(accounts()).toContain(composioAccountId);
      // Another environment's, on an account this database does not know.
      triggers.set("ti_elsewhere", "ca_elsewhere");
      await prisma.member.deleteMany({
        where: { userId: ownerId, organizationId },
      });
      try {
        await clearStoredCalendarsOf(ownerId, organizationId);
        expect(await followed.sync(UNTIMED)).toMatchObject({ unsubscribed: 1 });
        expect(accounts()).not.toContain(composioAccountId);
        expect(triggers.get("ti_elsewhere")).toBe("ca_elsewhere");
        // The teammate's stays.
        expect(accounts()).toContain(
          (await account(teammateConnection)).composioAccountId,
        );
      } finally {
        await prisma.member.create({
          data: { userId: ownerId, organizationId },
        });
      }
    });

    it("retries a trigger made during reconnect when the creating run runs out of time", async () => {
      const { composioAccountId: before } = await account();
      let remaining = Infinity;
      const { followed, accounts } = notified({
        beforeCreate: async (accountId) => {
          if (accountId !== before) return;
          await reconnect();
          remaining = 0;
        },
      });
      await followed.sync({ msRemaining: () => remaining });
      expect(accounts()).toContain(before);
      expect(await followed.sync(UNTIMED)).toMatchObject({ unsubscribed: 1 });
      expect(accounts()).not.toContain(before);
      expect(await prisma.calendarTriggerCleanup.count()).toBe(0);
    });

    it("cleans up a page before listing the next and stops at the deadline ahead of pending creates", async () => {
      const { composioAccountId } = await account();
      let remaining = SYNC_CALL_RESERVE_MS + 1;
      const cursors: (string | undefined)[] = [];
      const { followed, triggers, readsAtSubscribe, setOwners } = notified({
        pageSize: 1,
        beforeCreate: async () => {
          remaining = 0;
        },
        beforeList: (cursor, budget) => {
          cursors.push(cursor);
          if (cursor === undefined) {
            remaining = 9_000;
          } else {
            expect(triggers.has("1")).toBe(false);
            expect(budget).toBe(4_000);
            remaining = 5_000;
          }
        },
      });
      setOwners([teammateId]);
      triggers.set("1", composioAccountId);
      triggers.set("2", "ca_elsewhere");
      triggers.set("3", "ca_elsewhere");
      expect(
        await followed.sync({ msRemaining: () => remaining }),
      ).toMatchObject({
        subscribed: 0,
        unsubscribed: 1,
      });
      expect(cursors).toEqual([undefined, "1"]);
      expect(readsAtSubscribe).toEqual([]);
      expect([...triggers.keys()]).toEqual(["2", "3"]);
    });
  });
});
