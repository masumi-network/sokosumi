import { err, ok, type Result } from "neverthrow";
import { redirect } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getWorkspaceCalendarMock = vi.fn();
const getWorkspaceCalendarSourcesMock = vi.fn();
const listTaskAssigneeOptionsMock = vi.fn();
const getProjectByIdMock = vi.fn();
const getProjectCalendarMock = vi.fn();
const getProjectFilterOptionsMock = vi.fn();
const getSessionMock = vi.fn();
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

vi.mock("next/server", () => ({
  connection: () => connectionMock(),
}));

vi.mock("next/cache", () => ({ cacheLife: () => undefined }));

vi.mock("next-intl/server", () => ({
  getTimeZone: () => getTimeZoneMock(),
}));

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

vi.mock("@/app/tasks/utils/task-assignee-options", () => ({
  listTaskAssigneeOptions: (organizationId: string | null) =>
    listTaskAssigneeOptionsMock(organizationId),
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

import {
  loadCalendarPageContext,
  loadWorkspaceCalendarPage,
  resolveCalendarPageQuery,
} from "./load-calendar-page";

const PROJECT = {
  id: "project-1",
  name: "Launch plan",
  logo: null,
  designMd: null,
  briefingUrl: null,
  contextMd: null,
};

describe("resolveCalendarPageQuery", () => {
  it("parses a known Task status and a calendar date", () => {
    const result = resolveCalendarPageQuery("2026-06-18", "READY");

    expect(result.calendarStatus).toBe("READY");
    expect(result.initialDate).toBe("2026-06-18");
    expect(result.range.from).toBeInstanceOf(Date);
    expect(result.range.to).toBeInstanceOf(Date);
  });

  it("starts Agenda at today in the selected timezone and spans the supported horizon", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-23T01:00:00Z"));
    try {
      const result = resolveCalendarPageQuery(
        "2025-01-01",
        undefined,
        "agenda",
        "America/Los_Angeles",
      );
      expect(result.initialDate).toBe("2026-09-22");
      expect(result.range.from.toISOString()).toBe("2026-09-22T07:00:00.000Z");
      expect(result.range.to.getTime() - result.range.from.getTime()).toBe(
        90 * 24 * 60 * 60 * 1000,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the week on today in the selected timezone, not in UTC", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Saturday 11 PM in Los Angeles is already Sunday in UTC.
    vi.setSystemTime(new Date("2026-11-29T07:00:00Z"));
    try {
      const result = resolveCalendarPageQuery(
        undefined,
        undefined,
        "week",
        "America/Los_Angeles",
      );
      expect(result.initialDate).toBe("2026-11-28");
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops an unknown status filter", () => {
    const result = resolveCalendarPageQuery(undefined, "not-a-status");

    expect(result.calendarStatus).toBeUndefined();
  });
});

describe("loadCalendarPageContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getWorkspaceCalendarSourcesMock.mockResolvedValue([
      { sourceId: "project:1" },
    ]);
    listTaskAssigneeOptionsMock.mockResolvedValue([
      { id: "user-1", kind: "user" },
      { id: "coworker-1", kind: "coworker" },
    ]);
  });

  it("loads Core-backed task assignee options with sources", async () => {
    const result = await loadCalendarPageContext("org-1");

    expect(listTaskAssigneeOptionsMock).toHaveBeenCalledWith("org-1");
    expect(result.sources).toEqual([{ sourceId: "project:1" }]);
    expect(result.coworkerOptions).toEqual([
      { id: "user-1", kind: "user" },
      { id: "coworker-1", kind: "coworker" },
    ]);
  });

  it("propagates failures to load authoritative calendar sources", async () => {
    getWorkspaceCalendarSourcesMock.mockRejectedValue(new Error("offline"));

    await expect(loadCalendarPageContext(null)).rejects.toThrow("offline");
  });
});

describe("loadWorkspaceCalendarPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isNewsletterEnabledMock.mockResolvedValue(true);
    getTimeZoneMock.mockResolvedValue("UTC");
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: "org-1" },
      user: { id: "user-1" },
    });
    getWorkspaceCalendarMock.mockResolvedValue({
      items: [{ id: "occurrence-1" }],
      pagination: null,
    });
    getWorkspaceCalendarSourcesMock.mockResolvedValue([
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
    ]);
    listTaskAssigneeOptionsMock.mockResolvedValue([]);
    getProjectFilterOptionsMock.mockResolvedValue([
      { id: "project-1", name: "Open" },
      { id: "project-2", name: "Closed" },
    ]);
    getProjectByIdMock.mockResolvedValue(PROJECT);
    getProjectCalendarMock.mockResolvedValue({
      items: [{ id: "project-occurrence-1" }],
      pagination: null,
    });
  });

  it("loads every page of the selected calendar range for search with the original filters", async () => {
    getWorkspaceCalendarMock
      .mockResolvedValueOnce({
        items: [{ id: "unrelated" }],
        pagination: { nextCursor: "second" },
      })
      .mockResolvedValueOnce({ items: [{ id: "matching" }], pagination: null });
    const result = await loadWorkspaceCalendarPage({
      complete: true,
      searchParams: Promise.resolve({
        projectId: "project-1",
        scope: "owned",
        types: "tasks",
        view: "agenda",
      }),
    });
    expect(result.items.map((item) => item.id)).toEqual([
      "unrelated",
      "matching",
    ]);
    expect(result.pagination).toBeNull();
    expect(getWorkspaceCalendarMock.mock.calls[1]?.[0]).toEqual({
      ...getWorkspaceCalendarMock.mock.calls[0]?.[0],
      cursor: "second",
      limit: 100,
    });
  });

  it("asks Core for every feature, never the deprecated Social flag", async () => {
    const result = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ timezone: "Europe/Berlin" }),
    });
    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({
        types: "tasks,social,newsletter,contacts,marketing,sokoBot,leave",
        timeZone: "Europe/Berlin",
      }),
    );
    const [[calendarQuery]] = getWorkspaceCalendarMock.mock.calls;
    expect(calendarQuery).not.toHaveProperty("includeSocialPosts");
    // The sources endpoint is unchanged.
    expect(getWorkspaceCalendarSourcesMock).toHaveBeenCalledWith({
      includeSocialPosts: "true",
      scope: "workspace",
    });
    expect(result).not.toHaveProperty("includeSocialPosts");
  });

  it("drops Follow-ups from the Core query under a Project, as Core does", async () => {
    await loadWorkspaceCalendarPage({
      projectId: PROJECT.id,
      searchParams: Promise.resolve({ timezone: "Europe/Berlin" }),
    });
    expect(getProjectCalendarMock).toHaveBeenCalledWith(
      PROJECT.id,
      expect.objectContaining({
        types: "tasks,social,newsletter,marketing,sokoBot",
        timeZone: "Europe/Berlin",
      }),
    );
  });

  it("drops Marketing from the Core query under scope=owned, as Core does", async () => {
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({
        scope: "owned",
        timezone: "Europe/Berlin",
      }),
    });
    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({
        types: "tasks,social,newsletter,contacts,sokoBot,leave",
        scope: "owned",
      }),
    );
  });

  it("places all-day items in UTC until the browser reports its zone", async () => {
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ timezone: "Not/AZone" }),
    });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({ timeZone: "UTC" }),
    );
  });

  it("renders a URL without a zone in the zone the browser reported", async () => {
    getTimeZoneMock.mockResolvedValue("Europe/Oslo");

    const result = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({}),
    });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({ timeZone: "Europe/Oslo" }),
    );
    expect(result.renderedTimezone).toBe("Europe/Oslo");
  });

  it("keeps the URL's zone over the reported one", async () => {
    getTimeZoneMock.mockResolvedValue("Europe/Oslo");

    const result = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ timezone: "Asia/Tokyo" }),
    });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({ timeZone: "Asia/Tokyo" }),
    );
    expect(result.renderedTimezone).toBe("Asia/Tokyo");
  });

  it("renders a URL with an unknown zone in the reported one", async () => {
    getTimeZoneMock.mockResolvedValue("Europe/Oslo");

    const result = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ timezone: "garbage" }),
    });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({ timeZone: "Europe/Oslo" }),
    );
    expect(result.renderedTimezone).toBe("Europe/Oslo");
  });

  it("reports whether the workspace has Newsletter, for the Show filter", async () => {
    isNewsletterEnabledMock.mockResolvedValue(false);

    const result = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({}),
    });

    expect(result.newsletterEnabled).toBe(false);
  });

  it("reads the Project from the header scope", async () => {
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({ projectId: "project-1" }),
    });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-1" }),
    );
  });

  it("loads a month, not the agenda, when Social posts are the only feature", async () => {
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({
        types: "social",
        view: "agenda",
        timezone: "UTC",
      }),
    });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({ agendaOnly: undefined, limit: 100 }),
    );
  });

  it.each([
    ["newsletter,contacts", "newsletter,contacts"],
    [undefined, "tasks,social,newsletter,contacts,marketing,sokoBot,leave"],
    ["bogus", "tasks,social,newsletter,contacts,marketing,sokoBot,leave"],
  ])(
    "asks Core only for the selected features (types=%s)",
    async (types, query) => {
      await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({ types }),
      });

      expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
        expect.objectContaining({ types: query }),
      );
    },
  );

  it("leaves Newsletter out when the workspace has none", async () => {
    isNewsletterEnabledMock.mockResolvedValue(false);

    await loadWorkspaceCalendarPage({ searchParams: Promise.resolve({}) });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({
        types: "tasks,social,contacts,marketing,sokoBot,leave",
      }),
    );
  });

  it("lets an embed's fixed features win over the URL, and keeps Social's month", async () => {
    await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({
        types: "tasks,contacts",
        view: "agenda",
        timezone: "UTC",
      }),
      types: ["social"],
    });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({
        types: "social",
        agendaOnly: undefined,
        limit: 100,
      }),
    );
  });

  it("keys the page on the selected features so a change remounts it", async () => {
    const key = async (types: string | undefined) =>
      (
        await loadWorkspaceCalendarPage({
          searchParams: Promise.resolve({ types }),
        })
      ).calendarKey;

    expect(await key("contacts")).not.toBe(await key(undefined));
  });

  it.each([undefined, PROJECT.id])(
    "loads the first ten Agenda occurrences for project %s",
    async (projectId) => {
      await loadWorkspaceCalendarPage({
        projectId,
        searchParams: Promise.resolve({ view: "agenda", timezone: "UTC" }),
      });
      if (projectId) {
        expect(getProjectCalendarMock).toHaveBeenCalledWith(
          projectId,
          expect.objectContaining({ limit: 10 }),
        );
      } else {
        expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
          expect.objectContaining({ limit: 10 }),
        );
      }
    },
  );

  it("loads the workspace Calendar and keeps only schedulable Projects", async () => {
    const result = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({
        assigneeId: "coworker-1",
        date: "2026-06-18",
        projectId: "project-1",
        scope: "owned",
        status: "READY",
      }),
    });

    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({
        assigneeId: "coworker-1",
        projectId: "project-1",
        scope: "owned",
        status: "READY",
      }),
    );
    expect(getProjectCalendarMock).not.toHaveBeenCalled();
    expect(result.project).toBeNull();
    expect(result.items).toEqual([{ id: "occurrence-1" }]);
    expect(result.projectOptions).toEqual([{ id: "project-1", name: "Open" }]);
    expect(result.activeOrganizationId).toBe("org-1");
    expect(result.workspaceId).toBe("workspace-1");
    expect(result.currentUserId).toBe("user-1");
  });

  it("loads the route Project Calendar and ignores query project/source filters", async () => {
    const result = await loadWorkspaceCalendarPage({
      projectId: PROJECT.id,
      searchParams: Promise.resolve({
        assigneeId: "coworker-1",
        date: "2026-06-18",
        projectId: "project-2",
        scope: "owned",
        status: "READY",
      }),
    });

    expect(getProjectByIdMock).toHaveBeenCalledWith(PROJECT.id);
    expect(getProjectCalendarMock).toHaveBeenCalledWith(
      PROJECT.id,
      expect.objectContaining({
        assigneeId: "coworker-1",
        scope: "owned",
        status: "READY",
      }),
    );
    expect(getProjectCalendarMock).toHaveBeenCalledWith(
      PROJECT.id,
      expect.not.objectContaining({
        projectId: expect.anything(),
      }),
    );
    expect(getWorkspaceCalendarMock).not.toHaveBeenCalled();
    expect(getProjectFilterOptionsMock).not.toHaveBeenCalled();
    expect(result.project).toEqual(PROJECT);
    expect(result.sources).toEqual([
      expect.objectContaining({ sourceId: "project:project-1" }),
    ]);
    expect(result.projectOptions).toEqual([
      expect.objectContaining({ id: PROJECT.id }),
    ]);
  });

  it("does not load Project Calendar data when the route Project is missing", async () => {
    getProjectByIdMock.mockResolvedValue(null);

    await expect(
      loadWorkspaceCalendarPage({
        projectId: PROJECT.id,
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    expect(getProjectCalendarMock).not.toHaveBeenCalled();
  });

  // connection() would drop the page from every link prefetch.
  it("reads the page without deferring to the request", async () => {
    const result = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({}),
    });

    expect(result.activeOrganizationId).toBe("org-1");
    expect(connectionMock).not.toHaveBeenCalled();
  });

  // The cached read must not keep an outage as "signed out", so the click
  // renders fresh and the page degrades as before.
  it("renders a session outage fresh on the click", async () => {
    getSessionResultMock.mockResolvedValueOnce(err({ reason: "timeout" }));
    getSessionMock.mockResolvedValue(null);

    const result = await loadWorkspaceCalendarPage({
      searchParams: Promise.resolve({}),
    });

    expect(connectionMock).toHaveBeenCalledOnce();
    expect(result.activeOrganizationId).toBeNull();
  });

  // Any redirect thrown inside the cached read, such as a Core 401 from a
  // service, must reach the prefetch instead of the fresh fallback.
  it("keeps a sign-in redirect from the cached read", async () => {
    getSessionResultMock.mockImplementationOnce(async () =>
      redirect("/signin"),
    );

    await expect(
      loadWorkspaceCalendarPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("NEXT_REDIRECT");

    expect(connectionMock).not.toHaveBeenCalled();
  });

  describe("scheduled Social post horizon", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-01-10T12:00:00Z"));
      getWorkspaceCalendarSourcesMock.mockResolvedValue([
        { sourceId: "workspace:workspace-1", sourceType: "WORKSPACE" },
        {
          sourceId: "project:project-1",
          sourceType: "PROJECT",
          latestScheduledSocialPostAt: new Date("2026-12-31T12:00:00Z"),
        },
        {
          sourceId: "project:project-2",
          sourceType: "PROJECT",
          latestScheduledSocialPostAt: new Date("2027-02-15T12:00:00Z"),
        },
      ]);
    });

    afterEach(() => vi.useRealTimers());

    it("extends the workspace limit to the latest post across projects and clamps later URLs", async () => {
      const result = await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({ date: "2027-03-15" }),
      });

      expect(result.latestDate).toBe("2027-02-01");
      expect(result.initialDate).toBe("2027-02-01");
      expect(result.range.to.getTime()).toBeGreaterThan(
        new Date("2027-02-15T12:00:00Z").getTime(),
      );
      expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
        expect.objectContaining(result.range),
      );
    });

    it.each([undefined, PROJECT.id])(
      "uses only the selected project's posts for route project %s",
      async (routeProjectId) => {
        const result = await loadWorkspaceCalendarPage({
          projectId: routeProjectId,
          searchParams: Promise.resolve({
            date: "2026-12-31",
            projectId: routeProjectId ? "project-2" : PROJECT.id,
          }),
        });

        expect(result.latestDate).toBe("2026-12-01");
        expect(result.initialDate).toBe("2026-12-31");
        expect(result.range.to.getTime()).toBeGreaterThan(
          new Date("2026-12-31T12:00:00Z").getTime(),
        );
      },
    );

    it("loads the owned horizon through the existing sources query", async () => {
      await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({ scope: "owned" }),
      });

      expect(getWorkspaceCalendarSourcesMock).toHaveBeenCalledWith({
        includeSocialPosts: "true",
        scope: "owned",
      });
    });

    it("includes the latest post's month in the calendar timezone", async () => {
      getWorkspaceCalendarSourcesMock.mockResolvedValue([
        { sourceId: "workspace:workspace-1", sourceType: "WORKSPACE" },
        {
          sourceId: "project:project-1",
          latestScheduledSocialPostAt: new Date("2026-07-31T23:00:00Z"),
        },
      ]);
      const result = await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({
          date: "2026-08-15",
          timezone: "Pacific/Kiritimati",
        }),
      });

      expect(result.latestDate).toBe("2026-08-01");
      expect(result.initialDate).toBe("2026-08-15");
    });

    it.each([
      { assigneeId: "coworker-1" },
      { assigneeUserId: "user-1" },
      { status: "READY" },
    ])("keeps the default when filters exclude posts: %s", async (filters) => {
      const result = await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({ ...filters, date: "2027-03-15" }),
      });

      expect(result.latestDate).toBe("2026-03-01");
      expect(result.initialDate).toBe("2026-03-01");
    });

    it("includes the full Social horizon", async () => {
      const result = await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({ date: "2027-03-15" }),
      });

      expect(result.latestDate).toBe("2027-02-01");
      expect(result.initialDate).toBe("2027-02-01");
    });

    it("ignores Social posts when Social is not selected", async () => {
      const result = await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({
          date: "2027-03-15",
          types: "tasks,newsletter",
        }),
      });

      expect(result.latestDate).toBe("2026-03-01");
      expect(result.initialDate).toBe("2026-03-01");
    });

    it("extends the limit to the latest Newsletter issue when Newsletter is selected", async () => {
      getWorkspaceCalendarSourcesMock.mockResolvedValue([
        { sourceId: "workspace:workspace-1", sourceType: "WORKSPACE" },
        {
          sourceId: "project:project-1",
          sourceType: "PROJECT",
          latestScheduledSocialPostAt: new Date("2026-12-31T12:00:00Z"),
          latestScheduledNewsletterIssueAt: new Date("2027-06-15T12:00:00Z"),
        },
      ]);
      const result = await loadWorkspaceCalendarPage({
        searchParams: Promise.resolve({
          date: "2027-07-01",
          types: "newsletter",
        }),
      });

      expect(result.latestDate).toBe("2027-06-01");
      expect(result.initialDate).toBe("2027-06-01");
    });

    it("propagates a project horizon load failure", async () => {
      getWorkspaceCalendarSourcesMock.mockRejectedValue(new Error("offline"));

      await expect(
        loadWorkspaceCalendarPage({
          projectId: PROJECT.id,
          searchParams: Promise.resolve({}),
        }),
      ).rejects.toThrow("offline");
      expect(getProjectCalendarMock).not.toHaveBeenCalled();
    });
  });
});
