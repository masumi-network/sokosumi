import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { queryRaw, memberFindUnique, fetchEvents, getRedisClientMock } =
  vi.hoisted(() => ({
    queryRaw: vi.fn(),
    memberFindUnique: vi.fn(),
    fetchEvents: vi.fn(),
    getRedisClientMock: vi.fn(),
  }));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: queryRaw,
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

import { expectCoreLog } from "@/test/core-log";
import {
  assertCanViewAs,
  clearMeetingsCache,
  meetingAsSeen,
  nativeEventAsSeen,
  readMeetings,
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
      pttl: vi.fn(async (key: string) => (store.has(key) ? 300_000 : -2)),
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

  it("never serves events more than five minutes after the provider fetch, across instances", async () => {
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

      // Another instance reads the shared copy just before it expires...
      vi.advanceTimersByTime(4 * 60 * 1000 + 59 * 1000);
      clearMeetingsCache();
      await readMeetings(ctx(OWNER.id));
      expect(fetchEvents).toHaveBeenCalledTimes(1);

      // ...and must not keep it for a fresh five minutes from that hit.
      vi.advanceTimersByTime(2 * 1000);
      await readMeetings(ctx(OWNER.id));
      expect(fetchEvents).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a shared copy when Redis drops it, whatever the writer's clock says", async () => {
    vi.useFakeTimers();
    try {
      // Written by an instance whose clock runs 2 s ahead of this one.
      const writtenAt = Date.now();
      const ttl = 5 * 60 * 1000;
      let stored: string | null = null;
      getRedisClientMock.mockReturnValue({
        status: "ready",
        get: vi.fn(async () =>
          stored && Date.now() < writtenAt + ttl ? stored : null,
        ),
        pttl: vi.fn(async () => {
          const left = writtenAt + ttl - Date.now();
          return stored && left > 0 ? left : -2;
        }),
        set: vi.fn(async () => "OK"),
      });
      stored = JSON.stringify({
        expiresAt: writtenAt + 2000 + ttl,
        events: [event],
      });

      vi.advanceTimersByTime(4 * 60 * 1000 + 59 * 1000);
      await readMeetings(ctx(OWNER.id));
      expect(fetchEvents).not.toHaveBeenCalled();

      // Redis has dropped the key; this instance must not keep serving it.
      vi.advanceTimersByTime(2 * 1000);
      await readMeetings(ctx(OWNER.id));
      expect(fetchEvents).toHaveBeenCalledTimes(1);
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
