import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectsPageSkeleton } from "@/app/projects/components/projects-loading-view";

const {
  connectionMock,
  notificationServiceMock,
  projectServiceMock,
  projectsViewMock,
} = vi.hoisted(() => ({
  connectionMock: vi.fn(async () => undefined),
  notificationServiceMock: {
    listNeedsYou: vi.fn(),
  },
  projectServiceMock: {
    listProjects: vi.fn(),
    listRecentActivity: vi.fn(),
  },
  projectsViewMock: vi.fn(),
}));

vi.mock("next/server", () => ({
  connection: connectionMock,
}));

vi.mock("next/cache", () => ({ cacheLife: () => undefined }));

vi.mock("next/navigation", async () => ({
  ...(await vi.importActual<typeof import("next/navigation")>(
    "next/navigation",
  )),
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

vi.mock("@/lib/services/project.service", () => ({
  projectService: projectServiceMock,
}));

vi.mock("@/lib/services/notification.service", () => ({
  notificationService: notificationServiceMock,
}));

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
  WorkspaceColumn: () => <aside data-testid="workspace-column" />,
}));

vi.mock("@/app/projects/components/projects-view", () => ({
  ProjectsView: (props: {
    column?: React.ReactNode;
    projects: Array<{ id: string; name: string }>;
    labels: {
      empty: { title: string };
      counts: { tasks: string; jobs: string };
    };
  }) => {
    projectsViewMock(props);

    return (
      <section data-testid="projects-view">
        {props.column}
        <h1>{props.labels.empty.title}</h1>
        {props.projects.map((project) => (
          <article key={project.id}>{project.name}</article>
        ))}
      </section>
    );
  },
}));

function buildProject(overrides?: Partial<{ id: string; name: string }>) {
  return {
    id: "project-1",
    workspaceId: "workspace-1",
    name: "Launch plan",
    briefing: null,
    briefingUrl: null,
    websiteUrl: null,
    logo: null,
    designMd: null,
    memoryEnabled: true,
    memoryModel: {
      id: "mistral/mistral-medium-latest",
      label: "Mistral Medium",
      region: "eu" as const,
    },
    contextMd: null,
    contextMdUpdating: false,
    latestUpdate: null,
    createdAt: "2026-05-27T10:00:00.000Z",
    updatedAt: "2026-05-27T10:00:00.000Z",
    taskCount: 0,
    jobCount: 0,
    ...overrides,
  };
}

