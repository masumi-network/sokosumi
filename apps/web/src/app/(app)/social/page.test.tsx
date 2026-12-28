import { act, render as renderTree, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { type ReactNode, Suspense, use } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import messages from "@/../messages/en.json";

// Imported here, not inside a test: the page's module graph is slow to load
// cold, and inside a test that load counts against its timeout.
import SocialLoading from "./loading";
import SocialPage, { generateMetadata } from "./page";

const {
  connectionMock,
  readWorkspaceCalendarPageMock,
  notFoundMock,
  projectServiceMock,
  sokoBotGetMineMock,
} = vi.hoisted(() => ({
  connectionMock: vi.fn(async () => undefined),
  sokoBotGetMineMock: vi.fn(),
  readWorkspaceCalendarPageMock: vi.fn(),
  notFoundMock: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  projectServiceMock: {
    getProjectById: vi.fn(),
    getSocialPost: vi.fn(),
    listSocialConnections: vi.fn(),
    listSocialPosts: vi.fn(),
    listSocialQueueSlots: vi.fn(),
    listWorkspaceSocialPosts: vi.fn(),
  },
}));

vi.mock("./components/social-all-projects-attention", () => ({
  SocialAllProjectsAttention: (props: {
    items: { post: { id: string } }[];
    hasMore: boolean;
  }) => (
    <div
      data-testid="social-all-attention"
      data-has-more={String(props.hasMore)}
      data-posts={props.items.map(({ post }) => post.id).join(",")}
    />
  ),
}));

vi.mock("@/app/projects/components/social-posts/social-load-error", () => ({
  SocialLoadError: ({ kind }: { kind: string }) => (
    <div data-testid={`social-load-error-${kind}`} />
  ),
}));

vi.mock("./components/social-calendar-preview", () => ({
  SocialCalendarPreviewProvider: ({
    children,
  }: {
    children: React.ReactNode;
  }) => <>{children}</>,
}));

vi.mock("next/server", () => ({ connection: connectionMock }));
vi.mock("next/cache", () => ({ cacheLife: () => undefined }));
vi.mock("@/lib/auth/auth.server", async () => {
  const { ok } = await import("neverthrow");
  return {
    getSessionResult: async () => ok(SESSION),
    getSession: async () => SESSION,
  };
});

vi.mock("next/navigation", () => ({
  notFound: notFoundMock,
  useSearchParams: () => new URLSearchParams("tab=accounts"),
  useRouter: () => ({ refresh: vi.fn() }),
  unstable_rethrow: (error: unknown) => {
    if (
      error instanceof Error &&
      (error.message === "NEXT_NOT_FOUND" ||
        ("digest" in error && error.digest === "NEXT_NOT_FOUND"))
    ) {
      throw error;
    }
  },
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

vi.mock("@/lib/services/project.service", () => ({
  projectService: projectServiceMock,
}));

vi.mock("@/app/calendar/load-calendar-page", () => ({
  readWorkspaceCalendarPage: readWorkspaceCalendarPageMock,
  requestCalendarTimezone: async () => "UTC",
}));

vi.mock("@/app/calendar/components/workspace-calendar", () => ({
  WorkspaceCalendar: (props: {
    lockedProjectId?: string;
    pageQuery?: string;
    preset?: string;
  }) => (
    <div
      data-page-query={props.pageQuery}
      data-testid="social-calendar"
      data-locked-project={props.lockedProjectId ?? ""}
      data-preset={props.preset}
    />
  ),
}));

vi.mock("@/app/projects/components/social-posts/project-social-posts", () => ({
  ProjectSocialPosts: (props: {
    accounts?: React.ReactNode;
    accountCount?: number;
    actions?: React.ReactNode;
    calendar?: React.ReactNode;
    calendarFailed?: boolean;
    posts: { id: string }[];
    connections: { id: string }[];
    failedSections?: string[];
    accountsFailed?: boolean;
    projectId: string;
    selectedPostFailed?: boolean;
    selectedPostId?: string;
    requestedPostId?: string;
    affectedPosts?: { id: string }[];
    title?: string;
    managedConnections?: { id: string }[];
  }) => (
    <div
      data-testid="social-posts"
      data-account-count={String(props.accountCount ?? "")}
      data-calendar-failed={props.calendarFailed ? "true" : "false"}
      data-accounts-failed={props.accountsFailed ? "true" : "false"}
      data-connections={props.connections.map((c) => c.id).join(",")}
      data-failed-sections={(props.failedSections ?? []).join(",")}
      data-order={props.posts.map((post) => post.id).join(",")}
      data-project={props.projectId}
      data-requested={props.requestedPostId ?? ""}
      data-affected={props.affectedPosts?.map((post) => post.id).join(",")}
      data-managed={props.managedConnections
        ?.map((connection) => connection.id)
        .join(",")}
      data-selected={props.selectedPostId}
      data-selected-failed={props.selectedPostFailed ? "true" : "false"}
    >
      {props.title ? <h1>{props.title}</h1> : null}
      {props.actions}
      {props.calendar}
      {props.accounts}
    </div>
  ),
}));

vi.mock("@/app/projects/components/project-social-accounts", () => ({
  ProjectSocialAccounts: (props: {
    connections: { id: string }[];
    projectId: string;
    connectDisabled?: boolean;
  }) => (
    <div
      data-testid="social-accounts"
      data-connections={props.connections.length}
      data-project={props.projectId}
      data-connect-disabled={String(Boolean(props.connectDisabled))}
    />
  ),
}));

vi.mock("@/app/projects/components/project-posting-instructions", () => ({
  ProjectPostingInstructions: (props: {
    projectId: string;
    postingInstructionsMd: string | null;
    disabled?: boolean;
  }) => (
    <div
      data-testid="posting-instructions"
      data-project={props.projectId}
      data-value={props.postingInstructionsMd ?? ""}
      data-disabled={String(Boolean(props.disabled))}
    />
  ),
}));

// The all-projects tab row reads the URL; it is tested on its own. Here it
// only has to show what the page hands it.
vi.mock("./components/social-all-projects-tabs", () => ({
  SocialAllProjectsTabs: (props: {
    actions: React.ReactNode;
    attention: React.ReactNode;
    attentionCount?: number | string;
    calendar: React.ReactNode;
    notice?: string;
    projectFailed?: boolean;
    title: string;
    workspaceId: string;
  }) => (
    <div
      data-testid="social-all-projects-tabs"
      data-attention-count={String(props.attentionCount ?? "")}
      data-workspace={props.workspaceId}
    >
      <h1>{props.title}</h1>
      {props.actions}
      {props.attention}
      {props.calendar}
      {props.projectFailed ? (
        <div data-testid="social-project-load-error">project failed</div>
      ) : null}
      <div data-testid="social-no-project">
        {props.notice ?? "pick a project"}
      </div>
    </div>
  ),
}));

// The prompt and the menu reach for the sidebar switcher's list and chat
// actions. This file is about which state the page chooses.
vi.mock("./components/social-accounts-project-prompt", () => ({
  SocialAccountsProjectPrompt: ({ notice }: { notice?: string }) => (
    <div data-testid="social-no-project">{notice ?? "pick a project"}</div>
  ),
}));

// The provider keeps `?compose` in the URL through nuqs; this file is about
// which state the page chooses, not about the URL adapter.
vi.mock("./components/social-compose-context", () => ({
  SocialComposeProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));

vi.mock("./components/social-new-post-menu", () => ({
  SocialNewPostMenu: (props: {
    project: { id: string } | null;
    sokoBotId: string | null;
  }) => (
    <div
      data-testid="social-new-post"
      data-project={props.project?.id ?? ""}
      data-soko-bot={props.sokoBotId ?? ""}
    />
  ),
}));

vi.mock("@/lib/services/soko-bot.service", () => ({
  sokoBotService: { getMine: sokoBotGetMineMock },
}));

const SESSION = {
  user: { id: "user-1" },
  session: { activeOrganizationId: "org-1" },
};

const PROJECT = {
  id: "project-1",
  name: "Launch plan",
  logo: null,
  workspaceId: "workspace-1",
  updatedAt: new Date("2026-05-27T10:00:00.000Z"),
  createdAt: new Date("2026-05-01T10:00:00.000Z"),
};

const CALENDAR = {
  activeOrganizationId: "org-1",
  calendarKey: "key-1",
  coworkerOptions: [],
  currentUserId: "user-1",
  initialDate: "2026-06-01",
  items: [],
  latestDate: "2026-08-30",
  pagination: null,
  project: PROJECT,
  projectOptions: [],
  range: { from: new Date("2026-06-01"), to: new Date("2026-06-08") },
  sources: [],
  workspaceId: "workspace-1",
};

function page(cursor: string | null = null) {
  return { posts: [], nextCursor: cursor };
}

function render(node: ReactNode) {
  return renderTree(
    <NuqsTestingAdapter>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        {node}
      </NextIntlClientProvider>
    </NuqsTestingAdapter>,
  );
}

async function visit(
  searchParams: Record<string, string | undefined> = {},
): Promise<void> {
  render(await SocialPage({ searchParams: Promise.resolve(searchParams) }));
}

function StreamedPage({ page }: { page: Promise<ReactNode> }) {
  return use(page);
}

describe("SocialPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    projectServiceMock.listSocialPosts.mockResolvedValue(page());
    projectServiceMock.listSocialConnections.mockResolvedValue([]);
    projectServiceMock.listSocialQueueSlots.mockResolvedValue({
      timezone: null,
      slots: [],
    });
    readWorkspaceCalendarPageMock.mockResolvedValue(CALENDAR);
    sokoBotGetMineMock.mockResolvedValue({ id: "bot-1" });
    projectServiceMock.listWorkspaceSocialPosts.mockResolvedValue({
      items: [],
      hasMore: false,
    });
  });

  it.each([
    { connections: [] },
    { connections: [{ id: "conn-x", status: "active", provider: "x" }] },
  ])(
    "keeps the accounts skeleton until the accounts request resolves ($connections)",
    async ({ connections }) => {
      projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
      const request = Promise.withResolvers<typeof connections>();
      projectServiceMock.listSocialConnections.mockReturnValue(request.promise);
      const page = SocialPage({
        searchParams: Promise.resolve({
          projectId: PROJECT.id,
          tab: "accounts",
        }),
      });
      const fallback = await SocialLoading();
      await act(async () => {
        render(
          <Suspense fallback={fallback}>
            <StreamedPage page={page} />
          </Suspense>,
        );
      });

      expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
      expect(screen.queryByTestId("social-accounts")).not.toBeInTheDocument();
      await act(async () => {
        request.resolve(connections);
        await page;
      });
      expect(await screen.findByTestId("social-accounts")).toHaveAttribute(
        "data-connections",
        String(connections.length),
      );
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    },
  );

  it("offers every active connection to the post composer", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialConnections.mockResolvedValue([
      { id: "conn-x", status: "active", provider: "x" },
      { id: "conn-ig", status: "active", provider: "instagram" },
      { id: "conn-off", status: "disconnected", provider: "linkedin" },
    ]);

    await visit({ projectId: "project-1" });

    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-connections",
      "conn-x,conn-ig",
    );
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-account-count",
      "2",
    );
  });

  it("counts expired accounts for the Accounts tab even with no actives", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialConnections.mockResolvedValue([
      { id: "conn-x", status: "reauthorization_required", provider: "x" },
      { id: "conn-pending", status: "pending", provider: "youtube" },
    ]);

    await visit({ projectId: "project-1" });

    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-connections",
      "",
    );
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-account-count",
      "2",
    );
  });

  it.each([undefined, PROJECT.id])(
    "shows Social for project %s",
    async (projectId) => {
      projectServiceMock.getProjectById.mockResolvedValue(PROJECT);

      await visit({ projectId });

      expect(screen.getByTestId("social-calendar")).toHaveAttribute(
        "data-preset",
        "social",
      );
      expect(
        screen.getByTestId(
          projectId ? "social-posts" : "social-all-projects-tabs",
        ),
      ).toBeInTheDocument();
      expect(notFoundMock).not.toHaveBeenCalled();
      // The tabs draw the page header; the page adds no title of its own.
      expect(
        screen
          .getAllByRole("heading", { level: 1 })
          .map((heading) => heading.textContent),
      ).toEqual(["App.Social.title"]);
      if (projectId) {
        expect(projectServiceMock.getProjectById).toHaveBeenCalledWith(
          projectId,
        );
        expect(projectServiceMock.listSocialPosts).toHaveBeenCalled();
      } else {
        expect(projectServiceMock.getProjectById).not.toHaveBeenCalled();
      }
    },
  );

  it("shows every project's posting schedule when no scope is set", async () => {
    await visit({ view: "week" });

    const calendar = screen.getByTestId("social-calendar");
    expect(calendar).toHaveAttribute("data-preset", "social");
    expect(calendar).toHaveAttribute("data-locked-project", "");
    // Starting a post still works: the menu asks for a project itself.
    expect(screen.getByTestId("social-new-post")).toHaveAttribute(
      "data-project",
      "",
    );
    expect(screen.getByTestId("social-new-post")).toHaveAttribute(
      "data-soko-bot",
      "bot-1",
    );
    // The same tab row a project gets; accounts belong to a project, so
    // their tab says so instead.
    expect(screen.getByTestId("social-all-projects-tabs")).toHaveAttribute(
      "data-workspace",
      "workspace-1",
    );
    expect(screen.getByTestId("social-no-project")).toBeInTheDocument();
    expect(screen.queryByTestId("social-posts")).not.toBeInTheDocument();
    expect(projectServiceMock.getProjectById).not.toHaveBeenCalled();
    expect(projectServiceMock.listSocialPosts).not.toHaveBeenCalled();
    const [{ requested }] = readWorkspaceCalendarPageMock.mock.lastCall!;
    expect(requested).toMatchObject({ view: "week" });
  });

  it("lists every project's failed, missed and approval posts under Needs attention", async () => {
    projectServiceMock.listWorkspaceSocialPosts.mockResolvedValue({
      items: [
        { post: { id: "failed" }, projectName: "Launch plan" },
        { post: { id: "approval" }, projectName: "Autumn menu" },
      ],
      hasMore: true,
    });
    await visit();

    expect(projectServiceMock.listWorkspaceSocialPosts).toHaveBeenCalledWith(
      ["FAILED", "MISSED", "NEEDS_APPROVAL"],
      false,
    );
    const list = screen.getByTestId("social-all-attention");
    expect(list).toHaveAttribute("data-posts", "failed,approval");
    expect(list).toHaveAttribute("data-has-more", "true");
    expect(screen.getByTestId("social-all-projects-tabs")).toHaveAttribute(
      "data-attention-count",
      "2+",
    );
  });

  it("keeps Social up when every project's Needs attention fails to load", async () => {
    projectServiceMock.listWorkspaceSocialPosts.mockRejectedValue(
      new Error("Core down"),
    );
    await visit();

    expect(
      screen.getByTestId("social-load-error-attention"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("social-calendar")).toBeInTheDocument();
    expect(screen.getByTestId("social-all-projects-tabs")).toHaveAttribute(
      "data-attention-count",
      "",
    );
  });

  it("offers Soko Bot as not set up when the reader has none", async () => {
    sokoBotGetMineMock.mockResolvedValue(null);

    await visit();

    expect(screen.getByTestId("social-new-post")).toHaveAttribute(
      "data-soko-bot",
      "",
    );
  });

  it.each([undefined, PROJECT.id])(
    "hands the Calendar its URL and keeps the Team view off Social, for project %s",
    async (projectId) => {
      projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
      projectServiceMock.getSocialPost.mockResolvedValue(null);

      await visit({
        projectId,
        assigneeId: "coworker-1",
        assigneeUserId: "user-1",
        status: "READY",
        sourceId: "workspace:workspace-1",
        date: "2026-11-03",
        view: "team",
        timezone: "Europe/Prague",
        scope: "owned",
        postStatus: "SCHEDULED",
        provider: "linkedin",
        postId: "post-deep",
        tab: "calendar",
      });

      const [{ requested, types, defaultView }] =
        readWorkspaceCalendarPageMock.mock.lastCall!;
      expect(types).toEqual(["social"]);
      expect(defaultView).toBe("month");
      expect(requested).toEqual({
        projectId,
        assigneeId: "coworker-1",
        assigneeUserId: "user-1",
        status: "READY",
        sourceId: "workspace:workspace-1",
        date: "2026-11-03",
        view: undefined,
        timezone: "Europe/Prague",
        scope: "owned",
        postStatus: "SCHEDULED",
        provider: "linkedin",
        postId: "post-deep",
        tab: "calendar",
      });
    },
  );

  it("treats a blank projectId as no scope rather than as a project", async () => {
    await visit({ projectId: " " });

    expect(screen.getByTestId("social-no-project")).toBeInTheDocument();
    expect(projectServiceMock.getProjectById).not.toHaveBeenCalled();
  });

  it("offers another project instead of 404ing on a scope this workspace lost", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(null);

    await visit({ projectId: "project-gone" });

    // The id came from a switchable scope, not from the path: the repair is to
    // pick another project, not to leave the page.
    expect(screen.getByTestId("social-no-project")).toHaveTextContent(
      "App.Social.pickUnavailable",
    );
    expect(
      screen.queryByTestId("social-project-load-error"),
    ).not.toBeInTheDocument();
    expect(notFoundMock).not.toHaveBeenCalled();
    expect(projectServiceMock.listSocialPosts).not.toHaveBeenCalled();
    // The lost id must not narrow the all-projects calendar to nothing.
    const [{ requested }] = readWorkspaceCalendarPageMock.mock.lastCall!;
    expect(requested).toMatchObject({ projectId: undefined });
  });

  it("stays on all-projects when that project fails to load", async () => {
    projectServiceMock.getProjectById.mockRejectedValue(new Error("core down"));

    await visit({ projectId: "project-1" });

    // A failed load is not "that project is gone": the tabs get a flag for
    // the inline retry banner, and no "not in this workspace" notice.
    expect(screen.getByTestId("social-project-load-error")).toBeInTheDocument();
    expect(screen.getByTestId("social-no-project")).toHaveTextContent(
      "pick a project",
    );
    expect(screen.getByTestId("social-all-projects-tabs")).toBeInTheDocument();
    expect(screen.getByTestId("social-calendar")).toBeInTheDocument();
    expect(screen.queryByTestId("social-posts")).not.toBeInTheDocument();
    expect(projectServiceMock.listSocialPosts).not.toHaveBeenCalled();
    const [{ requested }] = readWorkspaceCalendarPageMock.mock.lastCall!;
    expect(requested).toMatchObject({ projectId: undefined });
  });

  // The loader drops a stale view=agenda for Social posts alone.
  it.each([
    ["the scoped project", { projectId: "project-1" }],
    ["every project", {}],
  ])("loads only Social posts for %s", async (_label, query) => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);

    await visit({ ...query, view: "agenda" });

    const [{ types }] = readWorkspaceCalendarPageMock.mock.lastCall!;
    expect(types).toEqual(["social"]);
  });

  it("opens the scoped project's posts, calendar and accounts", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);

    await visit({ projectId: "project-1" });

    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-project",
      "project-1",
    );
    expect(screen.getByTestId("social-accounts")).toHaveAttribute(
      "data-project",
      "project-1",
    );
    expect(screen.getByTestId("social-accounts")).toHaveAttribute(
      "data-connect-disabled",
      "false",
    );
    // Posting instructions sit beside the accounts on the Accounts tab.
    expect(screen.getByTestId("posting-instructions")).toHaveAttribute(
      "data-project",
      "project-1",
    );
    expect(screen.getByTestId("posting-instructions")).toHaveAttribute(
      "data-disabled",
      "false",
    );
    // Scheduled posts also supply the affected-post count for reconnection.
    expect(projectServiceMock.listSocialPosts).toHaveBeenCalledTimes(3);
    expect(projectServiceMock.listSocialPosts).toHaveBeenCalledWith(
      "project-1",
      { statuses: ["SCHEDULED"] },
    );
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-failed-sections",
      "",
    );
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-calendar-failed",
      "false",
    );
  });

  it("keeps Social up when the calendar fails to load", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    readWorkspaceCalendarPageMock.mockRejectedValue(new Error("core down"));

    await visit({ projectId: "project-1" });

    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-calendar-failed",
      "true",
    );
    expect(screen.queryByTestId("social-calendar")).not.toBeInTheDocument();
    expect(projectServiceMock.listSocialPosts).toHaveBeenCalled();
    expect(projectServiceMock.listSocialConnections).toHaveBeenCalled();
  });

  it("still 404s when the calendar loader cannot find the project", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    readWorkspaceCalendarPageMock.mockResolvedValue(null);

    await expect(
      SocialPage({
        searchParams: Promise.resolve({ projectId: "project-1" }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });

  // The Social reads are cached, so a link prefetch carries the page.
  it.each([
    ["the scoped project", { projectId: "project-1" }],
    ["every project", {}],
  ])("renders %s without deferring to the request", async (_label, query) => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);

    await visit(query);

    expect(screen.getByTestId("social-calendar")).toBeInTheDocument();
    expect(connectionMock).not.toHaveBeenCalled();
  });

  it("keeps Social up when one list page fails", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialPosts
      .mockRejectedValueOnce(new Error("core down"))
      .mockResolvedValueOnce({
        posts: [{ id: "post-a" }],
        nextCursor: null,
      });

    await visit({ projectId: "project-1" });

    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-failed-sections",
      "drafts",
    );
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-order",
      "post-a",
    );
    expect(screen.getByTestId("social-calendar")).toBeInTheDocument();
  });

  it("keeps Social up when accounts fail to load", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialConnections.mockRejectedValue(
      new Error("core down"),
    );

    await visit({ projectId: "project-1" });

    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-accounts-failed",
      "true",
    );
    expect(screen.getByTestId("social-calendar")).toBeInTheDocument();
    expect(projectServiceMock.listSocialPosts).toHaveBeenCalled();
  });

  it("keeps Social up when queue times fail to load", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialQueueSlots.mockRejectedValue(
      new Error("core down"),
    );
    projectServiceMock.listSocialConnections.mockResolvedValue([
      { id: "conn-x", status: "active", provider: "x" },
    ]);

    await visit({ projectId: "project-1" });

    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-accounts-failed",
      "true",
    );
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-connections",
      "conn-x",
    );
    expect(screen.getByTestId("social-calendar")).toBeInTheDocument();
    expect(projectServiceMock.listSocialPosts).toHaveBeenCalled();
  });

  it("shows accounts when the posting queue is not open to the user", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialQueueSlots.mockResolvedValue(null);

    await visit({ projectId: "project-1" });

    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-accounts-failed",
      "false",
    );
  });

  /**
   * Social's calendar is Social's, not the workspace calendar with a filter
   * left over from the last visit. Task runs never appear on it, so the lock
   * is a prop rather than a toggle the reader has to find and keep set.
   */
  it("pages only the searched tab and passes matching posts to the client", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialPosts.mockImplementation(
      async (_id, { statuses, cursor }) => ({
        posts: [
          { id: cursor ?? statuses[0], text: cursor ? "Launch" : "Unrelated" },
        ],
        nextCursor: cursor ? null : statuses[0] + "-next",
      }),
    );
    await visit({ projectId: PROJECT.id, tab: "drafts", q: "launch" });
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-order",
      "DRAFT-next",
    );
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-affected",
      "",
    );
    expect(
      projectServiceMock.listSocialPosts.mock.calls
        .map(([, request]) => request.cursor)
        .filter(Boolean),
    ).toEqual(["DRAFT-next"]);
    expect(readWorkspaceCalendarPageMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT.id }),
      expect.anything(),
    );
  });

  it("ranks workspace attention posts on the server without draining the hidden calendar", async () => {
    projectServiceMock.listWorkspaceSocialPosts.mockResolvedValue({
      items: [
        { post: { id: "metadata", text: "Checklist" }, projectName: "Launch" },
        {
          post: { id: "unrelated", text: "Weekly update" },
          projectName: "Other",
        },
        { post: { id: "primary", text: "Launch day" }, projectName: "Other" },
      ],
      hasMore: false,
    });
    await visit({ tab: "attention", q: "launch" });
    expect(screen.getByTestId("social-all-attention")).toHaveAttribute(
      "data-posts",
      "primary,metadata",
    );
    expect(projectServiceMock.listWorkspaceSocialPosts).toHaveBeenCalledWith(
      expect.anything(),
      true,
    );
    expect(readWorkspaceCalendarPageMock).toHaveBeenCalledWith(
      expect.objectContaining({ types: ["social"] }),
      expect.anything(),
    );
  });

  it("reads the whole calendar range when a workspace search opens on its default tab", async () => {
    await visit({ q: "launch" });
    expect(projectServiceMock.listWorkspaceSocialPosts).toHaveBeenCalledWith(
      expect.anything(),
      false,
    );
    expect(readWorkspaceCalendarPageMock).toHaveBeenCalledWith(
      expect.objectContaining({ types: ["social"] }),
      expect.anything(),
    );
    expect(screen.getByTestId("social-calendar")).toHaveAttribute(
      "data-page-query",
      "launch",
    );
  });

  it("loads later attention and scheduled pages for complete account counts", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialPosts.mockImplementation(
      async (_id, params) => {
        if (params.statuses.includes("DRAFT"))
          return { posts: [], nextCursor: null };
        if (params.cursor)
          return { posts: [{ id: params.cursor }], nextCursor: null };
        const scheduled = params.statuses.includes("SCHEDULED");
        return {
          posts: [{ id: scheduled ? "scheduled-1" : "failed-1" }],
          nextCursor: scheduled ? "scheduled-2" : "failed-2",
        };
      },
    );
    await visit({ projectId: "project-1" });
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-affected",
      "failed-1,scheduled-1,failed-2,scheduled-2",
    );
    expect(projectServiceMock.listSocialPosts).toHaveBeenCalledTimes(5);
  });

  it("locks its calendar to this project's Social posts", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);

    await visit({ projectId: "project-1" });

    const calendar = screen.getByTestId("social-calendar");
    expect(calendar).toHaveAttribute("data-preset", "social");
    expect(calendar).toHaveAttribute("data-locked-project", "project-1");
    expect(readWorkspaceCalendarPageMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-1" }),
      SESSION,
    );
  });

  it("puts a post named in the URL at the front, and only once", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialPosts.mockResolvedValue({
      posts: [{ id: "post-a" }, { id: "post-deep" }],
      nextCursor: null,
    });
    projectServiceMock.getSocialPost.mockResolvedValue({ id: "post-deep" });

    await visit({ projectId: "project-1", postId: "post-deep" });

    // A link to a post has to open that post even when it is older than the
    // first page of its section — and it must not show up twice for it.
    expect(
      screen.getByTestId("social-posts").getAttribute("data-order"),
    ).toMatch(/^post-deep,/);
    expect(
      screen
        .getByTestId("social-posts")
        .getAttribute("data-order")
        ?.split(",")
        .filter((id) => id === "post-deep"),
    ).toHaveLength(1);
    // Named, too, so the list opens the tab that holds it.
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-selected",
      "post-deep",
    );
  });

  it.each([
    ["closing", { closingAt: new Date("2026-10-01T00:00:00.000Z") }],
    ["closed", { closedAt: new Date("2026-10-01T00:00:00.000Z") }],
  ])(
    "disables account connect when the project is %s",
    async (_label, extra) => {
      projectServiceMock.getProjectById.mockResolvedValue({
        ...PROJECT,
        ...extra,
      });

      await visit({ projectId: "project-1" });

      expect(screen.getByTestId("social-accounts")).toHaveAttribute(
        "data-connect-disabled",
        "true",
      );
    },
  );

  it("does not fetch a post when the URL names none", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);

    await visit({ projectId: "project-1" });

    expect(projectServiceMock.getSocialPost).not.toHaveBeenCalled();
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-requested",
      "",
    );
  });

  it("still names a missing post so the list can tell the reader", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.getSocialPost.mockResolvedValue(null);

    await visit({ projectId: "project-1", postId: "post-gone" });

    expect(projectServiceMock.getSocialPost).toHaveBeenCalledWith(
      "project-1",
      "post-gone",
    );
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-requested",
      "post-gone",
    );
    expect(screen.getByTestId("social-posts")).not.toHaveAttribute(
      "data-selected",
    );
  });

  /**
   * The page carries no visible headline, so the `sr-only` `h1` is the only
   * thing that places it in the outline. Everything below it is a section *of*
   * Social, and an outline that starts at `h2` leaves a screen-reader reader
   * with nowhere to stand.
   */
  it("keeps exactly one page-level heading", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);

    await visit({ projectId: "project-1" });

    // `getByRole` throws on a second h1.
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("App.Social.title");
    expect(heading).not.toHaveClass("sr-only");
  });

  it("names the page in the document title", async () => {
    await expect(generateMetadata()).resolves.toEqual({
      title: "App.Social.title",
    });
  });

  it("ignores a linked post this project no longer has", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.listSocialPosts.mockResolvedValue({
      posts: [{ id: "post-a" }],
      nextCursor: null,
    });
    projectServiceMock.getSocialPost.mockResolvedValue(null);

    await visit({ projectId: "project-1", postId: "post-gone" });

    expect(projectServiceMock.getSocialPost).toHaveBeenCalledWith(
      "project-1",
      "post-gone",
    );
    expect(
      screen.getByTestId("social-posts").getAttribute("data-order"),
    ).not.toContain("post-gone");
    expect(screen.getByTestId("social-posts")).not.toHaveAttribute(
      "data-selected",
    );
    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-selected-failed",
      "false",
    );
  });

  it("keeps Social up when a linked post fails to load", async () => {
    projectServiceMock.getProjectById.mockResolvedValue(PROJECT);
    projectServiceMock.getSocialPost.mockRejectedValue(new Error("core down"));

    await visit({ projectId: "project-1", postId: "post-broken" });

    expect(screen.getByTestId("social-posts")).toHaveAttribute(
      "data-selected-failed",
      "true",
    );
    expect(screen.getByTestId("social-posts")).not.toHaveAttribute(
      "data-selected",
    );
    expect(screen.getByTestId("social-calendar")).toBeInTheDocument();
    expect(projectServiceMock.listSocialPosts).toHaveBeenCalled();
  });
});
