import type { ProjectListItem as ProjectListItemType } from "@sokosumi/core-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { loadMoreProjects } from "@/app/projects/actions";
import { ProjectsView } from "@/app/projects/components/projects-view";
import {
  PROJECTS_BROWSE_HEADER_ROW_CLASS,
  PROJECTS_LIST_CARD_MIN_H_CLASS,
} from "@/app/projects/constants";

const { queryStateOptions } = vi.hoisted(() => ({
  queryStateOptions: {} as Record<
    string,
    { startTransition?: (callback: () => Promise<void>) => void }
  >,
}));

// The field's text: the URL query the server list was built for, unless a test types ahead of it.
const typedQuery = vi.hoisted(() => ({ value: "" }));

vi.mock("nuqs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("nuqs")>()),
  useQueryState: (
    key: string,
    options: { startTransition?: (callback: () => Promise<void>) => void },
  ) => {
    queryStateOptions[key] = options;
    return [key === "q" ? typedQuery.value : "", vi.fn()];
  },
}));

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

vi.mock("use-debounce", () => ({
  useDebouncedCallback: (fn: (value: string) => void) =>
    Object.assign(fn, { cancel: vi.fn() }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));

vi.mock("@/app/projects/actions", () => ({
  loadMoreProjects: vi.fn(),
  pinProjectAction: vi.fn(),
  unpinProjectAction: vi.fn(),
  hideProjectAction: vi.fn(),
  showProjectAction: vi.fn(),
}));

vi.mock("@/app/projects/components/create-project-modal", () => ({
  CreateProjectModalProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  CreateProjectModal: () => null,
  useCreateProjectModal: () => ({ handleOpen: vi.fn() }),
}));

vi.mock("@/components/time-ago", () => ({
  TimeAgo: () => <span data-testid="time-ago" />,
}));

const labels = {
  newProject: "New project",
  empty: {
    title: "No projects yet",
    description: "Create one to get started",
    action: "New project",
  },
  emptyClosed: {
    title: "No closed projects",
    description: "A project you close moves here",
  },
  noOpen: {
    title: "No open projects",
    description: "Your other projects are in another view.",
  },
  onlyClosed: {
    title: "All projects are closed",
    description: "Closed projects keep their history in the Closed view.",
    action: "Show closed projects",
  },
  loadMore: "Load more",
  loadMoreError: "Could not load more",
  counts: { tasks: "Tasks", jobs: "Jobs" },
  lastActivity: "Last activity",
  created: "Created",
  pinned: "Pinned",
  closed: "Closed",
  cmo: "CMO",
  actions: {
    moreActions: "More actions",
    close: "Close",
    pin: { pin: "Pin", unpin: "Unpin", error: "Could not change the Pin." },
    hide: {
      hide: "Hide",
      show: "Show",
      hidden: "Project hidden",
      undo: "Undo",
      hideError: "Could not hide",
      showError: "Could not show",
    },
    closeDialog: {
      title: "Close project?",
      description: "Scheduled work will be resolved before closing.",
      reasonLabel: "Reason (optional)",
      reasonPlaceholder: "Why is this project closing?",
      confirm: "Close project",
      cancel: "Keep project open",
      success: "Project close started",
      error: "Unable to close project",
    },
  },
  emptyHidden: {
    title: "No hidden projects",
    description: "Hide a project that isn't yours from its menu.",
  },
  state: {
    label: "Show projects",
    open: "Open",
    hidden: "Hidden",
    closed: "Closed",
  },
  filter: { placeholder: "Filter projects", clear: "Clear filter" },
  noMatches: "No projects match",
  noMatchesIn: {
    open: "No open projects match",
    hidden: "No hidden projects match",
    closed: "No closed projects match",
  },
  elsewhere: "Matching projects are in another view.",
  showIn: {
    open: "Show open projects",
    hidden: "Show hidden projects",
    closed: "Show closed projects",
  },
};

const project = {
  id: "project-1",
  workspaceId: "workspace-1",
  name: "Autumn Launch",
  briefing: "Goals",
  briefingUrl: null,
  websiteUrl: null,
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
  createdAt: new Date("2026-09-01T10:00:00.000Z"),
  updatedAt: new Date("2026-09-18T10:00:00.000Z"),
  lastActivityAt: new Date("2026-09-18T10:00:00.000Z"),
  taskCount: 3,
  jobCount: 0,
} as ProjectListItemType;

function renderView(
  overrides: Partial<React.ComponentProps<typeof ProjectsView>> = {},
  typed = overrides.query ?? "",
) {
  typedQuery.value = typed;
  return render(
    <ProjectsView
      projects={[project]}
      nextCursor={null}
      query=""
      state="open"
      initialCreateProjectOpen={false}
      createProjectModalResetKey="false"
      labels={labels}
      {...overrides}
    />,
  );
}

describe("ProjectsView create control", () => {
  it("sits above the content group beside search", () => {
    renderView();

    const header = screen.getByTestId("projects-toolbar");

    expect(header).toContainElement(
      screen.getByRole("button", { name: "New project" }),
    );
    expect(header).toContainElement(screen.getByLabelText("Filter projects"));
  });

  it("renders the shared header geometry, not just an import of it", () => {
    renderView();

    // The Instant contract test can only grep for the constant's name, which
    // an unused import would satisfy. Assert the tokens reach the DOM, as the
    // skeleton's own test does for its side of the pair.
    const header = screen.getByTestId("projects-toolbar");

    for (const token of PROJECTS_BROWSE_HEADER_ROW_CLASS.split(/\s+/)) {
      expect(header.className).toContain(token);
    }
  });

  it("is the only create button on the browse screen", () => {
    renderView();

    expect(screen.getAllByRole("button", { name: "New project" })).toHaveLength(
      1,
    );
  });

  it("keeps the toolbar outside the grey content group", () => {
    const { container } = renderView();

    const shell = container.firstElementChild as HTMLElement;
    expect(shell.firstElementChild).toBe(
      screen.getByTestId("projects-toolbar"),
    );
    expect(screen.getByTestId("projects-browse")).not.toContainElement(
      screen.getByLabelText("Filter projects"),
    );
  });

  it("stays desktop-only, since below md the mobile FAB creates", () => {
    renderView();

    const button = screen.getByRole("button", { name: "New project" });
    expect(button.className).toContain("hidden");
    expect(button.className).toContain("md:inline-flex");
  });

  it("still offers create from the empty state when there is nothing to filter", () => {
    renderView({ projects: [], nextCursor: null, query: "" });

    expect(screen.getByTestId("projects-browse")).toContainElement(
      screen.getByTestId("projects-empty"),
    );
    expect(screen.getAllByRole("button", { name: "New project" })).toHaveLength(
      1,
    );
  });

  it("keeps the header create reachable when a filter matches nothing", () => {
    renderView({ projects: [], nextCursor: null, query: "zzz" });

    expect(screen.getByTestId("projects-no-matches")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "New project" }),
    ).toBeInTheDocument();
  });
});

