import { ok, type Result } from "neverthrow";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { listTaskAssigneeOptions } from "@/app/tasks/utils/task-assignee-options";

const getWorkspaceCalendarMock = vi.fn();
const getWorkspaceCalendarSourcesMock = vi.fn();
const getWorkspaceCalendarConnectionsMock = vi.fn();
const listTaskAssigneeOptionsMock = vi.fn();
const listAwayOnMock = vi.fn();
const getProjectByIdMock = vi.fn();
const getProjectCalendarMock = vi.fn();
const getProjectFilterOptionsMock = vi.fn();
const getSessionMock = vi.fn();
const captureExceptionMock = vi.fn();
const getSessionResultMock = vi.fn(
  async (): Promise<Result<unknown, { reason: string }>> =>
    ok(await getSessionMock()),
);
const connectionMock = vi.fn(async () => undefined);
const isNewsletterEnabledMock = vi.fn();
const getTimeZoneMock = vi.fn();

vi.mock("server-only", () => ({}));
// Node 26's native Temporal ignores faked Date; the pure polyfill reads Date.now().
vi.mock("temporal-polyfill", () => import("temporal-polyfill/implementation"));
vi.mock("@/lib/newsletter-access.server", () => ({
  isNewsletterEnabled: () => isNewsletterEnabledMock(),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/server", () => ({ connection: () => connectionMock() }));
vi.mock("next/cache", () => ({ cacheLife: () => undefined }));
vi.mock("next-intl/server", () => ({ getTimeZone: () => getTimeZoneMock() }));
vi.mock("@/lib/auth/auth.server", () => ({
  getSession: () => getSessionMock(),
  getSessionResult: () => getSessionResultMock(),
}));
vi.mock("@/lib/services/task.service", () => ({
  taskService: {
    getWorkspaceCalendar: (query: unknown) => getWorkspaceCalendarMock(query),
    getWorkspaceCalendarSources: (query?: unknown) =>
      getWorkspaceCalendarSourcesMock(query),
  },
}));
vi.mock("@sentry/nextjs", () => ({
  captureException: (...args: unknown[]) => captureExceptionMock(...args),
}));
vi.mock("@/lib/clients/core.client", () => ({
  coreClient: {
    getWorkspaceCalendarConnections: () =>
      getWorkspaceCalendarConnectionsMock(),
  },
}));
vi.mock("@/app/tasks/utils/task-assignee-options", () => ({
  ASSIGNEE_LEAVE_LIMIT: 100,
  listTaskAssigneeOptions: (
    ...args: Parameters<typeof listTaskAssigneeOptions>
  ) => listTaskAssigneeOptionsMock(...args),
  listAwayOn: (day: string) => listAwayOnMock(day),
  readerToday: () => Promise.resolve("2026-11-30"),
}));
vi.mock("@/lib/services/project.service", () => ({
  projectService: {
    getProjectById: (projectId: string) => getProjectByIdMock(projectId),
    getProjectCalendar: (projectId: string, query: unknown) =>
      getProjectCalendarMock(projectId, query),
  },
}));
vi.mock("@/lib/helpers/project-filter-options", () => ({
  getProjectFilterOptions: (projectId?: string) =>
    getProjectFilterOptionsMock(projectId),
}));

import { CoreApiRequestError } from "@/lib/clients/core.request";

import {
  calendarRangeDays,
  loadWorkspaceCalendarPage,
} from "./load-calendar-page";

const PEOPLE = [
  { id: "user-1", name: "Patrick", image: null, email: "p@example.com" },
];

function run(id: string, at: string, scheduleId = "s1", count?: number) {
  return {
    id,
    kind: "RUN",
    scheduleId,
    scheduledAt: new Date(at),
    ...(count === undefined ? {} : { count }),
  };
}

describe("calendarRangeDays", () => {
  // 2026-12-02 is a Wednesday.
  it("gives each view its own days", () => {
    expect(calendarRangeDays("week", "2026-12-02", "2026-11-30")).toEqual({
      fromDay: "2026-11-30",
      toDay: "2026-12-07",
    });
    expect(calendarRangeDays(null, "2026-12-02", "2026-11-30")).toEqual({
      fromDay: "2026-11-30",
      toDay: "2026-12-07",
    });
    expect(calendarRangeDays("month", "2026-12-02", "2026-11-30")).toEqual({
      fromDay: "2026-11-30",
      toDay: "2027-01-11",
    });
    expect(calendarRangeDays("team", "2026-12-02", "2026-11-30")).toEqual({
      fromDay: "2026-11-30",
      toDay: "2026-12-14",
    });
    expect(calendarRangeDays("day", "2026-12-02", "2026-11-30")).toEqual({
      fromDay: "2026-12-02",
      toDay: "2026-12-03",
    });
    expect(calendarRangeDays("agenda", "2026-12-02", "2026-11-30")).toEqual({
      fromDay: "2026-11-30",
      toDay: "2026-12-14",
    });
  });
});

describe("loadWorkspaceCalendarPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));
    isNewsletterEnabledMock.mockResolvedValue(true);
    getTimeZoneMock.mockResolvedValue("UTC");
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: "org-1" },
      user: { id: "user-1" },
    });
    getWorkspaceCalendarMock.mockResolvedValue({
      items: [run("r1", "2026-12-01T09:00:00Z")],
      pagination: null,
    });
    getWorkspaceCalendarSourcesMock.mockResolvedValue({
      sources: [
        {
          sourceId: "workspace:workspace-1",
          sourceType: "WORKSPACE",
          isSchedulable: true,
        },
        {
          sourceId: "project:project-1",
          sourceType: "PROJECT",
          isSchedulable: true,
        },
        {
          sourceId: "project:project-2",
          sourceType: "PROJECT",
          isSchedulable: false,
        },
      ],
      features: [],
      people: [
        ...PEOPLE,
        { id: "person:team-row", name: "Team row", image: null, email: null },
      ],
      canViewAs: true,
    });
    getWorkspaceCalendarConnectionsMock.mockResolvedValue({
      data: [
        {
          id: "c1",
          provider: "googlecalendar",
          name: "Google Calendar",
          calendarVisibility: "BUSY",
          hiddenEventCount: 0,
        },
      ],
    });
    listTaskAssigneeOptionsMock.mockImplementation(
      async (...[, options]: Parameters<typeof listTaskAssigneeOptions>) => {
        await Promise.all([options?.members, options?.away]);
        return [];
      },
    );
    listAwayOnMock.mockResolvedValue(new Map());
    getProjectFilterOptionsMock.mockResolvedValue([
      { id: "project-1", name: "Open" },
      { id: "project-2", name: "Closed" },
    ]);
    getProjectByIdMock.mockResolvedValue(null);
    getProjectCalendarMock.mockResolvedValue({ items: [], pagination: null });
  });

  it("reads the week raw, with every layer, and hands over the team and connections", async () => {
    const page = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({
        view: "week",
        date: "2026-12-02",
        types: "social",
      }),
    });
    const query = getWorkspaceCalendarMock.mock.calls[0]?.[0];
    expect(query).toMatchObject({
      types:
        "tasks,sokoBot,social,newsletter,marketing,contacts,leave,meetings",
      from: new Date("2026-11-30T00:00:00Z"),
      to: new Date("2026-12-07T00:00:00Z"),
      limit: 3000,
    });
    expect(query.collapse).toBeUndefined();
    expect(page.view).toBe("week");
    expect(page.todayKey).toBe("2026-11-30");
    expect(page.people).toEqual([
      ...PEOPLE,
      { id: "person:team-row", name: "Team row", image: null, email: null },
    ]);
    expect(page.canViewAs).toBe(true);
    expect(page.connections).toHaveLength(1);
    expect(page.projectOptions.map((option) => option.id)).toEqual([
      "project-1",
    ]);
  });

  it("reports a failed connections read and still shows the calendar", async () => {
    const error = new CoreApiRequestError("jane@example.com", {
      status: 500,
      kind: "kind@example.com",
      requestId: "request@example.com",
      details: "details@example.com",
    });
    getWorkspaceCalendarConnectionsMock.mockRejectedValue(error);

    const page = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "week" }),
    });

    expect(page.connections).toEqual([]);
    expect(captureExceptionMock).toHaveBeenCalledOnce();
    const [reported, context] = captureExceptionMock.mock.calls[0] ?? [];
    expect(reported).toEqual(new Error("Calendar connections read failed"));
    expect(reported.cause).toBeUndefined();
    expect(context).toEqual({ extra: { status: 500 } });
  });

  it("does not report a viewer Core refuses the connections read", async () => {
    getWorkspaceCalendarConnectionsMock.mockRejectedValue(
      new CoreApiRequestError("Workspace is missing", { status: 403 }),
    );

    const page = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "week" }),
    });

    expect(page.connections).toEqual([]);
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it("reads the entries beside the sources and the team, not after them", async () => {
    let releaseSources: () => void = () => undefined;
    const sources = await getWorkspaceCalendarSourcesMock();
    getWorkspaceCalendarSourcesMock.mockReturnValue(
      new Promise((resolve) => {
        releaseSources = () => resolve(sources);
      }),
    );
    const page = loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "week", date: "2026-12-02" }),
    });
    try {
      await vi.waitFor(() =>
        expect(getWorkspaceCalendarMock).toHaveBeenCalledTimes(1),
      );
    } finally {
      releaseSources();
      await page.catch(() => undefined);
    }
    expect((await page).items).toHaveLength(1);
  });

  it("passes on a failed Core range read after retrying outside the private cache", async () => {
    getWorkspaceCalendarMock.mockRejectedValue(
      new CoreApiRequestError("Key: to - to must be after from", {
        status: 422,
      }),
    );
    await expect(
      loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({ view: "week", date: "2026-12-02" }),
      }),
    ).rejects.toThrow("to must be after from");
    expect(connectionMock).toHaveBeenCalledOnce();
    expect(getWorkspaceCalendarMock).toHaveBeenCalledTimes(2);
  });

  it("opens a month with one entries request and reuses its people and today's leave in the Task picker", async () => {
    getWorkspaceCalendarMock.mockResolvedValue({
      items: [
        {
          kind: "companyLeave",
          userId: "user-1",
          date: "2026-11-30",
          from: "2026-11-29",
          to: "2026-12-01",
        },
        {
          kind: "companyLeave",
          userId: "other",
          date: "2026-12-01",
          from: "2026-12-01",
          to: "2026-12-02",
        },
      ],
      pagination: { nextCursor: null },
    });
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "month", date: "2026-12-02" }),
    });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ collapse: "day" }),
    );
    const [organizationId, shared] = listTaskAssigneeOptionsMock.mock.calls[0];
    expect(organizationId).toBe("org-1");
    await expect(shared.members).resolves.toMatchObject([
      { id: "user-1", kind: "user" },
    ]);
    await expect(shared.away).resolves.toEqual(
      new Map([["user-1", { from: "2026-11-29", to: "2026-12-01" }]]),
    );
    expect(listAwayOnMock).not.toHaveBeenCalled();
  });

  it("reads today's leave for the picker when the calendar shows a different week", async () => {
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "week", date: "2026-11-15" }),
    });

    expect(listAwayOnMock).toHaveBeenCalledExactlyOnceWith("2026-11-30");
  });

  it("rejects a date it cannot place before starting any Core read", async () => {
    getWorkspaceCalendarSourcesMock.mockRejectedValue(new Error("Core down"));
    await expect(
      loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({ view: "month", date: "2026-00-01" }),
      }),
    ).rejects.toThrow();
    expect(getWorkspaceCalendarSourcesMock).not.toHaveBeenCalled();
    expect(getProjectByIdMock).not.toHaveBeenCalled();
  });

  it("follows Core's Month cursors and preserves whole Folded day counts in order", async () => {
    getWorkspaceCalendarMock
      .mockResolvedValueOnce({
        items: [run("a", "2026-12-01T01:00:00Z", "s1", 4)],
        pagination: { nextCursor: "c2" },
      })
      .mockResolvedValueOnce({
        items: [run("b", "2026-12-02T01:00:00Z", "s1", 2)],
        pagination: { nextCursor: "c3" },
      })
      .mockResolvedValueOnce({
        items: [run("c", "2026-12-03T01:00:00Z", "s1", 7)],
        pagination: { nextCursor: null },
      });
    const page = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "month", date: "2026-12-15" }),
    });
    const queries = getWorkspaceCalendarMock.mock.calls.map(([query]) => query);
    expect(queries.map((query) => query.cursor)).toEqual([
      undefined,
      "c2",
      "c3",
    ]);
    for (const query of queries) {
      expect(query).toMatchObject({ collapse: "day", limit: 3000 });
    }
    expect(
      page.items.map((item) => [item.id, "count" in item ? item.count : null]),
    ).toEqual([
      ["a", 4],
      ["b", 2],
      ["c", 7],
    ]);
  });

  it("cuts a month grid at Core's 90-day horizon", async () => {
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "month", date: "2027-02-15" }),
    });
    const query = getWorkspaceCalendarMock.mock.calls[0]?.[0];
    expect(query.to.toISOString()).toBe("2027-02-28T10:00:00.000Z");
  });

  it("lets Find a time read the week it loaded, meetings and leave included", async () => {
    const page = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "week", date: "2026-12-02" }),
    });
    expect(page.freeTimeRange).toEqual({
      fromDay: "2026-11-30",
      toDay: "2026-12-07",
    });
  });

  it("stops Find a time before the day Core's horizon cuts", async () => {
    const page = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "month", date: "2027-02-15" }),
    });
    expect(page.freeTimeRange).toEqual({
      fromDay: "2027-02-01",
      toDay: "2027-02-28",
    });
  });

  it("gives Find a time nothing when the read leaves out meetings or leave, or is someone else's", async () => {
    for (const searchParams of [
      { projectId: "project-1" },
      { viewAs: "user-2" },
    ]) {
      const page = await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve(searchParams),
      });
      expect(page.freeTimeRange).toBeNull();
    }
    const embed = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({}),
      types: ["leave"],
    });
    expect(embed.freeTimeRange).toBeNull();
  });

  it("names the connected calendars the read is missing and gives Find a time nothing", async () => {
    const calendar = {
      connectionId: "connection-1",
      provider: "googlecalendar",
      person: { id: "user-2", name: "Ada", image: null },
    };
    for (const connectedCalendars of [
      { loading: [calendar], unreadable: [] },
      { loading: [], unreadable: [calendar] },
    ]) {
      getWorkspaceCalendarMock.mockResolvedValueOnce({
        items: [],
        pagination: { nextCursor: null, connectedCalendars },
      });
      const page = await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({ view: "week", date: "2026-12-02" }),
      });
      expect(page.missingCalendars).toEqual(connectedCalendars);
      expect(page.freeTimeRange).toBeNull();
    }
  });

  it("counts a calendar a later page is missing, even when the first page had it", async () => {
    const calendar = {
      connectionId: "connection-1",
      provider: "googlecalendar",
      person: { id: "user-2", name: "Ada", image: null },
    };
    getWorkspaceCalendarMock
      .mockResolvedValueOnce({
        items: [],
        pagination: {
          nextCursor: "c2",
          connectedCalendars: { loading: [], unreadable: [] },
        },
      })
      .mockResolvedValueOnce({
        items: [],
        pagination: {
          nextCursor: null,
          connectedCalendars: { loading: [calendar], unreadable: [] },
        },
      });
    const page = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "week", date: "2026-12-02" }),
    });
    expect(page.missingCalendars).toEqual({
      loading: [calendar],
      unreadable: [],
    });
    expect(page.freeTimeRange).toBeNull();
  });

  it("lets an embed's layers and default view win, and skips the connections read", async () => {
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ types: "tasks" }),
      types: ["leave"],
      defaultView: "team",
    });
    expect(getWorkspaceCalendarMock.mock.calls[0]?.[0]).toMatchObject({
      types: "leave",
      collapse: "day",
      to: new Date("2026-12-14T00:00:00Z"),
    });
    expect(getWorkspaceCalendarConnectionsMock).not.toHaveBeenCalled();
  });

  it("passes viewAs only to someone who may use it", async () => {
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ viewAs: "user-2" }),
    });
    expect(getWorkspaceCalendarMock.mock.calls[0]?.[0]).toMatchObject({
      viewAs: "user-2",
    });
    getWorkspaceCalendarSourcesMock.mockResolvedValue({
      sources: [
        {
          sourceId: "workspace:workspace-1",
          sourceType: "WORKSPACE",
          isSchedulable: true,
        },
      ],
      features: [],
      people: PEOPLE,
      canViewAs: false,
    });
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ viewAs: "user-2" }),
    });
    expect(getWorkspaceCalendarMock.mock.calls[1]?.[0].viewAs).toBeUndefined();
  });

  it("keeps one key when a phone's default view becomes Agenda, so an open form survives", async () => {
    const key = async (view?: string) =>
      (
        await loadWorkspaceCalendarPage({
          searchParams: Promise.resolve({ view }),
        })
      ).calendarKey;
    expect(await key("agenda")).toBe(await key(undefined));
    expect(await key("week")).not.toBe(await key(undefined));
  });

  it("keeps one key for days of the same range and changes it for another range", async () => {
    const key = async (view: string, date: string) =>
      (
        await loadWorkspaceCalendarPage({
          searchParams: Promise.resolve({ view, date }),
        })
      ).calendarKey;
    // Dec 21 to 27 is one week; picking inside it then refreshing must not remount.
    expect(await key("week", "2026-12-21")).toBe(
      await key("week", "2026-12-24"),
    );
    expect(await key("week", "2026-12-21")).not.toBe(
      await key("week", "2026-12-28"),
    );
    expect(await key("month", "2026-12-02")).toBe(
      await key("month", "2026-12-24"),
    );
    expect(await key("day", "2026-12-21")).not.toBe(
      await key("day", "2026-12-22"),
    );
  });

  it("renders a URL without a zone in the zone the browser reported", async () => {
    getTimeZoneMock.mockResolvedValue("Europe/Berlin");
    const page = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ view: "week", date: "2026-12-02" }),
    });
    expect(page.renderedTimezone).toBe("Europe/Berlin");
    expect(getWorkspaceCalendarMock.mock.calls[0]?.[0]).toMatchObject({
      timeZone: "Europe/Berlin",
      from: new Date("2026-11-29T23:00:00Z"),
    });
  });

  it("answers 404 for a route Project that is not there", async () => {
    await expect(
      loadWorkspaceCalendarPage({
        projectId: "missing",
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(getProjectCalendarMock).not.toHaveBeenCalled();
  });

  it("reads the route Project's Calendar and keeps only its source", async () => {
    getProjectByIdMock.mockResolvedValue({
      id: "project-1",
      name: "Launch plan",
      workspaceId: "workspace-1",
      logo: null,
      designMd: null,
      briefingUrl: null,
      contextMd: null,
    });
    const page = await loadWorkspaceCalendarPage({
      projectId: "project-1",
      searchParams: Promise.resolve({}),
    });
    expect(getProjectCalendarMock).toHaveBeenCalledWith(
      "project-1",
      expect.objectContaining({
        types: "tasks,sokoBot,social,newsletter,marketing",
        limit: 3000,
      }),
    );
    expect(page.sources.map((source) => source.sourceId)).toEqual([
      "project:project-1",
    ]);
  });
});
