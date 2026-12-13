import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  queryRaw,
  integrationFindMany,
  nativeFindMany,
  memberFindUnique,
  fetchEvents,
  getRedisClientMock,
} = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  integrationFindMany: vi.fn(),
  nativeFindMany: vi.fn(),
  memberFindUnique: vi.fn(),
  fetchEvents: vi.fn(),
  getRedisClientMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: queryRaw,
    sokoBotIntegration: { findMany: integrationFindMany },
    calendarEvent: { findMany: nativeFindMany },
    member: { findUnique: memberFindUnique },
  },
}));
vi.mock("@/lib/redis", () => ({
  getRedisClient: getRedisClientMock,
}));
vi.mock("@/services/soko-bot-integrations.service", async (load) => ({
  ...(await load<object>()),
  fetchCalendarEvents: fetchEvents,
}));

import { SOKOSUMI_CALENDAR_ID } from "@/schemas/workspace-calendar.schema";
import { expectCoreLog } from "@/test/core-log";
import {
  assertCanViewAs,
  clearMeetingsCache,
  EVENT_CACHE_EVENTS,
  EVENT_CACHE_SIZE,
  meetingAsSeen,
  meetingsCacheEvents,
  meetingsCacheSize,
  nativeEventAsSeen,
  readMeetings,
  STALE_MAX_MS,
  searchOwnMeetings,
} from "./read-meetings";
import type { CalendarReadContext } from "./read-shared";

const WORKSPACE = "11111111-1111-7111-8111-111111111111";
const CONNECTION = "22222222-2222-7222-8222-222222222222";
const OWNER = { id: "user-owner", name: "Patrick", image: null };
const TEAMMATE = "user-teammate";

const event: SokoBotCalendarEvent = {
  provider: "googlecalendar",
  id: "evt-1",
  title: "Board call",
  startsAt: "2026-12-01T10:00:00.000Z",
  endsAt: "2026-12-01T11:00:00.000Z",
  allDay: false,
  location: "Meet",
  attendees: ["Sascha <sascha@example.com>"],
  organizer: "Patrick <patrick@example.com>",
  description: "Q4 numbers",
  link: "https://calendar.google.com/e/1",
};

function connection(
  calendarVisibility: "PRIVATE" | "BUSY" | "SHARED",
  hidden: string[] = [],
) {
  return {
    id: CONNECTION,
    provider: "googlecalendar",
    calendarVisibility,
    hiddenCalendarEventIds: hidden,
    updatedAt: new Date(0),
  };
}

let connectionRows: Record<string, unknown>[] = [];
let nativeEventRows: Record<string, unknown>[] = [];

function sqlTextOf(strings: TemplateStringsArray): string {
  return Array.isArray(strings) ? strings.join("") : String(strings);
}

beforeEach(() => {
  connectionRows = [];
  nativeEventRows = [];
  nativeFindMany.mockResolvedValue([]);
  getRedisClientMock.mockReset();
  getRedisClientMock.mockReturnValue(null);
  queryRaw.mockReset();
  queryRaw.mockImplementation((strings: TemplateStringsArray) => {
    const sql = sqlTextOf(strings);
    if (sql.includes('e."startsAt"')) return Promise.resolve(nativeEventRows);
    return Promise.resolve(connectionRows);
  });
});