describe("ProjectsView browse card height", () => {
  it("ends with its rows instead of holding the empty-state height", () => {
    renderView();

    expect(
      screen.getByTestId("projects-browse").className.split(/\s+/),
    ).not.toContain(PROJECTS_LIST_CARD_MIN_H_CLASS);
  });

  it("keeps the empty-state height when a filter matches nothing", () => {
    renderView({ projects: [], nextCursor: null, query: "zzz" });

    expect(
      screen.getByTestId("projects-browse").className.split(/\s+/),
    ).toContain(PROJECTS_LIST_CARD_MIN_H_CLASS);
  });
});

describe("ProjectsView toolbar", () => {
  it("holds search, the Open / Closed control and create in one row", () => {
    renderView();

    const header = screen.getByTestId("projects-toolbar");
    const toggle = screen.getByRole("radiogroup", { name: "Show projects" });

    expect(header).toContainElement(toggle);
    expect(screen.getByRole("radio", { name: "Open" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Closed" })).toBeInTheDocument();
    // Search and create share the trailing group in reading and keyboard order.
    const field = screen.getByLabelText("Filter projects").parentElement;
    expect(field?.nextElementSibling).toBe(
      screen.getByRole("button", { name: "New project" }),
    );
  });

  it("has no page title", () => {
    renderView();

    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });
});

describe("ProjectsView grid", () => {
  it("lays the cards out in the shared responsive grid", () => {
    renderView({
      projects: [project, { ...project, id: "project-2", name: "Redesign" }],
    });

    const grid = screen.getByTestId("projects-browse").firstElementChild;
    expect(grid).toHaveClass("grid", "grid-cols-1", "@xl:grid-cols-2");
    expect(grid?.querySelectorAll("article")).toHaveLength(2);
  });

  it("keeps the order Core returns, so Pins stay first", () => {
    renderView({
      projects: [
        { ...project, id: "pinned", name: "Pinned", starredAt: new Date() },
        { ...project, id: "recent", name: "Recent", starredAt: null },
      ],
    });

    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
      [expect.stringContaining("Pinned"), expect.stringContaining("Recent")],
    );
  });

  it("loads later pages inside the current view", async () => {
    vi.mocked(loadMoreProjects).mockResolvedValue({
      projects: [],
      nextCursor: null,
    });
    renderView({ nextCursor: "cursor-1", state: "closed" });

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() =>
      expect(loadMoreProjects).toHaveBeenCalledWith({
        cursor: "cursor-1",
        query: "",
        state: "closed",
      }),
    );
  });
});

describe("ProjectsView empty states", () => {
  it("says there are no closed projects in an empty Closed view", () => {
    renderView({ projects: [], state: "closed" });

    expect(screen.getByText("No closed projects")).toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
  });

  it("says there are no hidden projects in an empty Hidden view", () => {
    renderView({ projects: [], state: "hidden" });

    expect(screen.getByText("No hidden projects")).toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
  });

  it("keeps the first-project empty state for the Open view", () => {
    renderView({ projects: [] });

    expect(screen.getByText("No projects yet")).toBeInTheDocument();
  });

  it("says every project is closed, and links there, when only Closed has any", () => {
    renderView({ projects: [], otherViews: ["closed"] });

    expect(screen.getByText("All projects are closed")).toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Show closed projects" }),
    ).toHaveAttribute("href", "/projects?state=closed");
  });

  it("says Open is empty, not that there are none, when a project is hidden", () => {
    renderView({ projects: [], otherViews: ["hidden", "closed"] });

    expect(screen.getByText("No open projects")).toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Show hidden projects" }),
    ).toHaveAttribute("href", "/projects?state=hidden");
    expect(
      screen.getByRole("link", { name: "Show closed projects" }),
    ).toHaveAttribute("href", "/projects?state=closed");
  });

  it("draws empty, closed-empty and no-match states in the grid's own panel", () => {
    for (const props of [
      { projects: [] },
      { projects: [], state: "closed" as const },
      { projects: [], query: "zzz" },
    ]) {
      const { unmount } = renderView(props);
      const panel = screen.getByTestId("projects-browse");
      expect(panel).toHaveClass(
        "bg-card-background",
        "rounded-xl",
        PROJECTS_LIST_CARD_MIN_H_CLASS,
      );
      expect(panel.firstElementChild).toHaveClass("flex-1");
      unmount();
    }
  });
});

