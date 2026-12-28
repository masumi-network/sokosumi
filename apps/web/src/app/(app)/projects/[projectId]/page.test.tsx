import { expectConsole } from "@sokosumi/utils/test-console";
import { render as renderBare, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECTS_WORKSPACE_SHELL_CLASS } from "@/app/projects/constants";
import messages from "@/messages/en.json";

const {
  connectionMock,
  projectServiceMock,
  notificationServiceMock,
  taskServiceMock,
  taskScheduleServiceMock,
  workspaceColumnMock,
  notFoundMock,
} = vi.hoisted(() => ({
  connectionMock: vi.fn(async () => undefined),
  projectServiceMock: {
    getProjectCloseStatus: vi.fn(),
    getProjectById: vi.fn(),
    getProjectsStats: vi.fn(),
    isProjectHidden: vi.fn(async () => false),
    listRecentActivity: vi.fn(),
    listProjectTables: vi.fn(),
  },
  notificationServiceMock: { listNeedsYou: vi.fn() },
  taskServiceMock: { listTasks: vi.fn() },
  taskScheduleServiceMock: { listSchedules: vi.fn() },
  workspaceColumnMock: vi.fn(),
  notFoundMock: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: () => undefined }));
vi.mock("next/server", () => ({ connection: connectionMock }));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: notFoundMock,
  // The project tab bar reads the current route to mark its own tab.
  usePathname: () => "/projects/project-1",
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("next-intl/server", async () => {
  const { createTestFormatter } = await import("@/test/intl-formatter");
  return {
    getFormatter: async () => createTestFormatter(),
    getTranslations: async (namespace: string) => (key: string) =>
      `${namespace}.${key}`,
  };
});

vi.mock("@/lib/services/project.service", () => ({
  projectService: projectServiceMock,
}));
vi.mock("@/lib/services/task.service", () => ({
  taskService: taskServiceMock,
}));
vi.mock("@/lib/services/task-schedule.service", () => ({
  taskScheduleService: taskScheduleServiceMock,
}));
vi.mock("@/app/tasks/utils/task-schedule-assignee-options", () => ({
  loadTaskScheduleAssigneeOptions: async () => ({ displayOptions: [] }),
}));
vi.mock("@/lib/services/notification.service", () => ({
  notificationService: notificationServiceMock,
}));

// The panels are async Server Components, which this harness cannot render;
// their own tests cover the rows. Here: what the page hands them.
vi.mock("@/app/projects/components/workspace-column", async () => ({
  panelFeed: (
    await vi.importActual<
      typeof import("@/app/projects/components/workspace-column")
    >("@/app/projects/components/workspace-column")
  ).panelFeed,
  requestPanelFeed: (
    await vi.importActual<
      typeof import("@/app/projects/components/workspace-column")
    >("@/app/projects/components/workspace-column")
  ).requestPanelFeed,
  WorkspaceColumn: (props: Record<string, unknown>) => {
    workspaceColumnMock(props);
    return <div data-testid="workspace-column" />;
  },
}));

// The Bots tab asks Core about shared bots; off by default.
const listSharedMock = vi.fn(async (): Promise<unknown> => null);
const getActiveOrganizationIdMock = vi.fn(
  async (): Promise<string | null> => null,
);
vi.mock("@/lib/services/soko-bot.service", () => ({
  sokoBotService: { listShared: () => listSharedMock() },
}));
vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getActiveOrganizationId: () => getActiveOrganizationIdMock(),
  },
}));

// Stubbed: the pin reads the reader's Pin list through react-query, and this
// file is about the page, not about Pin state.
vi.mock("@/app/projects/components/project-header-actions", () => ({
  ProjectHeaderActions: ({
    cmo,
    isHidden,
  }: {
    cmo?: boolean;
    isHidden?: boolean;
  }) => (
    <div
      data-testid="project-header-actions"
      data-cmo={String(Boolean(cmo))}
      data-hidden={String(isHidden)}
    >
      <div>Pin project</div>
      <div>Project actions</div>
    </div>
  ),
}));

vi.mock("@/components/cmo-project-banner", () => ({
  CmoProjectBanner: ({ projectId }: { projectId: string }) => (
    <div data-testid="cmo-project-banner">{projectId}</div>
  ),
}));

vi.mock("@/app/projects/components/project-close-status", () => ({
  ProjectCloseStatusCard: ({ status }: { status: { state: string } }) => (
    <div data-testid="project-close-status">{status.state}</div>
  ),
}));

vi.mock("@/app/projects/organization-brand-name", () => ({
  organizationBrandName: async () => null,
}));

