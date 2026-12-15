import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  queryRaw,
  getRedisClientMock,
  announceMeetingsChanged,
  fetchCalendarEvents,
} = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  getRedisClientMock: vi.fn(),
  announceMeetingsChanged: vi.fn(),
  fetchCalendarEvents: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ default: { $queryRaw: queryRaw } }));
vi.mock("@/lib/redis", () => ({ getRedisClient: getRedisClientMock }));
vi.mock("@/helpers/calendar-invalidation", () => ({
  announceMeetingsChanged,
}));
vi.mock("@/services/soko-bot-integrations.service", async (load) => ({
  ...(await load<object>()),
  fetchCalendarEvents,
}));

import { waitUntil } from "@vercel/functions";
import { SokoBotIntegrationError } from "@/services/composio-integration-tools.service";
import { memoryCalendarEvents } from "@/test/calendar-events-adapter";
import { expectCoreLog } from "@/test/core-log";
import {
  composioCalendarEvents,
  createConnectedCalendarEvents,
  EVENT_CACHE_EVENTS,
  EVENT_CACHE_SIZE,
  RETRY_AFTER_MS,
  STALE_MAX_MS,
} from "./connected-calendar-events";
import { nextSyncAt } from "./connected-calendar-store";
import { isGrantRevoked } from "./soko-bot-integrations.service";

const WORKSPACE = "11111111-1111-7111-8111-111111111111";
const CONNECTION = "22222222-2222-7222-8222-222222222222";
const OTHER_CONNECTION = "44444444-4444-7444-8444-444444444444";
const OWNER = "user-owner";
const MINUTE = 60 * 1000;

const event: SokoBotCalendarEvent = {
  provider: "googlecalendar",
  id: "evt-1",
  title: "Board call",
  startsAt: "2026-12-01T10:00:00.000Z",
  endsAt: "2026-12-01T11:00:00.000Z",
  allDay: false,
  location: null,
  attendees: [],
  organizer: null,
  description: null,
  link: null,
};

function row(id = CONNECTION, updatedAt = new Date(0)) {
  return {
    id,
    sokoBotId: "33333333-3333-7333-8333-333333333333",
    provider: "googlecalendar",
    composioAccountId: "acc",
    connectorUserId: null,
    cursor: null,
    updatedAt,
    calendarVisibility: "SHARED",
    hiddenCalendarEventIds: [],
    ownerId: OWNER,
    ownerName: "Patrick",
    ownerImage: null,
  };
}

/** A Redis that honours PX and NX the way the real one does. */
function sharedRedis() {
  const store = new Map<string, { value: string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = store.get(key);
    return entry && entry.expiresAt > Date.now() ? entry : undefined;
  };
  return {
    status: "ready",
    get: vi.fn(async (key: string) => live(key)?.value ?? null),
    pttl: vi.fn(async (key: string) => {
      const entry = live(key);
      return entry ? entry.expiresAt - Date.now() : -2;
    }),
    set: vi.fn(
      async (
        key: string,
        value: string,
        _px: string,
        ttl: number,
        nx?: string,
      ) => {
        if (nx && live(key)) return null;
        store.set(key, { value, expiresAt: Date.now() + ttl });
        return "OK";
      },
    ),
  };
}

const RANGE = {
  from: new Date("2026-12-01T00:00:00.000Z"),
  to: new Date("2026-12-08T00:00:00.000Z"),
};
const SCOPE = { workspaceId: WORKSPACE, viewerId: OWNER };
const PAGE = { wait: false };
const FULL = { wait: true };

const provider = memoryCalendarEvents();
let calendars = createConnectedCalendarEvents(provider.adapter);
let rows: ReturnType<typeof row>[] = [];