describe("ProjectsView closing cards", () => {
  const closing = {
    ...project,
    closingAt: new Date("2026-09-18T10:00:00.000Z"),
    closedAt: null,
  };

  // A refresh can change only what the close still owes, or fail it, while
  // the project itself (id, updatedAt, Pin) stays the same.
  it("follows a refreshed close status when nothing else changed", () => {
    const { rerender } = renderView({
      projects: [
        {
          ...closing,
          closeStatus: { state: "CLOSING", owedOccurrenceCount: 2 },
        },
      ],
    });
    expect(screen.getByText('remaining {"count":2}')).toBeInTheDocument();

    const props = {
      nextCursor: null,
      query: "",
      state: "open" as const,
      initialCreateProjectOpen: false,
      createProjectModalResetKey: "false",
      labels,
    };
    rerender(
      <ProjectsView
        {...props}
        projects={[
          {
            ...closing,
            closeStatus: { state: "CLOSING", owedOccurrenceCount: 1 },
          },
        ]}
      />,
    );
    expect(screen.getByText('remaining {"count":1}')).toBeInTheDocument();

    rerender(
      <ProjectsView
        {...props}
        projects={[
          {
            ...closing,
            closeStatus: { state: "CLOSE_FAILED", owedOccurrenceCount: 1 },
          },
        ]}
      />,
    );
    expect(screen.getByText("failedBadge")).toBeInTheDocument();
    expect(screen.queryByText("badge")).not.toBeInTheDocument();

    // A failed read shows the badge alone; the next good read brings the
    // line back.
    rerender(
      <ProjectsView
        {...props}
        projects={[{ ...closing, closeStatus: null }]}
      />,
    );
    expect(screen.getByText("badge")).toBeInTheDocument();
    expect(screen.queryByText("failed")).not.toBeInTheDocument();
    rerender(
      <ProjectsView
        {...props}
        projects={[
          {
            ...closing,
            closeStatus: { state: "CLOSING", owedOccurrenceCount: 0 },
          },
        ]}
      />,
    );
    expect(screen.getByText('remaining {"count":0}')).toBeInTheDocument();
  });
});