describe("ProjectsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    notificationServiceMock.listNeedsYou.mockResolvedValue([]);
    projectServiceMock.listRecentActivity.mockResolvedValue([]);
  });

  it("puts the Workspace column beside the Open view with Recent activity only", async () => {
    projectServiceMock.listProjects.mockResolvedValue({
      projects: [buildProject()],
      pagination: null,
    });

    const { ProjectsPageContent } = await import("./page");

    render(await ProjectsPageContent({ searchParams: Promise.resolve({}) }));

    expect(screen.getByTestId("workspace-column")).toBeInTheDocument();
    // Needs you lives on Home.
    expect(notificationServiceMock.listNeedsYou).not.toHaveBeenCalled();
    expect(projectServiceMock.listRecentActivity).toHaveBeenCalledWith(5);
  });

  it.each(["hidden", "closed"])(
    "leaves the %s view's grid at full width, with no column",
    async (state) => {
      projectServiceMock.listProjects.mockResolvedValue({
        projects: [buildProject()],
        pagination: null,
      });

      const { ProjectsPageContent } = await import("./page");

      render(
        await ProjectsPageContent({
          searchParams: Promise.resolve({ state }),
        }),
      );

      expect(screen.queryByTestId("workspace-column")).not.toBeInTheDocument();
      expect(projectsViewMock).toHaveBeenCalledWith(
        expect.objectContaining({ column: null }),
      );
      expect(notificationServiceMock.listNeedsYou).not.toHaveBeenCalled();
      expect(projectServiceMock.listRecentActivity).not.toHaveBeenCalled();
    },
  );

  it("forwards the q search param to Core and down to the view", async () => {
    projectServiceMock.listProjects.mockResolvedValue({
      projects: [buildProject()],
      pagination: { cursor: null, limit: 20, nextCursor: null, total: 1 },
    });

    const { ProjectsPageContent } = await import("./page");

    render(
      await ProjectsPageContent({
        searchParams: Promise.resolve({ q: "  launch  " }),
      }),
    );

    // Trimmed, so a stray space cannot change which projects Core returns.
    expect(projectServiceMock.listProjects).toHaveBeenCalledWith({
      limit: 20,
      query: "launch",
      state: "open",
      pinnedFirst: true,
    });
    expect(projectsViewMock).toHaveBeenCalledWith(
      expect.objectContaining({ query: "launch" }),
    );
  });

  it("loads projects with embedded counts and passes labels to the view", async () => {
    const projects = [
      buildProject(),
      buildProject({ id: "project-2", name: "Redesign" }),
    ];

    projectServiceMock.listProjects.mockResolvedValue({
      projects,
      pagination: {
        cursor: null,
        limit: 20,
        nextCursor: "project-3",
        total: 3,
      },
    });

    const { ProjectsPageContent } = await import("./page");

    render(
      await ProjectsPageContent({
        searchParams: Promise.resolve({ create: "true" }),
      }),
    );

    expect(screen.getByTestId("projects-view")).toBeInTheDocument();
    expect(screen.getByText("Launch plan")).toBeInTheDocument();
    expect(projectServiceMock.listProjects).toHaveBeenCalledWith({
      limit: 20,
      query: "",
      state: "open",
      pinnedFirst: true,
    });
    expect(projectsViewMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projects,
        initialCreateProjectOpen: true,
        nextCursor: "project-3",
        labels: expect.objectContaining({
          empty: expect.objectContaining({
            title: "App.Projects.empty.title",
          }),
        }),
      }),
    );
  });

  it.each([
    [undefined, "open", true],
    ["hidden", "hidden", false],
    ["closed", "closed", false],
    // An unknown value is the default view, not a Core 422.
    ["archived", "open", true],
  ])(
    "lists the %s state as the %s view",
    async (stateParam, state, pinnedFirst) => {
      projectServiceMock.listProjects.mockResolvedValue({
        projects: [],
        pagination: null,
      });

      const { ProjectsPageContent } = await import("./page");

      render(
        await ProjectsPageContent({
          searchParams: Promise.resolve({ state: stateParam }),
        }),
      );

      // Pins lead only the Open view: a Closed card has no Pin to sort by,
      // and hiding unpins, so the Hidden view has none either.
      expect(projectServiceMock.listProjects).toHaveBeenCalledWith({
        limit: 20,
        query: "",
        state,
        pinnedFirst,
      });
      expect(projectsViewMock).toHaveBeenCalledWith(
        expect.objectContaining({ state }),
      );
    },
  );

  it("asks Core for one Hidden and one Closed project only when the Open view is empty", async () => {
    projectServiceMock.listProjects.mockImplementation(
      async ({ state }: { state?: string }) =>
        state === "closed"
          ? { projects: [buildProject()], pagination: null }
          : { projects: [], pagination: null },
    );

    const { ProjectsPageContent } = await import("./page");

    render(await ProjectsPageContent({ searchParams: Promise.resolve({}) }));

    for (const state of ["hidden", "closed"]) {
      expect(projectServiceMock.listProjects).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 1, state }),
      );
    }
    expect(projectsViewMock).toHaveBeenCalledWith(
      expect.objectContaining({ otherViews: ["closed"] }),
    );
  });

  it("skips the Hidden and Closed probes when the Open view has projects or a filter", async () => {
    projectServiceMock.listProjects.mockResolvedValue({
      projects: [],
      pagination: null,
    });

    const { ProjectsPageContent } = await import("./page");

    render(
      await ProjectsPageContent({ searchParams: Promise.resolve({ q: "x" }) }),
    );

    // Only the filter's own reads: this view, then the other views it may
    // match in. No unfiltered Hidden or Closed probe.
    for (const [input] of projectServiceMock.listProjects.mock.calls) {
      expect(input).toEqual(expect.objectContaining({ query: "x" }));
    }
    expect(projectsViewMock).toHaveBeenCalledWith(
      expect.objectContaining({ otherViews: [], otherMatches: [] }),
    );
  });

  it("shows the bones while the page's data is on its way", async () => {
    const { default: ProjectsPage } = await import("./page");

    const html = renderToString(
      <ProjectsPage searchParams={new Promise(() => {})} />,
    );

    expect(html).toContain("projects-loading");
  });

  it("gives the page the same shell as its bones", async () => {
    projectServiceMock.listProjects.mockResolvedValue({
      projects: [],
      pagination: null,
    });
    const { ProjectsPageContent } = await import("./page");
    const { container } = render(
      await ProjectsPageContent({ searchParams: Promise.resolve({}) }),
    );
    const bones = render(<ProjectsPageSkeleton />).container;

    const shell = container.firstElementChild?.className ?? "";
    expect(shell).not.toBe("");
    expect(bones.firstElementChild).toHaveClass(shell);
  });

  // The project lists are cached, so a link prefetch carries the page.
  // Recent activity waits for the request: an uncached Core read started
  // while a prefetch renders would cut that prefetch short.
  it("renders the page while the request has not come, and reads activity only after it", async () => {
    connectionMock.mockReturnValueOnce(new Promise(() => {}));
    projectServiceMock.listProjects.mockResolvedValue({
      projects: [buildProject()],
      pagination: null,
    });

    const { ProjectsPageContent } = await import("./page");

    render(await ProjectsPageContent({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText("Launch plan")).toBeInTheDocument();
    expect(projectServiceMock.listRecentActivity).not.toHaveBeenCalled();
  });
});
