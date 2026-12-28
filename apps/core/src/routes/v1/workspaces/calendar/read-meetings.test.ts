import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { queryRaw, nativeFindMany, memberFindUnique } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  nativeFindMany: vi.fn(),
  memberFindUnique: vi.fn(),
}));
const { provider } = await vi.hoisted(async () => {
  const { memoryCalendarEvents } = await import(
    "@/test/calendar-events-adapter"
  );
  return { provider: memoryCalendarEvents() };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: queryRaw,
    calendarEvent: { findMany: nativeFindMany },
    member: { findUnique: memberFindUnique },
  },
}));
vi.mock("@/lib/redis", () => ({ getRedisClient: () => null }));
vi.mock("@/helpers/calendar-invalidation", () => ({
  announceMeetingsChanged: vi.fn(async () => {}),
}));
vi.mock("@/services/connected-calendar-events", async (load) => {
  const actual =
    await load<typeof import("@/services/connected-calendar-events")>();
  return {
    ...actual,
    connectedCalendarEvents: actual.createConnectedCalendarEvents(
      provider.adapter,
    ),
  };
});

import { SOKOSUMI_CALENDAR_ID } from "@/schemas/workspace-calendar.schema";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";
import { expectCoreLog } from "@/test/core-log";
import {
  assertCanViewAs,
  meetingAsSeen,
  nativeEventAsSeen,
  readMeetings,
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
    provider: "googlecalendar" as const,
    calendarVisibility,
    hiddenCalendarEventIds: hidden,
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
  provider.reset();
  connectedCalendarEvents.forget();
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
  const ref = {
    connectionId: CONNECTION,
    provider: "googlecalendar",
    person: OWNER,
  };

  beforeEach(() => {
    connectionRows = [defaultConnectionRow];
    provider.set(CONNECTION, [event]);
  });

  /** The first read only starts the provider read; this one answers. */
  async function readLanded(context: CalendarReadContext) {
    await readMeetings(context);
    await vi.waitFor(() => expect(provider.reads).toHaveLength(1));
    return vi.waitFor(async () => {
      const read = await readMeetings(context);
      expect(read.connectedCalendars?.loading).toEqual([]);
      return read;
    });
  }

  it("answers at once while a calendar is first read, and names it as loading", async () => {
    const release = provider.hold();
    const read = await readMeetings(ctx(OWNER.id));
    expect(read.items).toEqual([]);
    expect(read.connectedCalendars).toEqual({ loading: [ref], unreadable: [] });
    release();
  });

  it("applies each viewer's visibility to one read of the calendar", async () => {
    const first = await readLanded(ctx(TEAMMATE));
    const second = await readMeetings(ctx(OWNER.id));
    expect(provider.reads).toHaveLength(1);
    expect(first.items[0]).toMatchObject({ busy: true, title: null });
    expect(second.items[0]).toMatchObject({ busy: false, title: "Board call" });
    expect(second.connectedCalendars).toEqual({ loading: [], unreadable: [] });
  });

  it("reads as the member named in viewAs", async () => {
    const asTeammate = await readLanded(ctx(OWNER.id, TEAMMATE));
    expect(asTeammate.items[0]).toMatchObject({ busy: true, own: false });
  });

  it("names a calendar the provider will not read as unreadable", async () => {
    expectCoreLog("warn", "A connected calendar could not be read");
    provider.set(CONNECTION, new Error("provider down"));
    await readMeetings(ctx(OWNER.id));
    const read = await vi.waitFor(async () => {
      const next = await readMeetings(ctx(OWNER.id));
      expect(next.connectedCalendars?.loading).toEqual([]);
      return next;
    });
    expect(read.items).toEqual([]);
    expect(read.connectedCalendars).toEqual({ loading: [], unreadable: [ref] });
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
    connectionRows = [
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
        ownerId: OWNER.id,
        ownerName: OWNER.name,
        ownerImage: OWNER.image,
      },
    ];
    provider.set(CONNECTION, [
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
    expect(provider.reads).toEqual([
      {
        connectionId: CONNECTION,
        range: {
          from: new Date("2026-11-05T00:00:00.000Z"),
          to: new Date("2027-02-04T00:00:00.000Z"),
        },
      },
    ]);
  });

  it("stops at the limit", async () => {
    nativeFindMany.mockResolvedValue([
      own("a", "Board 1", "2026-12-06T09:00:00.000Z"),
      own("b", "Board 2", "2026-12-07T09:00:00.000Z"),
    ]);
    const found = await searchOwnMeetings(WORKSPACE, OWNER.id, "board", 2, NOW);
    expect(found).toHaveLength(2);
  });

  it("waits for a calendar it has not read, and leaves out one it cannot read", async () => {
    expectCoreLog("warn", "A connected calendar could not be read");
    const found = await searchOwnMeetings(WORKSPACE, OWNER.id, "board", 5, NOW);
    expect(found.map((entry) => entry.id)).toEqual([
      `meeting:${CONNECTION}:evt-1`,
    ]);
    connectedCalendarEvents.forget();
    provider.set(CONNECTION, new Error("provider down"));
    expect(
      await searchOwnMeetings(WORKSPACE, OWNER.id, "board", 5, NOW),
    ).toEqual([]);
  });

  it("escapes LIKE wildcards in the Sokosumi calendar search", async () => {
    await searchOwnMeetings(WORKSPACE, OWNER.id, "50%_", 5, NOW);
    expect(nativeFindMany.mock.calls[0]![0].where.title).toEqual({
      contains: "50\\%\\_",
      mode: "insensitive",
    });
  });
});