describe("meetingAsSeen", () => {
  it("gives the owner everything, the setting included", () => {
    const seen = meetingAsSeen(
      connection("BUSY"),
      OWNER,
      event,
      OWNER.id,
      WORKSPACE,
    );
    expect(seen).toMatchObject({
      kind: "meeting",
      own: true,
      busy: false,
      title: "Board call",
      visibility: "BUSY",
      guests: ["Sascha <sascha@example.com>"],
      location: "Meet",
      description: "Q4 numbers",
      link: "https://calendar.google.com/e/1",
      person: OWNER,
    });
  });

  it("gives a teammate nothing of a private calendar", () => {
    expect(
      meetingAsSeen(connection("PRIVATE"), OWNER, event, TEAMMATE, WORKSPACE),
    ).toBeNull();
  });

  it("gives a teammate a busy block: time and person, no title or guests", () => {
    expect(
      meetingAsSeen(connection("BUSY"), OWNER, event, TEAMMATE, WORKSPACE),
    ).toMatchObject({
      busy: true,
      own: false,
      title: null,
      visibility: null,
      guests: [],
      location: null,
      description: null,
      link: null,
      scheduledAt: "2026-12-01T10:00:00.000Z",
      endsAt: "2026-12-01T11:00:00.000Z",
      person: OWNER,
    });
  });

  it("leaves a teammate's all-day event out of a busy-only calendar", () => {
    expect(
      meetingAsSeen(
        connection("BUSY"),
        OWNER,
        { ...event, allDay: true },
        TEAMMATE,
        WORKSPACE,
      ),
    ).toBeNull();
    expect(
      meetingAsSeen(
        connection("SHARED"),
        OWNER,
        { ...event, allDay: true },
        TEAMMATE,
        WORKSPACE,
      ),
    ).toMatchObject({ allDay: true, title: "Board call" });
  });

  it("passes a working location to the owner only and out of office to everyone", () => {
    const location = {
      ...event,
      allDay: true,
      eventType: "workingLocation" as const,
      workingLocation: "home",
    };
    expect(
      meetingAsSeen(connection("SHARED"), OWNER, location, OWNER.id, WORKSPACE),
    ).toMatchObject({
      eventType: "workingLocation",
      workingLocation: "home",
    });
    expect(
      meetingAsSeen(connection("SHARED"), OWNER, location, TEAMMATE, WORKSPACE),
    ).toBeNull();
    const away = { ...event, allDay: true, eventType: "outOfOffice" as const };
    expect(
      meetingAsSeen(connection("BUSY"), OWNER, away, TEAMMATE, WORKSPACE),
    ).toMatchObject({
      eventType: "outOfOffice",
      busy: true,
    });
    expect(
      meetingAsSeen(
        connection("SHARED"),
        OWNER,
        { ...event, eventType: "focusTime" },
        OWNER.id,
        WORKSPACE,
      ),
    ).toBeNull();
  });

  it("gives a teammate the title of a shared calendar and still no guests", () => {
    expect(
      meetingAsSeen(connection("SHARED"), OWNER, event, TEAMMATE, WORKSPACE),
    ).toMatchObject({
      busy: false,
      title: "Board call",
      guests: [],
      description: null,
      link: null,
    });
  });

  it("hides a hidden event from teammates on any setting, not from the owner", () => {
    expect(
      meetingAsSeen(
        connection("SHARED", ["evt-1"]),
        OWNER,
        event,
        TEAMMATE,
        WORKSPACE,
      ),
    ).toBeNull();
    expect(
      meetingAsSeen(
        connection("SHARED", ["evt-1"]),
        OWNER,
        event,
        OWNER.id,
        WORKSPACE,
      ),
    ).not.toBeNull();
  });
});

function ctx(userId: string, viewAs?: string): CalendarReadContext {
  return {
    workspaceId: WORKSPACE,
    userId,
    query: {
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2026-12-08T00:00:00.000Z"),
      cursor: null,
      requestedCursor: null,
      limit: 100,
      scope: "workspace",
      viewAs,
    },
    options: {},
  };
}