vi.mock("@/app/projects/components/project-brand-card", () => ({
  ProjectBrandProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  ProjectBrandCard: ({ readOnly }: { readOnly?: boolean }) => (
    <div data-testid="brand-card" data-read-only={String(Boolean(readOnly))}>
      Brand card
    </div>
  ),
}));

/** Find in the header is a client part, so it reads the client's messages. */
function render(ui: ReactNode) {
  return renderBare(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {ui}
    </NextIntlClientProvider>,
  );
}

function buildProject() {
  return {
    id: "project-1",
    workspaceId: "workspace-1",
    name: "Launch plan",
    briefing: null,
    briefingUrl: null,
    websiteUrl: "https://example.com/about",
    logo: null,
    designMd: null,
    memoryEnabled: true,
    memoryModel: {
      id: "mistral/mistral-medium-latest",
      label: "Mistral Medium",
      region: "eu",
    },
    contextMd: null,
    contextMdUpdating: false,
    latestUpdate: null,
    projectRevision: 3,
    cmo: false,
    closingAt: null,
    closedAt: null,
    createdAt: new Date("2026-05-27T10:00:00.000Z"),
    updatedAt: new Date("2026-05-27T10:00:00.000Z"),
  };
}

function stats(byStatus: Array<{ status: string; count: number }>) {
  return [
    {
      projectId: "project-1",
      tasks: {
        total: byStatus.reduce((sum, row) => sum + row.count, 0),
        byStatus,
      },
      jobs: { total: 0, byStatus: [] },
    },
  ];
}