/** Lets background provider reads land. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  provider.reset();
  provider.set(CONNECTION, [event]);
  calendars = createConnectedCalendarEvents(provider.adapter);
  rows = [row()];
  queryRaw.mockReset();
  queryRaw.mockImplementation(async () => rows);
  getRedisClientMock.mockReset();
  getRedisClientMock.mockReturnValue(null);
  announceMeetingsChanged.mockReset();
  announceMeetingsChanged.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

it("caches only the replacement account after a reconnect between listing and the copy read", async () => {
  getRedisClientMock.mockReturnValue(sharedRedis());
  const replacement = {
    ...row(CONNECTION, new Date(1000)),
    composioAccountId: "replacement",
    connectorUserId: "new-connector",
    cursor: { calendar: "new" },
  };
  // The listing sees the old account. The copy statement sees the reconnect
  // with no current copy, so the provider must answer for the new version.
  queryRaw.mockResolvedValueOnce([row()]).mockResolvedValueOnce([
    {
      ...replacement,
      integrationId: CONNECTION,
      current: false,
      syncedAt: new Date(0),
      providerEventId: null,
    },
  ]);
  const listEvents = vi.fn(
    async ({ composioAccountId }: { composioAccountId: string }) => [
      { ...event, id: composioAccountId },
    ],
  );
  const adapter = { ...provider.adapter, listEvents };
  let enabled = true;
  const reader = createConnectedCalendarEvents(adapter, {
    syncEnabled: () => enabled,
    syncUserIds: () => [OWNER],
  });
  queryRaw.mockResolvedValue([replacement]);
  await reader.read(SCOPE, RANGE, FULL);
  enabled = false;
  // Subsequent live reads use the replacement version from the listing.
  for (const instance of [reader, createConnectedCalendarEvents(adapter)]) {
    const [cached] = await instance.read(SCOPE, RANGE, FULL);
    expect(cached?.events.map(({ id }) => id)).toEqual(["replacement"]);
  }
  expect(listEvents).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      composioAccountId: replacement.composioAccountId,
      connectorUserId: replacement.connectorUserId,
      cursor: replacement.cursor,
    }),
    RANGE,
  );
});

describe("a page read", () => {
  it("never waits on the provider: a calendar with nothing saved is loading, and open Calendars hear when it lands", async () => {
    const release = provider.hold();
    const [first] = await calendars.read(SCOPE, RANGE, PAGE);
    expect(first).toMatchObject({ id: CONNECTION, state: "loading" });
    expect(first?.events).toEqual([]);
    expect(announceMeetingsChanged).not.toHaveBeenCalled();

    release();
    await settle();
    expect(announceMeetingsChanged).toHaveBeenCalledExactlyOnceWith(WORKSPACE);
    const [second] = await calendars.read(SCOPE, RANGE, PAGE);
    expect(second).toMatchObject({
      state: "read",
      owner: { id: OWNER, name: "Patrick", image: null },
      provider: "googlecalendar",
    });
    expect(second?.events).toEqual([event]);
    expect(provider.reads).toHaveLength(1);
  });

  it("tells open Calendars once when all the calendars a page waits for land", async () => {
    rows = [row(), row(OTHER_CONNECTION)];
    const release = provider.hold();
    await calendars.read(SCOPE, RANGE, PAGE);
    // A second page read joins the same reads; it is told by the same message.
    await calendars.read(SCOPE, RANGE, PAGE);
    release();
    await settle();
    expect(announceMeetingsChanged).toHaveBeenCalledExactlyOnceWith(WORKSPACE);
  });

  it("tells open Calendars again when a range lands while they are being told", async () => {
    let told = () => {};
    announceMeetingsChanged.mockImplementationOnce(
      () => new Promise<void>((resolve) => (told = resolve)),
    );
    await calendars.read(SCOPE, RANGE, PAGE);
    await settle();
    expect(announceMeetingsChanged).toHaveBeenCalledTimes(1);

    // A Calendar may have re-read on the first message before this range landed.
    const later = { from: RANGE.to, to: new Date("2026-12-15T00:00:00.000Z") };
    await calendars.read(SCOPE, later, PAGE);
    await settle();
    told();
    await settle();
    expect(announceMeetingsChanged).toHaveBeenCalledTimes(2);
  });

  it("reports a calendar the provider refuses as unreadable, never as free, and tries again after a minute", async () => {
    expectCoreLog("warn", "A connected calendar could not be read");
    provider.set(CONNECTION, new Error("provider down"));
    rows = [row(), row(OTHER_CONNECTION)];
    provider.set(OTHER_CONNECTION, [{ ...event, id: "evt-2" }]);
    await calendars.read(SCOPE, RANGE, PAGE);
    await settle();
    // The failure is news to an open Calendar: its loading line changes.
    expect(announceMeetingsChanged).toHaveBeenCalled();

    const read = await calendars.read(SCOPE, RANGE, PAGE);
    expect(read.map((calendar) => calendar.state)).toEqual([
      "unreadable",
      "read",
    ]);
    expect(provider.reads).toHaveLength(2);

    vi.advanceTimersByTime(RETRY_AFTER_MS);
    provider.set(CONNECTION, [event]);
    const [retried] = await calendars.read(SCOPE, RANGE, PAGE);
    expect(retried?.state).toBe("loading");
    await settle();
    expect((await calendars.read(SCOPE, RANGE, PAGE))[0]?.state).toBe("read");
  });
});

describe("a full read", () => {
  it("waits for the provider and answers every calendar, an unreadable one marked so", async () => {
    expectCoreLog("warn", "A connected calendar could not be read");
    rows = [row(), row(OTHER_CONNECTION)];
    provider.set(OTHER_CONNECTION, new Error("provider down"));
    const read = await calendars.read(SCOPE, RANGE, FULL);
    expect(read.map((calendar) => [calendar.id, calendar.state])).toEqual([
      [CONNECTION, "read"],
      [OTHER_CONNECTION, "unreadable"],
    ]);
    expect(read[0]?.events).toEqual([event]);
    // Nobody was shown it loading, so no open Calendar is told.
    expect(announceMeetingsChanged).not.toHaveBeenCalled();
  });

  it("hands the refresh of a stale copy to waitUntil, though it does not wait for it", async () => {
    vi.stubEnv("VERCEL", "1");
    try {
      await calendars.read(SCOPE, RANGE, FULL);
      vi.advanceTimersByTime(10 * MINUTE);
      vi.mocked(waitUntil).mockClear();
      const release = provider.hold();
      const [stale] = await calendars.read(SCOPE, RANGE, FULL);
      expect(stale?.state).toBe("read");
      expect(provider.reads).toHaveLength(2);
      expect(waitUntil).toHaveBeenCalledTimes(1);
      const owned = vi.mocked(waitUntil).mock.calls[0]?.[0];
      let landed = false;
      void owned?.then(() => (landed = true));
      await settle();
      expect(landed).toBe(false);
      release();
      await settle();
      expect(landed).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("joins a read a page already started", async () => {
    const release = provider.hold();
    await calendars.read(SCOPE, RANGE, PAGE);
    const full = calendars.read(SCOPE, RANGE, FULL);
    release();
    expect((await full)[0]?.events).toEqual([event]);
    expect(provider.reads).toHaveLength(1);
  });
});

it("never gives a declined or cancelled event", async () => {
  provider.set(CONNECTION, [
    event,
    { ...event, id: "declined", declined: true },
    { ...event, id: "cancelled", status: "cancelled" },
  ]);
  const [calendar] = await calendars.read(SCOPE, RANGE, FULL);
  expect(calendar?.events.map(({ id }) => id)).toEqual(["evt-1"]);
});

describe("freshness", () => {
  it("reads each connection once per five minutes for the same range", async () => {
    await calendars.read(SCOPE, RANGE, FULL);
    await calendars.read(SCOPE, RANGE, PAGE);
    expect(provider.reads).toHaveLength(1);
    expect(provider.reads[0]?.range).toEqual(RANGE);
  });

  it("serves the last known events once they are five minutes old and reads them again behind the read", async () => {
    await calendars.read(SCOPE, RANGE, PAGE);
    await settle();
    announceMeetingsChanged.mockClear();

    vi.advanceTimersByTime(60 * MINUTE);
    provider.set(CONNECTION, [{ ...event, title: "Board call (moved)" }]);
    const release = provider.hold();
    const [stale] = await calendars.read(SCOPE, RANGE, PAGE);
    expect(stale?.events[0]?.title).toBe("Board call");
    await calendars.read(SCOPE, RANGE, PAGE);
    expect(provider.reads).toHaveLength(2);

    release();
    await settle();
    expect(announceMeetingsChanged).toHaveBeenCalledExactlyOnceWith(WORKSPACE);
    const [fresh] = await calendars.read(SCOPE, RANGE, PAGE);
    expect(fresh?.events[0]?.title).toBe("Board call (moved)");
    expect(provider.reads).toHaveLength(2);
  });

  it("tells open Calendars nothing when a refresh finds the same events", async () => {
    await calendars.read(SCOPE, RANGE, PAGE);
    await settle();
    announceMeetingsChanged.mockClear();
    vi.advanceTimersByTime(10 * MINUTE);
    await calendars.read(SCOPE, RANGE, PAGE);
    await settle();
    expect(provider.reads).toHaveLength(2);
    expect(announceMeetingsChanged).not.toHaveBeenCalled();
  });

  it("refreshes a copy read in its last two fresh minutes", async () => {
    await calendars.read(SCOPE, RANGE, FULL);
    vi.advanceTimersByTime(3 * MINUTE - 1);
    await calendars.read(SCOPE, RANGE, PAGE);
    expect(provider.reads).toHaveLength(1);
    vi.advanceTimersByTime(2);
    await calendars.read(SCOPE, RANGE, PAGE);
    await calendars.read(SCOPE, RANGE, PAGE);
    expect(provider.reads).toHaveLength(2);
  });

  it("keeps serving the last known events while the provider fails, and retries after a minute", async () => {
    expectCoreLog("warn", "A connected calendar could not be read", 2);
    await calendars.read(SCOPE, RANGE, FULL);
    provider.set(CONNECTION, new Error("provider down"));
    vi.advanceTimersByTime(10 * MINUTE);
    expect((await calendars.read(SCOPE, RANGE, PAGE))[0]?.state).toBe("read");
    await settle();
    expect((await calendars.read(SCOPE, RANGE, PAGE))[0]?.state).toBe("read");
    expect(provider.reads).toHaveLength(2);

    vi.advanceTimersByTime(RETRY_AFTER_MS + 1000);
    expect((await calendars.read(SCOPE, RANGE, PAGE))[0]?.events).toEqual([
      event,
    ]);
    await settle();
    expect(provider.reads).toHaveLength(3);
  });

  it("never serves a copy a day old", async () => {
    await calendars.read(SCOPE, RANGE, FULL);
    vi.advanceTimersByTime(STALE_MAX_MS);
    provider.set(CONNECTION, []);
    expect((await calendars.read(SCOPE, RANGE, PAGE))[0]?.state).toBe(
      "loading",
    );
    expect((await calendars.read(SCOPE, RANGE, FULL))[0]?.events).toEqual([]);
    expect(provider.reads).toHaveLength(2);
  });

  it("serves nothing from before a write to the connection", async () => {
    await calendars.read(SCOPE, RANGE, FULL);
    rows = [row(CONNECTION, new Date(1000))];
    provider.set(CONNECTION, []);
    expect((await calendars.read(SCOPE, RANGE, FULL))[0]?.events).toEqual([]);
    expect(provider.reads).toHaveLength(2);
  });

  it("forgets one connection, or all", async () => {
    await calendars.read(SCOPE, RANGE, FULL);
    calendars.forget(OTHER_CONNECTION);
    await calendars.read(SCOPE, RANGE, FULL);
    expect(provider.reads).toHaveLength(1);
    calendars.forget(CONNECTION);
    await calendars.read(SCOPE, RANGE, FULL);
    calendars.forget();
    await calendars.read(SCOPE, RANGE, FULL);
    expect(provider.reads).toHaveLength(3);
  });
});

describe("across instances", () => {
  it("shares what was read through Redis", async () => {
    getRedisClientMock.mockReturnValue(sharedRedis());
    await calendars.read(SCOPE, RANGE, FULL);
    const other = createConnectedCalendarEvents(provider.adapter);
    const [calendar] = await other.read(SCOPE, RANGE, PAGE);
    expect(calendar).toMatchObject({ state: "read", events: [event] });
    expect(provider.reads).toHaveLength(1);
  });

  it("shares an unreadable calendar for a minute, so other instances do not ask the provider again", async () => {
    expectCoreLog("warn", "A connected calendar could not be read");
    getRedisClientMock.mockReturnValue(sharedRedis());
    provider.set(CONNECTION, new Error("provider down"));
    await calendars.read(SCOPE, RANGE, FULL);
    const other = createConnectedCalendarEvents(provider.adapter);
    expect((await other.read(SCOPE, RANGE, PAGE))[0]?.state).toBe("unreadable");
    expect(provider.reads).toHaveLength(1);
    vi.advanceTimersByTime(RETRY_AFTER_MS);
    provider.set(CONNECTION, [event]);
    const third = createConnectedCalendarEvents(provider.adapter);
    expect((await third.read(SCOPE, RANGE, FULL))[0]?.state).toBe("read");
  });

  it("ages another instance's copy by Redis's TTL and refreshes it behind the read", async () => {
    const left = STALE_MAX_MS - 10 * MINUTE;
    getRedisClientMock.mockReturnValue({
      status: "ready",
      get: vi.fn(async () => JSON.stringify({ events: [event] })),
      pttl: vi.fn(async () => left),
      set: vi.fn(async () => "OK"),
    });
    provider.set(CONNECTION, [{ ...event, title: "Board call (moved)" }]);
    const [shared] = await calendars.read(SCOPE, RANGE, PAGE);
    expect(shared?.events[0]?.title).toBe("Board call");
    await settle();
    expect(provider.reads).toHaveLength(1);
    const [fresh] = await calendars.read(SCOPE, RANGE, PAGE);
    expect(fresh?.events[0]?.title).toBe("Board call (moved)");
  });

  it("never serves a copy past a day across instances while the provider fails", async () => {
    expectCoreLog("warn", "A connected calendar could not be read", 2);
    getRedisClientMock.mockReturnValue(sharedRedis());
    await calendars.read(SCOPE, RANGE, FULL);
    provider.set(CONNECTION, new Error("provider down"));
    vi.advanceTimersByTime(STALE_MAX_MS - 1000);
    const other = createConnectedCalendarEvents(provider.adapter);
    expect((await other.read(SCOPE, RANGE, PAGE))[0]?.state).toBe("read");
    await settle();
    expect(provider.reads).toHaveLength(2);

    vi.advanceTimersByTime(2000);
    const third = createConnectedCalendarEvents(provider.adapter);
    expect((await third.read(SCOPE, RANGE, FULL))[0]?.state).toBe("unreadable");
    expect(provider.reads).toHaveLength(3);
  });

  it("reads the provider when Redis throws or hangs", async () => {
    getRedisClientMock.mockReturnValue({
      status: "ready",
      get: vi.fn().mockRejectedValue(new Error("redis down")),
      pttl: vi.fn().mockRejectedValue(new Error("redis down")),
      set: vi.fn().mockRejectedValue(new Error("redis down")),
    });
    expect((await calendars.read(SCOPE, RANGE, FULL))[0]?.events).toEqual([
      event,
    ]);

    const never = () => new Promise(() => {});
    getRedisClientMock.mockReturnValue({
      status: "ready",
      get: vi.fn(never),
      pttl: vi.fn(never),
      set: vi.fn(never),
    });
    const other = createConnectedCalendarEvents(provider.adapter);
    const pending = other.read(SCOPE, RANGE, FULL);
    await vi.advanceTimersByTimeAsync(500);
    expect((await pending)[0]?.events).toEqual([event]);
  });
});

describe("memory bounds", () => {
  const day = (n: number) => {
    const from = new Date(Date.UTC(2026, 0, 1) + n * 86_400_000);
    return { from, to: new Date(from.getTime() + 86_400_000) };
  };
  const readsOf = (n: number) =>
    provider.reads.filter(
      ({ range }) => range.from.getTime() === day(n).from.getTime(),
    ).length;

  it("keeps at most the newest ranges", async () => {
    for (let n = 0; n <= EVENT_CACHE_SIZE; n++)
      await calendars.read(SCOPE, day(n), FULL);
    await calendars.read(SCOPE, day(EVENT_CACHE_SIZE), FULL);
    expect(readsOf(EVENT_CACHE_SIZE)).toBe(1);
    await calendars.read(SCOPE, day(0), FULL);
    expect(readsOf(0)).toBe(2);
  });

  it("keeps the event budget, dropping the oldest ranges", async () => {
    const many = Array.from({ length: EVENT_CACHE_EVENTS / 4 }, (_, n) => ({
      ...event,
      id: `evt-${n}`,
    }));
    provider.set(CONNECTION, many);
    for (let n = 0; n < 6; n++) await calendars.read(SCOPE, day(n), FULL);
    // Four ranges fill the budget: the oldest two were dropped.
    await calendars.read(SCOPE, day(5), FULL);
    await calendars.read(SCOPE, day(2), FULL);
    expect(readsOf(5)).toBe(1);
    expect(readsOf(2)).toBe(1);
    await calendars.read(SCOPE, day(0), FULL);
    expect(readsOf(0)).toBe(2);
  });
});

it("reads Composio four pages of 250 deep, the same for the Calendar and Search", async () => {
  fetchCalendarEvents.mockResolvedValue([event]);
  const composio = createConnectedCalendarEvents(composioCalendarEvents);
  const [calendar] = await composio.read(SCOPE, RANGE, FULL);
  expect(calendar?.events).toEqual([event]);
  expect(fetchCalendarEvents).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: CONNECTION, composioAccountId: "acc" }),
    { ...RANGE, limit: 250, pages: 4 },
  );
});

describe("a revoked grant", () => {
  const upstream = (
    details: ConstructorParameters<typeof SokoBotIntegrationError>[2],
  ) => new SokoBotIntegrationError("Composio said no", "UPSTREAM", details);

  it.each([
    "invalid_grant",
    "auth_refresh_required",
    "connected_account_deleted",
    "connected_account_not_found",
  ] as const)("is the provider's account code %s", (connectionReason) => {
    expect(isGrantRevoked(upstream({ status: 400, connectionReason }))).toBe(
      true,
    );
  });

  it.each([
    ["a rate limit", upstream({ status: 429 })],
    ["a 5xx", upstream({ status: 503 })],
    ["a 401 without an account code", upstream({ status: 401 })],
    ["a timeout", new DOMException("timed out", "TimeoutError")],
    ["any other error", new Error("socket hang up")],
  ])("is never %s: the stored copy stays", (_, error) => {
    expect(isGrantRevoked(error)).toBe(false);
  });
});

describe("the sync schedule", () => {
  const at = (time: string) => new Date(`2026-12-15T${time}Z`);

  it.each([
    // Just after a run: due at the next run, not a second after it.
    ["12:00:05", "12:15:00"],
    ["12:03:00", "12:15:00"],
    // Late in a slot: at least five minutes on, so the run after next.
    ["12:14:59", "12:19:59"],
    ["12:11:00", "12:16:00"],
  ])("a sync at %s is due at %s", (synced, due) => {
    expect(nextSyncAt(at(synced))).toEqual(at(due));
  });
});