describe("readMeetings", () => {
  const defaultConnectionRow = {
    id: CONNECTION,
    sokoBotId: "33333333-3333-7333-8333-333333333333",
    provider: "googlecalendar",
    composioAccountId: "acc",
    connectorUserId: null,
    cursor: null,
    updatedAt: new Date(0),
    calendarVisibility: "BUSY",
    hiddenCalendarEventIds: [],
    ownerId: OWNER.id,
    ownerName: OWNER.name,
    ownerImage: OWNER.image,
  };

  beforeEach(() => {
    clearMeetingsCache();
    fetchEvents.mockReset();
    connectionRows = [defaultConnectionRow];
    fetchEvents.mockResolvedValue([event]);
  });

  it("reads each connection once per five minutes for the same range", async () => {
    const first = await readMeetings(ctx(TEAMMATE));
    const second = await readMeetings(ctx(OWNER.id));
    expect(fetchEvents).toHaveBeenCalledTimes(1);
    expect(first.items[0]).toMatchObject({ busy: true, title: null });
    expect(second.items[0]).toMatchObject({ busy: false, title: "Board call" });
  });

  it("shares cached events across instances via Redis and invalidates on updatedAt", async () => {
    const store = new Map<string, string>();
    const redis = {
      status: "ready",
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      pttl: vi.fn(async (key: string) => (store.has(key) ? STALE_MAX_MS : -2)),
      set: vi.fn(async (key: string, value: string) => {
        store.set(key, value);
        return "OK";
      }),
    };
    getRedisClientMock.mockReturnValue(redis);

    const first = await readMeetings(ctx(TEAMMATE));
    expect(first.items).toHaveLength(1);
    expect(fetchEvents).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledTimes(1);

    // Another Core instance with an empty L1 cache hits Redis without calling Composio.
    clearMeetingsCache();
    const second = await readMeetings(ctx(OWNER.id));
    expect(second.items[0]).toMatchObject({ busy: false, title: "Board call" });
    expect(fetchEvents).toHaveBeenCalledTimes(1);

    // A write bumping updatedAt invalidates both L1 and Redis keys.
    connectionRows = [{ ...defaultConnectionRow, updatedAt: new Date(1000) }];
    await readMeetings(ctx(OWNER.id));
    expect(fetchEvents).toHaveBeenCalledTimes(2);
  });

  it("shows the last known events once they are five minutes old and reads them again behind the read", async () => {
    vi.useFakeTimers();
    try {
      await readMeetings(ctx(OWNER.id));
      expect(fetchEvents).toHaveBeenCalledTimes(1);

      // An hour later the provider is slow: the read answers at once with
      // what it knew, and the read it started lands for the next one.
      let answer: (events: SokoBotCalendarEvent[]) => void = () => {};
      fetchEvents.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      vi.advanceTimersByTime(60 * 60 * 1000);
      expect((await readMeetings(ctx(OWNER.id))).items[0]).toMatchObject({
        title: "Board call",
      });
      await readMeetings(ctx(OWNER.id));
      expect(fetchEvents).toHaveBeenCalledTimes(2);

      answer([{ ...event, title: "Board call (moved)" }]);
      await vi.advanceTimersByTimeAsync(0);
      expect((await readMeetings(ctx(OWNER.id))).items[0]).toMatchObject({
        title: "Board call (moved)",
      });
      expect(fetchEvents).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps showing the last known events while the provider fails, and retries after a minute", async () => {
    vi.useFakeTimers();
    try {
      await readMeetings(ctx(OWNER.id));
      // One per failed background read: the first, then the retry.
      expectCoreLog("warn", "A connected calendar could not be read", 2);
      fetchEvents.mockRejectedValue(new Error("provider down"));
      vi.advanceTimersByTime(10 * 60 * 1000);
      expect((await readMeetings(ctx(OWNER.id))).items).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(0);
      expect((await readMeetings(ctx(OWNER.id))).items).toHaveLength(1);
      expect(fetchEvents).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(61 * 1000);
      expect((await readMeetings(ctx(OWNER.id))).items).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchEvents).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never shows a copy a day old: that read waits for the provider", async () => {
    vi.useFakeTimers();
    try {
      await readMeetings(ctx(OWNER.id));
      vi.advanceTimersByTime(STALE_MAX_MS);
      fetchEvents.mockResolvedValueOnce([]);
      expect((await readMeetings(ctx(OWNER.id))).items).toEqual([]);
      expect(fetchEvents).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows nothing from before a write to the connection, nor from a removed one", async () => {
    await readMeetings(ctx(OWNER.id));
    // Visibility, an event written from Sokosumi, or a reconnect bump the row:
    // that read waits for the provider instead of showing the old copy.
    connectionRows = [{ ...defaultConnectionRow, updatedAt: new Date(1000) }];
    fetchEvents.mockResolvedValueOnce([]);
    expect((await readMeetings(ctx(OWNER.id))).items).toEqual([]);
    expect(fetchEvents).toHaveBeenCalledTimes(2);

    // A disconnected calendar is no longer a row, so nothing of it is read.
    connectionRows = [];
    expect((await readMeetings(ctx(OWNER.id))).items).toEqual([]);
    expect(fetchEvents).toHaveBeenCalledTimes(2);
  });

  it("serves another instance's day-old-at-most copy from Redis, aged by Redis's TTL", async () => {
    vi.useFakeTimers();
    try {
      // Written ten minutes ago by an instance whose clock runs ahead.
      const left = STALE_MAX_MS - 10 * 60 * 1000;
      getRedisClientMock.mockReturnValue({
        status: "ready",
        get: vi.fn(async () => JSON.stringify({ events: [event] })),
        pttl: vi.fn(async () => left),
        set: vi.fn(async () => "OK"),
      });
      fetchEvents.mockResolvedValueOnce([
        { ...event, title: "Board call (moved)" },
      ]);
      expect((await readMeetings(ctx(OWNER.id))).items[0]).toMatchObject({
        title: "Board call",
      });
      // Ten minutes is past fresh, so it is read again behind the read.
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchEvents).toHaveBeenCalledTimes(1);
      expect((await readMeetings(ctx(OWNER.id))).items[0]).toMatchObject({
        title: "Board call (moved)",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes an entry read in its last two fresh minutes without making the read wait", async () => {
    vi.useFakeTimers();
    try {
      await readMeetings(ctx(OWNER.id));
      vi.advanceTimersByTime(3 * 60 * 1000 - 1);
      await readMeetings(ctx(OWNER.id));
      expect(fetchEvents).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(2);
      await readMeetings(ctx(OWNER.id));
      await readMeetings(ctx(OWNER.id));
      expect(fetchEvents).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never shows a copy past a day across instances while the provider fails", async () => {
    vi.useFakeTimers();
    try {
      // A Redis that honours PX the way the real one does.
      const store = new Map<string, { value: string; expiresAt: number }>();
      getRedisClientMock.mockReturnValue({
        status: "ready",
        get: vi.fn(async (key: string) => {
          const entry = store.get(key);
          return entry && entry.expiresAt > Date.now() ? entry.value : null;
        }),
        pttl: vi.fn(async (key: string) => {
          const entry = store.get(key);
          const left = entry ? entry.expiresAt - Date.now() : -2;
          return left > 0 ? left : -2;
        }),
        set: vi.fn(
          async (key: string, value: string, _px: string, ttl: number) => {
            store.set(key, { value, expiresAt: Date.now() + ttl });
            return "OK";
          },
        ),
      });
      await readMeetings(ctx(OWNER.id));
      expect(fetchEvents).toHaveBeenCalledTimes(1);

      // Another instance reads the shared copy a second before it is a day
      // old; the provider is down, so its background read fails...
      expectCoreLog("warn", "A connected calendar could not be read", 2);
      fetchEvents.mockRejectedValue(new Error("provider down"));
      vi.advanceTimersByTime(STALE_MAX_MS - 1000);
      clearMeetingsCache();
      expect((await readMeetings(ctx(OWNER.id))).items).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchEvents).toHaveBeenCalledTimes(2);

      // ...and past the day it must not keep showing that copy.
      vi.advanceTimersByTime(2000);
      expect((await readMeetings(ctx(OWNER.id))).items).toEqual([]);
      expect(fetchEvents).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the event budget when cold reads resolve newest first", async () => {
    const reads = EVENT_CACHE_EVENTS / 1000 + 1;
    const answers: Array<(events: SokoBotCalendarEvent[]) => void> = [];
    fetchEvents.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );
    const pending = Array.from({ length: reads }, (_, day) => {
      const base = ctx(OWNER.id);
      const from = new Date(Date.UTC(2026, 0, 1) + day * 86_400_000);
      return readMeetings({
        ...base,
        query: {
          ...base.query,
          from,
          to: new Date(from.getTime() + 86_400_000),
        },
      });
    });
    await vi.waitFor(() => expect(answers).toHaveLength(reads));
    const thousand = Array.from({ length: 1000 }, (_, n) => ({
      ...event,
      id: `evt-${n}`,
    }));
    for (const answer of [...answers].reverse()) {
      answer(thousand);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await Promise.all(pending);
    expect(meetingsCacheEvents()).toBeLessThanOrEqual(EVENT_CACHE_EVENTS);
  });

  it("drops day-old ranges and keeps at most the bounds", async () => {
    vi.useFakeTimers();
    try {
      const range = (day: number) => {
        const base = ctx(OWNER.id);
        const from = new Date(Date.UTC(2026, 0, 1) + day * 86_400_000);
        return {
          ...base,
          query: {
            ...base.query,
            from,
            to: new Date(from.getTime() + 86_400_000),
          },
        };
      };
      await readMeetings(range(0));
      vi.advanceTimersByTime(STALE_MAX_MS);
      await readMeetings(range(1));
      expect(meetingsCacheSize()).toBe(1);

      for (let day = 2; day < EVENT_CACHE_SIZE + 10; day++) {
        await readMeetings(range(day));
      }
      expect(meetingsCacheSize()).toBe(EVENT_CACHE_SIZE);

      // A range of many events pushes out older ones to stay in budget.
      clearMeetingsCache();
      expect(meetingsCacheEvents()).toBe(0);
      const many = Array.from({ length: EVENT_CACHE_EVENTS / 4 }, (_, n) => ({
        ...event,
        id: `evt-${n}`,
      }));
      fetchEvents.mockResolvedValue(many);
      for (let day = 0; day < 6; day++) await readMeetings(range(day));
      expect(meetingsCacheEvents()).toBeLessThanOrEqual(EVENT_CACHE_EVENTS);
      expect(meetingsCacheSize()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails open when Redis is unavailable or throws", async () => {
    getRedisClientMock.mockReturnValue({
      status: "ready",
      get: vi.fn().mockRejectedValue(new Error("redis down")),
      pttl: vi.fn().mockRejectedValue(new Error("redis down")),
      set: vi.fn().mockRejectedValue(new Error("redis down")),
    });
    const res = await readMeetings(ctx(OWNER.id));
    expect(res.items).toHaveLength(1);
    expect(fetchEvents).toHaveBeenCalledTimes(1);
  });

  it("times out hung Redis cache reads and writes instead of stalling", async () => {
    vi.useFakeTimers();
    try {
      const never = () => new Promise(() => {});
      getRedisClientMock.mockReturnValue({
        status: "ready",
        get: vi.fn(never),
        pttl: vi.fn(never),
        set: vi.fn(never),
      });
      const pending = readMeetings(ctx(OWNER.id));
      await vi.advanceTimersByTimeAsync(500);
      const res = await pending;
      expect(res.items).toHaveLength(1);
      expect(fetchEvents).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not read a private calendar for a teammate at all", async () => {
    connectionRows = [
      { ...defaultConnectionRow, calendarVisibility: "PRIVATE" },
    ];
    expect((await readMeetings(ctx(TEAMMATE))).items).toEqual([]);
    expect(fetchEvents).not.toHaveBeenCalled();
  });

  it("reads as the member named in viewAs", async () => {
    const asTeammate = await readMeetings(ctx(OWNER.id, TEAMMATE));
    expect(asTeammate.items[0]).toMatchObject({ busy: true, own: false });
  });

  it("answers an empty layer when the provider fails", async () => {
    expectCoreLog("warn", "A connected calendar could not be read");
    fetchEvents.mockRejectedValue(new Error("provider down"));
    expect((await readMeetings(ctx(OWNER.id))).items).toEqual([]);
  });
});

describe("assertCanViewAs", () => {
  it("allows the owner and an admin, refuses a member and a personal workspace", async () => {
    memberFindUnique.mockResolvedValue({ role: "owner" });
    await expect(assertCanViewAs("u", "org")).resolves.toBeUndefined();
    memberFindUnique.mockResolvedValue({ role: "admin" });
    await expect(assertCanViewAs("u", "org")).resolves.toBeUndefined();
    memberFindUnique.mockResolvedValue({ role: "member" });
    await expect(assertCanViewAs("u", "org")).rejects.toMatchObject({
      status: 403,
    });
    await expect(assertCanViewAs("u", null)).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe("nativeEventAsSeen", () => {
  const row = {
    id: "33333333-3333-7333-8333-333333333333",
    title: "Lunch with Ada",
    startsAt: new Date("2026-12-01T12:00:00.000Z"),
    endsAt: new Date("2026-12-01T13:00:00.000Z"),
    allDay: false,
    location: "Cafe",
    description: "Notes",
    guests: ["ada@example.com"],
    visibility: "BUSY" as "PRIVATE" | "BUSY" | "SHARED",
  };
  const seen = (
    visibility: typeof row.visibility,
    viewer: string,
    allDay = false,
  ) =>
    nativeEventAsSeen({ ...row, visibility, allDay }, OWNER, viewer, WORKSPACE);

  it("shows the owner everything, whatever the visibility", () => {
    for (const visibility of ["PRIVATE", "BUSY", "SHARED"] as const) {
      expect(seen(visibility, OWNER.id)).toMatchObject({
        provider: "sokosumi",
        own: true,
        busy: false,
        title: "Lunch with Ada",
        location: "Cafe",
        guests: ["ada@example.com"],
        description: "Notes",
        visibility,
      });
    }
  });

  it("hides a private event from a teammate", () => {
    expect(seen("PRIVATE", TEAMMATE)).toBeNull();
  });

  it("gives a teammate a busy block without title or details", () => {
    expect(seen("BUSY", TEAMMATE)).toMatchObject({
      busy: true,
      title: null,
      location: null,
      guests: [],
      description: null,
      visibility: null,
    });
  });

  it("drops a teammate's busy all-day event but shows a shared one", () => {
    expect(seen("BUSY", TEAMMATE, true)).toBeNull();
    expect(seen("SHARED", TEAMMATE, true)).toMatchObject({
      title: "Lunch with Ada",
      location: null,
      guests: [],
    });
  });
});

describe("searchOwnMeetings", () => {
  const NOW = new Date("2026-12-05T12:00:00.000Z");
  const own = (id: string, title: string, startsAt: string) => ({
    id,
    title,
    startsAt: new Date(startsAt),
    endsAt: new Date(new Date(startsAt).getTime() + 3_600_000),
    allDay: false,
    location: null,
    description: null,
    guests: [],
    visibility: "BUSY" as const,
    user: OWNER,
  });

  beforeEach(() => {
    clearMeetingsCache();
    fetchEvents.mockReset();
    integrationFindMany.mockReset();
    integrationFindMany.mockResolvedValue([
      {
        id: CONNECTION,
        sokoBotId: "33333333-3333-7333-8333-333333333333",
        provider: "googlecalendar",
        composioAccountId: "acc",
        connectorUserId: null,
        cursor: null,
        updatedAt: new Date(0),
        calendarVisibility: "BUSY",
        hiddenCalendarEventIds: [],
        sokoBot: { user: OWNER },
      },
    ]);
    fetchEvents.mockResolvedValue([
      event,
      { ...event, id: "evt-2", title: "Lunch" },
    ]);
  });

  it("finds own Sokosumi and connected events by title, upcoming first", async () => {
    nativeFindMany.mockResolvedValue([
      own("n-past", "Board prep", "2026-11-20T09:00:00.000Z"),
      own("n-next", "Board review", "2026-12-10T09:00:00.000Z"),
    ]);
    const found = await searchOwnMeetings(
      WORKSPACE,
      OWNER.id,
      " board ",
      5,
      NOW,
    );
    expect(found.map((entry) => entry.id)).toEqual([
      `meeting:${SOKOSUMI_CALENDAR_ID}:n-next`,
      `meeting:${CONNECTION}:evt-1`,
      `meeting:${SOKOSUMI_CALENDAR_ID}:n-past`,
    ]);
    expect(found.every((entry) => entry.own && entry.title)).toBe(true);
  });

  it("reads only the caller's own calendars in the search window", async () => {
    await searchOwnMeetings(WORKSPACE, OWNER.id, "board", 5, NOW);
    expect(nativeFindMany.mock.calls[0]![0].where).toMatchObject({
      workspaceId: WORKSPACE,
      userId: OWNER.id,
      title: { contains: "board", mode: "insensitive" },
      startsAt: { lt: new Date("2027-02-04T00:00:00.000Z") },
      endsAt: { gt: new Date("2026-11-05T00:00:00.000Z") },
    });
    expect(integrationFindMany.mock.calls[0]![0].where.sokoBot).toMatchObject({
      workspaceId: WORKSPACE,
      userId: OWNER.id,
    });
  });

  it("stops at the limit", async () => {
    nativeFindMany.mockResolvedValue([
      own("a", "Board 1", "2026-12-06T09:00:00.000Z"),
      own("b", "Board 2", "2026-12-07T09:00:00.000Z"),
    ]);
    const found = await searchOwnMeetings(WORKSPACE, OWNER.id, "board", 2, NOW);
    expect(found).toHaveLength(2);
  });

  it("reads the same provider pages as the Calendar, so a hit is on it", async () => {
    // A match on a later provider page: the Calendar reads that page too.
    fetchEvents.mockResolvedValue([
      { ...event, id: "evt-251", title: "Board retro" },
    ]);
    const found = await searchOwnMeetings(WORKSPACE, OWNER.id, "retro", 5, NOW);
    clearMeetingsCache();
    connectionRows = [
      {
        ...connection("BUSY"),
        sokoBotId: "33333333-3333-7333-8333-333333333333",
        composioAccountId: "acc",
        connectorUserId: null,
        cursor: null,
        ownerId: OWNER.id,
        ownerName: OWNER.name,
        ownerImage: OWNER.image,
      },
    ];
    const calendar = await readMeetings(ctx(OWNER.id));
    expect(found.map((entry) => entry.id)).toEqual([
      `meeting:${CONNECTION}:evt-251`,
    ]);
    expect(calendar.items.map((entry) => entry.id)).toContain(
      `meeting:${CONNECTION}:evt-251`,
    );
    for (const [, options] of fetchEvents.mock.calls)
      expect(options).toMatchObject({ limit: 250, pages: 4 });
  });

  it("escapes LIKE wildcards in the Sokosumi calendar search", async () => {
    await searchOwnMeetings(WORKSPACE, OWNER.id, "50%_", 5, NOW);
    expect(nativeFindMany.mock.calls[0]![0].where.title).toEqual({
      contains: "50\\%\\_",
      mode: "insensitive",
    });
  });
});