describe("ProjectsView filter with no matches", () => {
  it("says which view holds the matches and links there with the filter kept", () => {
    renderView({ projects: [], query: "SPR", otherMatches: ["hidden"] });

    expect(screen.getByText("No open projects match")).toBeInTheDocument();
    expect(screen.queryByText("No projects match")).not.toBeInTheDocument();
    expect(
      screen.getByText("Matching projects are in another view."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Show hidden projects" }),
    ).toHaveAttribute("href", "/projects?state=hidden&q=SPR");
    expect(
      screen.queryByRole("link", { name: "Show closed projects" }),
    ).not.toBeInTheDocument();
  });

  it("links to Open without a state, its default view", () => {
    renderView({
      projects: [],
      query: "a b",
      state: "closed",
      otherMatches: ["open", "hidden"],
    });

    expect(screen.getByText("No closed projects match")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Show open projects" }),
    ).toHaveAttribute("href", "/projects?q=a+b");
    expect(
      screen.getByRole("link", { name: "Show hidden projects" }),
    ).toHaveAttribute("href", "/projects?state=hidden&q=a+b");
  });

  it("drops the other-view links while the typed text leads the server list", () => {
    renderView(
      { projects: [], query: "SPR", otherMatches: ["hidden"] },
      "SPRX",
    );

    expect(screen.getByText("No projects match")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("keeps the plain no-match message when nothing matches anywhere", () => {
    renderView({ projects: [], query: "zzz", otherMatches: [] });

    expect(screen.getByText("No projects match")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("ProjectsView Hidden view", () => {
  it("draws its cards without a Pin item, each offering Show", async () => {
    const user = userEvent.setup();
    renderView({ state: "hidden" });

    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(
      screen.queryByRole("menuitem", { name: "Pin" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Show" })).toBeInTheDocument();
  });
});

describe("ProjectsView switching views", () => {
  it("marks the old cards stale until the new list arrives", async () => {
    const refetch = Promise.withResolvers<void>();
    renderView();
    const panel = screen.getByTestId("projects-browse");
    expect(panel).not.toHaveAttribute("aria-busy");

    // A server refetch that has not answered yet.
    act(() => {
      queryStateOptions.state?.startTransition?.(() => refetch.promise);
    });

    expect(panel).toHaveAttribute("aria-busy", "true");
    expect(
      panel.querySelector('[data-slot="button-loading-bar"]'),
    ).toBeInTheDocument();
    expect(screen.getByText("Autumn Launch").closest(".grid")).toHaveClass(
      "opacity-50",
    ); // A refetch left pending holds every later transition in this worker.
    await act(async () => refetch.resolve());
  });

  it("shares the pending state with the filter", async () => {
    const refetch = Promise.withResolvers<void>();
    renderView();

    act(() => {
      queryStateOptions.q?.startTransition?.(() => refetch.promise);
    });

    expect(screen.getByTestId("projects-browse")).toHaveAttribute(
      "aria-busy",
      "true",
    ); // A refetch left pending holds every later transition in this worker.
    await act(async () => refetch.resolve());
  });
});
