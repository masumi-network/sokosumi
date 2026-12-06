import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  integrationFindMany,
  memberFindUnique,
  fetchEvents,
  fetchPage,
  nativeFindMany,
} = vi.hoisted(() => ({
  integrationFindMany: vi.fn(),
  memberFindUnique: vi.fn(),
  fetchEvents: vi.fn(),
  fetchPage: vi.fn(),
  nativeFindMany: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotIntegration: { findMany: integrationFindMany },
    calendarEvent: { findMany: nativeFindMany },
    member: { findUnique: memberFindUnique },
  },
}));
vi.mock("@/services/soko-bot-integrations.service", async (load) => ({
  ...(await load<object>()),
  fetchCalendarEvents: fetchEvents,
  fetchCalendarPage: fetchPage,
}));

import { SOKOSUMI_CALENDAR_ID } from "@/schemas/workspace-calendar.schema";
import { expectCoreLog } from "@/test/core-log";
import {
  assertCanViewAs,
  clearMeetingsCache,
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
    provider: "googlecalendar",
    calendarVisibility,
    hiddenCalendarEventIds: hidden,
    updatedAt: new Date(0),
  };
}

beforeEach(() => {
  nativeFindMany.mockResolvedValue([]);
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
    fetchEvents.mockResolvedValue([event]);
  });

  it("reads each connection once per five minutes for the same range", async () => {
    const first = await readMeetings(ctx(TEAMMATE));
    const second = await readMeetings(ctx(OWNER.id));
    expect(fetchEvents).toHaveBeenCalledTimes(1);
    expect(first.items[0]).toMatchObject({ busy: true, title: null });
    expect(second.items[0]).toMatchObject({ busy: false, title: "Board call" });
  });

  it("does not read a private calendar for a teammate at all", async () => {
    integrationFindMany.mockResolvedValue([
      {
        id: CONNECTION,
        sokoBotId: "33333333-3333-7333-8333-333333333333",
        provider: "googlecalendar",
        composioAccountId: "acc",
        connectorUserId: null,
        cursor: null,
        updatedAt: new Date(0),
        calendarVisibility: "PRIVATE",
        hiddenCalendarEventIds: [],
        sokoBot: { user: OWNER },
      },
    ]);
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
    fetchPage.mockReset();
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
    fetchPage.mockResolvedValue({
      events: [event, { ...event, id: "evt-2", title: "Lunch" }],
      raw: [],
      nextPageToken: null,
    });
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

  it("finds a connected event on a later provider page", async () => {
    fetchPage
      .mockResolvedValueOnce({
        events: [{ ...event, id: "evt-2", title: "Lunch" }],
        raw: [],
        nextPageToken: "page-2",
      })
      .mockResolvedValueOnce({
        events: [{ ...event, id: "evt-9", title: "Board retro" }],
        raw: [],
        nextPageToken: null,
      });
    const found = await searchOwnMeetings(WORKSPACE, OWNER.id, "retro", 5, NOW);
    expect(found.map((entry) => entry.id)).toEqual([
      `meeting:${CONNECTION}:evt-9`,
    ]);
    expect(fetchPage.mock.calls[1]![1]).toMatchObject({ pageToken: "page-2" });
  });

  it("stops following pages after four", async () => {
    fetchPage.mockResolvedValue({ events: [], raw: [], nextPageToken: "more" });
    await searchOwnMeetings(WORKSPACE, OWNER.id, "board", 5, NOW);
    expect(fetchPage).toHaveBeenCalledTimes(4);
  });

  it("escapes LIKE wildcards in the Sokosumi calendar search", async () => {
    await searchOwnMeetings(WORKSPACE, OWNER.id, "50%_", 5, NOW);
    expect(nativeFindMany.mock.calls[0]![0].where.title).toEqual({
      contains: "50\\%\\_",
      mode: "insensitive",
    });
  });
});