describe("ProjectDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    projectServiceMock.getProjectsStats.mockResolvedValue(stats([]));
    projectServiceMock.listRecentActivity.mockResolvedValue([]);
    projectServiceMock.listProjectTables.mockResolvedValue([]);
    taskServiceMock.listTasks.mockResolvedValue({
      tasks: [],
      pagination: null,
    });
    taskScheduleServiceMock.listSchedules.mockResolvedValue({
      schedules: [],
      nextCursor: null,
    });
    notificationServiceMock.listNeedsYou.mockResolvedValue([]);
  });

  it("calls notFound when the project is missing", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(null);

    const { default: ProjectDetailPage } = await import("./page");

    await expect(
      ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-missing" }),
      }),
    ).rejects.toThrow("NOT_FOUND");

    expect(projectServiceMock.getProjectById).toHaveBeenCalledWith(
      "project-missing",
    );
    expect(projectServiceMock.getProjectsStats).not.toHaveBeenCalled();
    expect(notFoundMock).toHaveBeenCalledOnce();
  });

  // A cached 404 would outlive the stale window: nothing on a 404 page
  // refreshes it. So a miss reads the project again, fresh.
  it("reads a missing project again, fresh, before the 404", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(null);

    const { default: ProjectDetailPage } = await import("./page");

    await expect(
      ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-missing" }),
      }),
    ).rejects.toThrow("NOT_FOUND");

    expect(connectionMock).toHaveBeenCalledOnce();
    expect(projectServiceMock.getProjectById).toHaveBeenCalledTimes(2);
  });

  // A connection() the page awaits would drop the Overview from a link
  // prefetch. This proves only that the page renders without it, and that
  // the uncached panel reads wait for it.
  it("renders the Overview while the request has not come, and reads the panels only after it", async () => {
    connectionMock.mockReturnValue(new Promise(() => {}));
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());

    const { default: ProjectDetailPage } = await import("./page");
    try {
      render(
        await ProjectDetailPage({
          params: Promise.resolve({ projectId: "project-1" }),
        }),
      );

      expect(screen.getByText("Launch plan")).toBeInTheDocument();
      expect(notificationServiceMock.listNeedsYou).not.toHaveBeenCalled();
      expect(projectServiceMock.listRecentActivity).not.toHaveBeenCalled();
    } finally {
      connectionMock.mockReset();
      connectionMock.mockImplementation(async () => undefined);
    }
  });

  // A prefetch must not keep a failed read as the page the click opens.
  it("renders a failed project read fresh on the click", async () => {
    projectServiceMock.getProjectById
      .mockRejectedValueOnce(new Error("Core answered 503"))
      .mockResolvedValue(buildProject());

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    // The panels' feeds call connection() too, so count the fresh read.
    expect(projectServiceMock.getProjectById).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Launch plan")).toBeInTheDocument();
  });

  it("is one column of what the project is, above its panels", async () => {
    const project = buildProject();
    projectServiceMock.getProjectById.mockResolvedValue(project);

    const { default: ProjectDetailPage } = await import("./page");

    const html = await ProjectDetailPage({
      params: Promise.resolve({ projectId: "project-1" }),
    });

    expect(projectServiceMock.getProjectCloseStatus).not.toHaveBeenCalled();
    expect(projectServiceMock.getProjectsStats).toHaveBeenCalledWith([
      "project-1",
    ]);
    expect(notFoundMock).not.toHaveBeenCalled();

    const { container } = render(html);
    // The width and gutter of every page the sidebar opens.
    expect(container.firstChild).toHaveClass(
      ...PROJECTS_WORKSPACE_SHELL_CLASS.split(" "),
    );
    expect(container.firstChild).not.toHaveClass("-mx-4");
    expect(
      screen.getByRole("heading", { level: 1, name: "Launch plan" }),
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByLabelText("App.Projects.Detail.header.properties"),
      ).getByRole("link", { name: /example.com/ }),
    ).toHaveAttribute("href", "https://example.com/about");
    expect(
      screen.getByRole("heading", { name: "App.Projects.Detail.briefing" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("project-latest-update"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("brand-card")).toBeInTheDocument();

    // Every removed section, asserted absent rather than assumed gone: the
    // calendar and the workspace tiles are top-level destinations or gone,
    // needs-attention is gone, and memory has a tab of its own.
    expect(
      screen.queryByTestId("needs-attention-section"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/modules\.title/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/modules\.comingSoonList/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("project-memory-panel"),
    ).not.toBeInTheDocument();
    for (const href of [
      "/projects/project-1/calendar",
      "/projects/project-1/studio",
      "/drive?view=tasks&projectId=project-1",
    ]) {
      expect(container.querySelector(`a[href="${href}"]`)).toBeNull();
    }

    // No rail: the sections read top to bottom in one column that fills its
    // track, the briefing first, the brand last, the panels after it.
    expect(container.querySelector("aside")).toBeNull();
    const column = screen.getByTestId("project-briefing").closest(".space-y-8");
    expect(column?.className).not.toContain("max-w-3xl");
    const sections = [
      "project-status-strip",
      "project-briefing",
      "project-tasks",
      "project-schedules",
      "project-tables",
      "brand-card",
    ].map((testId) => screen.getByTestId(testId));
    expect([...(column?.children ?? [])]).toEqual(sections);
    expect(
      screen
        .getByTestId("brand-card")
        .compareDocumentPosition(screen.getByTestId("workspace-column")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("reads the project's newest Tasks and Schedules, and says when there are none", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    expect(taskServiceMock.listTasks).toHaveBeenCalledExactlyOnceWith({
      projectId: "project-1",
      scope: "workspace",
      sort: "updatedAt",
      limit: 5,
    });
    expect(
      taskScheduleServiceMock.listSchedules,
    ).toHaveBeenCalledExactlyOnceWith({ projectId: "project-1", limit: 5 });
    expect(screen.getByTestId("project-tasks")).toHaveTextContent(
      "App.Tasks.List.empty.title",
    );
    expect(screen.getByTestId("project-schedules")).toHaveTextContent(
      "App.Tasks.Schedules.empty.title",
    );
  });

  it("leaves Tasks and Schedules out when they fail to load", async () => {
    expectConsole("warn", "Project Overview tasks failed");
    expectConsole("warn", "Project Overview schedules failed");
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());
    taskServiceMock.listTasks.mockRejectedValue(new Error("down"));
    taskScheduleServiceMock.listSchedules.mockRejectedValue(new Error("down"));

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    expect(screen.queryByTestId("project-tasks")).toBeNull();
    expect(screen.queryByTestId("project-schedules")).toBeNull();
    expect(screen.getByTestId("project-briefing")).toBeInTheDocument();
  });

  it.each([
    [false, "an ordinary Project"],
    [true, "a CMO Project"],
  ])(
    "marks and locks the page only for a CMO Project (cmo %s: %s)",
    async (cmo) => {
      projectServiceMock.getProjectById.mockResolvedValue({
        ...buildProject(),
        cmo,
      });

      const { default: ProjectDetailPage } = await import("./page");
      render(
        await ProjectDetailPage({
          params: Promise.resolve({ projectId: "project-1" }),
        }),
      );

      expect(screen.queryByTestId("cmo-project-banner") !== null).toBe(cmo);
      // Edit and Close live in the header menu, which hides them on `cmo`.
      expect(screen.getByTestId("project-header-actions")).toHaveAttribute(
        "data-cmo",
        String(cmo),
      );
      expect(screen.getByTestId("brand-card")).toHaveAttribute(
        "data-read-only",
        String(cmo),
      );
      expect(
        screen.queryByRole("link", {
          name: "App.Projects.Detail.writeBriefing",
        }) !== null,
      ).toBe(!cmo);
    },
  );

  it("navigates Overview, Design and Memory, and nothing else", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    const tabs = screen.getByRole("navigation");
    // Social is a destination in the sidebar now, scoped by `?projectId=`, so
    // it is no longer a tab of the project it posts for.
    expect(
      Array.from(tabs.querySelectorAll("a")).map((link) =>
        link.getAttribute("href"),
      ),
    ).toEqual([
      "/projects/project-1",
      "/projects/project-1/design-md",
      "/projects/project-1/memory",
    ]);
    // Overview is the default tab, and it is the one that is open.
    expect(
      screen.getByRole("link", { name: "App.Projects.Detail.tabs.overview" }),
    ).toHaveAttribute("aria-current", "page");
  });

  // Read inside the prefetch cache: the header would read it outside, and an
  // uncached Core read while a prefetch renders cuts that prefetch short.
  it("hands the header the cached Hidden state", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());
    projectServiceMock.isProjectHidden.mockResolvedValueOnce(true);

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    expect(screen.getByTestId("project-header-actions")).toHaveAttribute(
      "data-hidden",
      "true",
    );
  });

  it("adds the Bots tab in an organization with shared bots", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());
    listSharedMock.mockResolvedValueOnce([{ id: "bot-1" }]);
    getActiveOrganizationIdMock.mockResolvedValueOnce("org-1");

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    expect(
      screen.getByRole("link", { name: "App.Projects.Detail.tabs.bots" }),
    ).toHaveAttribute("href", "/projects/project-1/bots");
  });

  it("counts the Tasks board's columns, each linking to the project's board", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());
    projectServiceMock.getProjectsStats.mockResolvedValue(
      stats([
        // In progress: Running and Awaiting external.
        { status: "RUNNING", count: 3 },
        { status: "AWAITING_EXTERNAL", count: 1 },
        // Input required: every status the board puts there.
        { status: "INPUT_REQUIRED", count: 2 },
        { status: "APPROVAL_REQUIRED", count: 1 },
        { status: "OUT_OF_CREDITS", count: 1 },
        // Todo and backlog are on the board but not in the strip.
        { status: "READY", count: 4 },
        { status: "DRAFT", count: 2 },
        // Done: completed, failed and canceled.
        { status: "COMPLETED", count: 12 },
        { status: "FAILED", count: 1 },
        { status: "CANCELED", count: 1 },
      ]),
    );

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    const running = screen.getByTestId("project-status-running");
    const waiting = screen.getByTestId("project-status-waiting");
    const done = screen.getByTestId("project-status-done");
    expect(running).toHaveTextContent("App.Projects.Detail.stats.running4");
    expect(waiting).toHaveTextContent("App.Projects.Detail.stats.waiting4");
    expect(done).toHaveTextContent("App.Projects.Detail.stats.done14");
    // Each opens the project's board, where its column shows that number.
    for (const link of [running, waiting, done]) {
      expect(link).toHaveAttribute(
        "href",
        "/tasks?projectId=project-1&scope=workspace",
      );
    }
    expect(screen.queryByTestId("project-status-open")).toBeNull();
  });

  it("leaves the strip out when the counts fail to load", async () => {
    expectConsole("warn", "Project Overview task counts failed");
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());
    projectServiceMock.getProjectsStats.mockRejectedValue(new Error("down"));

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    expect(screen.queryByTestId("project-status-strip")).toBeNull();
    expect(screen.getByTestId("project-briefing")).toBeInTheDocument();
  });

  it("lists the Tables put on the project, read for this project only", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());
    projectServiceMock.listProjectTables.mockResolvedValue([
      {
        id: "table-1",
        title: "Leads",
        updatedAt: "2026-12-08T10:00:00.000Z",
      },
    ]);

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    expect(projectServiceMock.listProjectTables).toHaveBeenCalledWith(
      "project-1",
      5,
    );
    const section = screen.getByTestId("project-tables");
    expect(section.closest(".space-y-8")).not.toBeNull();
    expect(
      screen.getByRole("link", { name: /Leads/ }).getAttribute("href"),
    ).toBe("/tables/table-1");
  });

  it("leaves Tables out when they fail to load", async () => {
    expectConsole("warn", "Project Overview tables failed");
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());
    projectServiceMock.listProjectTables.mockRejectedValue(new Error("down"));

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    expect(screen.queryByTestId("project-tables")).toBeNull();
    expect(screen.getByTestId("project-briefing")).toBeInTheDocument();
  });

  it("scopes Needs you and Recent activity to the project", async () => {
    expectConsole("warn", "Workspace column feed failed");
    projectServiceMock.getProjectById.mockResolvedValue(buildProject());
    notificationServiceMock.listNeedsYou.mockRejectedValue(new Error("down"));

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    expect(notificationServiceMock.listNeedsYou).toHaveBeenCalledWith(
      5,
      "project-1",
    );
    expect(projectServiceMock.listRecentActivity).toHaveBeenCalledWith(
      5,
      "project-1",
    );
    const props = workspaceColumnMock.mock.calls[0]?.[0];
    expect(props).toMatchObject({
      projectScoped: true,
      projects: { "project-1": { name: "Launch plan", logo: null } },
    });
    // A failed feed reaches its panel as null, not as a page error.
    await expect(props.needsYou).resolves.toBeNull();
    await expect(props.activity).resolves.toEqual([]);
  });

  it("keeps both panels on a Closed project", async () => {
    projectServiceMock.getProjectById.mockResolvedValue({
      ...buildProject(),
      closingAt: new Date("2026-09-14T10:00:00.000Z"),
      closedAt: new Date("2026-09-15T10:00:00.000Z"),
    });
    projectServiceMock.getProjectCloseStatus.mockResolvedValue({
      id: "close-1",
      projectId: "project-1",
      state: "CLOSED",
    });

    const { default: ProjectDetailPage } = await import("./page");
    render(
      await ProjectDetailPage({
        params: Promise.resolve({ projectId: "project-1" }),
      }),
    );

    expect(screen.getByTestId("project-close-status")).toHaveTextContent(
      "CLOSED",
    );
    expect(screen.getByTestId("workspace-column")).toBeInTheDocument();
    expect(projectServiceMock.listRecentActivity).toHaveBeenCalledWith(
      5,
      "project-1",
    );
  });

  it("loads and renders close status only after closing starts", async () => {
    const project = {
      ...buildProject(),
      closingAt: new Date("2026-09-14T10:00:00.000Z"),
    };
    const closeStatus = {
      id: "close-1",
      projectId: "project-1",
      state: "CLOSING",
    };
    projectServiceMock.getProjectById.mockResolvedValue(project);
    projectServiceMock.getProjectCloseStatus.mockResolvedValue(closeStatus);

    const { default: ProjectDetailPage } = await import("./page");
    const html = await ProjectDetailPage({
      params: Promise.resolve({ projectId: "project-1" }),
    });

    expect(projectServiceMock.getProjectCloseStatus).toHaveBeenCalledWith(
      "project-1",
    );
    render(html);
    expect(screen.getByTestId("project-close-status")).toHaveTextContent(
      "CLOSING",
    );
  });

  it("renders Latest update above Briefing when a report exists", async () => {
    const project = {
      ...buildProject(),
      latestUpdate: {
        content:
          "# Weekly Activity Report\n\nDate window: 2026-09-01 to 2026-09-07\n\n## TL;DR\n\nShipped.",
        updatedAt: "2026-09-07T10:00:00.000Z",
      },
    };
    projectServiceMock.getProjectById.mockResolvedValue(project);

    const { default: ProjectDetailPage } = await import("./page");
    const html = await ProjectDetailPage({
      params: Promise.resolve({ projectId: "project-1" }),
    });

    render(html);

    const latestHeading = screen.getByRole("heading", {
      name: "App.Projects.Detail.latestUpdate",
    });
    const briefingHeading = screen.getByRole("heading", {
      name: "App.Projects.Detail.briefing",
    });
    expect(latestHeading.compareDocumentPosition(briefingHeading)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const column = latestHeading.closest(".space-y-8");
    expect(column?.contains(screen.getByTestId("project-latest-update"))).toBe(
      true,
    );
    expect(column?.contains(screen.getByTestId("project-briefing"))).toBe(true);
    expect(screen.getByText(/Shipped/)).toBeInTheDocument();
  });
});

describe("Overview's title", () => {
  // Set on the page, not the project layout: a layout's own title stops
  // the app's "Sokosumi - %s" template from reaching every page below it.
  it("is the project's name", async () => {
    projectServiceMock.getProjectById.mockResolvedValue({
      id: "project-1",
      name: "Spring launch",
    });
    const { generateMetadata } = await import("./page");

    await expect(
      generateMetadata({ params: Promise.resolve({ projectId: "project-1" }) }),
    ).resolves.toEqual({ title: "Spring launch" });
  });
});
