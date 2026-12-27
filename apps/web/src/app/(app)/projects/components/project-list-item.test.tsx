import type { ProjectListItem as ProjectListItemType } from "@sokosumi/core-client";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  type ProjectListColumn,
  ProjectListItem,
} from "@/app/projects/components/project-list-item";
import { ListTable } from "@/components/list-table";

const { pinMock, unpinMock, hideMock, showMock, refreshMock } = vi.hoisted(
  () => ({
    hideMock: vi.fn(),
    showMock: vi.fn(),
    pinMock: vi.fn(),
    unpinMock: vi.fn(),
    refreshMock: vi.fn(),
  }),
);

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

vi.mock("@/app/projects/actions", () => ({
  pinProjectAction: pinMock,
  unpinProjectAction: unpinMock,
  hideProjectAction: hideMock,
  showProjectAction: showMock,
}));

vi.mock("@/lib/actions/project/action", () => ({ closeProject: vi.fn() }));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));

vi.mock("@/components/time-ago", () => ({
  TimeAgo: ({
    date,
    titlePrefix,
  }: {
    date: string | Date;
    titlePrefix?: string;
  }) => (
    <span data-testid="time-ago" data-title-prefix={titlePrefix}>
      {`ago:${date instanceof Date ? date.toISOString() : date}`}
    </span>
  ),
}));

const labels = {
  lastActivity: "Last activity",
  pinned: "Pinned",
  created: "Created",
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
  createdAt: new Date("2026-08-16T10:00:00.000Z"),
  updatedAt: new Date("2026-08-16T10:00:00.000Z"),
  lastActivityAt: new Date("2026-08-20T09:30:00.000Z"),
  taskCount: 2,
  jobCount: 1,
  projectRevision: 0,
  cmo: false,
} as ProjectListItemType;

const columns: ProjectListColumn[] = [
  { id: "tasks", label: "Tasks" },
  { id: "activity", label: "Last activity" },
];

/** One row in the table the Projects page draws it in. */
function ListedProject(
  props: Omit<React.ComponentProps<typeof ProjectListItem>, "columns">,
) {
  return (
    <ListTable
      label="Projects"
      title="Name"
      columns={columns}
      actionsLabel="More actions"
    >
      <ProjectListItem {...props} columns={columns} />
    </ListTable>
  );
}

describe("ProjectListItem", () => {
  it("links the title row to the project detail page", () => {
    render(<ListedProject project={project} labels={labels} />);

    expect(screen.getByRole("link", { name: /Autumn Launch/ })).toHaveAttribute(
      "href",
      "/projects/project-1",
    );
  });

  it("offers Pin, Hide and Close from a menu beside the link, but not Edit", async () => {
    const user = userEvent.setup();
    render(<ListedProject project={project} labels={labels} />);

    const menu = screen.getByRole("button", { name: "More actions" });
    expect(screen.getByRole("link").contains(menu)).toBe(false);
    await user.click(menu);

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Pin", "Hide", "Close"]);
  });

  it("opens the project from anywhere on the row, with its focus ring", () => {
    render(<ListedProject project={project} labels={labels} />);

    const link = screen.getByRole("link", { name: "Autumn Launch" });
    // The link's own box covers the row it is positioned in.
    expect(link).toHaveClass(
      "after:absolute",
      "after:inset-0",
      "focus-visible:after:ring-2",
    );
    const row = link.closest("tr");
    expect(row).toHaveClass("relative", "hover:bg-accent");
    expect(row).toHaveTextContent("Goals");
  });

  it("strips markdown from briefing subtitle to plain text", () => {
    const projectWithMarkdown = {
      ...project,
      briefing:
        "Campaign briefing — Begin Wallet **Working title:** Your crypto journey begins here **Status:** Draft",
    };

    render(<ListedProject project={projectWithMarkdown} labels={labels} />);

    const briefingElement = screen.getByText(
      /Campaign briefing — Begin Wallet/,
    );

    expect(briefingElement).toBeInTheDocument();
    expect(briefingElement.textContent).toContain("Working title:");
    expect(briefingElement.textContent).not.toContain("**Working title:**");
    expect(briefingElement.textContent).not.toContain("**Status:**");

    const strongElements = briefingElement.querySelectorAll("strong");
    expect(strongElements.length).toBe(0);
  });

  it("omits the briefing line when the briefing is empty", () => {
    const projectWithoutBriefing = {
      ...project,
      briefing: null,
    };

    render(<ListedProject project={projectWithoutBriefing} labels={labels} />);

    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });

  it("counts tasks and jobs", () => {
    render(<ListedProject project={project} labels={labels} />);

    expect(screen.getByRole("row", { name: /Autumn/ })).toHaveTextContent(
      'taskCount {"count":2} · jobCount {"count":1}',
    );
  });

  it("leaves the jobs out when the project has none", () => {
    render(
      <ListedProject project={{ ...project, jobCount: 0 }} labels={labels} />,
    );

    const row = screen.getByRole("row", { name: /Autumn/ });
    expect(row).toHaveTextContent('taskCount {"count":2}');
    expect(row).not.toHaveTextContent("jobCount");
  });

  it("stamps the row with its last activity", () => {
    render(<ListedProject project={project} labels={labels} />);

    const stamp = screen.getByTestId("time-ago");
    expect(stamp).toHaveTextContent("ago:2026-08-20T09:30:00.000Z");
    expect(stamp).toHaveAttribute("data-title-prefix", "Last activity");
    expect(stamp.parentElement).not.toHaveTextContent("Created");
  });

  it("stamps creation instead when the project has no activity yet", () => {
    const untouched = {
      ...project,
      lastActivityAt: project.createdAt,
    };

    render(<ListedProject project={untouched} labels={labels} />);

    const stamp = screen.getByTestId("time-ago");
    expect(stamp).toHaveTextContent("ago:2026-08-16T10:00:00.000Z");
    expect(stamp).toHaveAttribute("data-title-prefix", "Created");
    expect(stamp.parentElement).toHaveTextContent(/^Created ago:/);
  });
});

describe("ProjectListItem Pin", () => {
  it("marks a Pinned project beside its name", () => {
    render(
      <ListedProject
        project={{
          ...project,
          starredAt: new Date("2026-09-01T10:00:00.000Z"),
        }}
        labels={labels}
      />,
    );

    const mark = screen.getByTestId("project-pinned-mark");
    expect(mark).toHaveTextContent("Pinned");
    expect(mark.previousElementSibling).toHaveTextContent("Autumn Launch");
  });

  it("shows no mark on a card the reader has not Pinned", () => {
    render(<ListedProject project={project} labels={labels} />);

    expect(screen.queryByTestId("project-pinned-mark")).not.toBeInTheDocument();
  });

  /** A write that stays open until the test answers it. */
  function holdOpen(mock: typeof pinMock) {
    let fail: (reason: Error) => void = () => {};
    mock.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    return () => fail(new Error("down"));
  }

  const pinnedProject = {
    ...project,
    starredAt: new Date("2026-09-01T10:00:00.000Z"),
  };

  it("takes the Pin mark off before the Unpin answer and puts it back when the write fails", async () => {
    const user = userEvent.setup();
    const fail = holdOpen(unpinMock);
    render(<ListedProject project={pinnedProject} labels={labels} />);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Unpin" }));

    await vi.waitFor(() =>
      expect(
        screen.queryByTestId("project-pinned-mark"),
      ).not.toBeInTheDocument(),
    );
    expect(unpinMock).toHaveBeenCalledWith({ projectId: "project-1" });

    await act(async () => fail());
    expect(screen.getByTestId("project-pinned-mark")).toBeInTheDocument();
  });

  it("marks a card Pinned before the Pin answer", async () => {
    const user = userEvent.setup();
    const fail = holdOpen(pinMock);
    render(<ListedProject project={project} labels={labels} />);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Pin" }));

    expect(await screen.findByTestId("project-pinned-mark")).toBeVisible();
    await act(async () => fail());
  });

  it("takes a hidden card off the list before the answer and puts it back when the write fails", async () => {
    const user = userEvent.setup();
    const fail = holdOpen(hideMock);
    render(<ListedProject project={project} labels={labels} />);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: /hide/i }));

    await vi.waitFor(() =>
      expect(screen.queryByRole("link")).not.toBeInTheDocument(),
    );

    await act(async () => fail());
    expect(screen.getByRole("link")).toBeInTheDocument();
  });

  it("keeps the menu outside the link and above its cover", () => {
    render(<ListedProject project={project} labels={labels} />);

    const menu = screen.getByRole("button", { name: "More actions" });
    // A button nested in an anchor is invalid HTML, and the click would
    // navigate to the project instead.
    expect(menu.closest("a")).toBeNull();
    // The link covers the whole row: without this the click would open it.
    expect(menu.closest("td")?.firstElementChild).toHaveClass(
      "relative",
      "z-10",
    );
  });
});

describe("ProjectListItem for a CMO Project", () => {
  it("marks the project with a CMO badge in its first cell", () => {
    render(
      <ListedProject project={{ ...project, cmo: true }} labels={labels} />,
    );

    const badge = screen.getByTestId("project-cmo-badge");
    expect(badge).toHaveTextContent("CMO");
    expect(screen.getByRole("link").closest("td")).toContainElement(badge);
  });

  it("shows no badge on an ordinary Project", () => {
    render(<ListedProject project={project} labels={labels} />);

    expect(screen.queryByTestId("project-cmo-badge")).toBeNull();
  });

  it("keeps Pin and Hide in its menu but not Close", async () => {
    const user = userEvent.setup();
    render(
      <ListedProject project={{ ...project, cmo: true }} labels={labels} />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Pin", "Hide"]);
  });
});

describe("ProjectListItem in the Hidden view", () => {
  it("offers Show instead of Hide, and no Pin", async () => {
    const user = userEvent.setup();
    render(<ListedProject project={project} labels={labels} hidden />);

    await user.click(screen.getByRole("button", { name: "More actions" }));

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Show", "Close"]);
  });

  it("takes a shown card off the Hidden view before the answer", async () => {
    const user = userEvent.setup();
    let answer: (value: unknown) => void = () => {};
    showMock.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    render(<ListedProject project={project} labels={labels} hidden />);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Show" }));

    await vi.waitFor(() =>
      expect(screen.queryByRole("link")).not.toBeInTheDocument(),
    );
    await act(async () => answer({}));
  });

  it("still opens the project", () => {
    render(<ListedProject project={project} labels={labels} hidden />);

    expect(screen.getByRole("link", { name: /Autumn Launch/ })).toHaveAttribute(
      "href",
      "/projects/project-1",
    );
  });
});

describe("ProjectListItem in the Closed view", () => {
  const closed = {
    ...project,
    starredAt: new Date("2026-09-01T10:00:00.000Z"),
    closedAt: new Date("2026-09-10T08:00:00.000Z"),
  };

  it("shows no Pin mark, even when a Pin outlived the close", () => {
    render(<ListedProject project={closed} labels={labels} />);

    expect(screen.queryByTestId("project-pinned-mark")).not.toBeInTheDocument();
  });

  it("has no menu: a Closed project lists here whether or not it is Hidden", () => {
    render(<ListedProject project={closed} labels={labels} />);

    expect(
      screen.queryByRole("button", { name: "More actions" }),
    ).not.toBeInTheDocument();
  });

  it("shows a Closed badge and the close date in place of last activity", () => {
    render(<ListedProject project={closed} labels={labels} />);

    expect(screen.getByText("Closed")).toHaveAttribute("data-slot", "badge");
    const stamp = screen.getByTestId("time-ago");
    expect(stamp).toHaveTextContent("ago:2026-09-10T08:00:00.000Z");
    expect(stamp).toHaveAttribute("data-title-prefix", "Closed");
  });

  it("still opens the project", () => {
    render(<ListedProject project={closed} labels={labels} />);

    expect(screen.getByRole("link", { name: /Autumn Launch/ })).toHaveAttribute(
      "href",
      "/projects/project-1",
    );
  });

  // A project mid-close and one whose close failed look the same on the list
  // item: `closingAt` is set and `closedAt` is not, because only a finished
  // close writes `closedAt`. Both stay Open.
  it.each([
    ["closing", new Date("2026-09-10T08:00:00.000Z")],
    ["close-failed", new Date("2026-08-01T08:00:00.000Z")],
  ])("keeps a %s project Open, with its Pin and activity", (_, closingAt) => {
    render(
      <ListedProject
        project={{
          ...project,
          starredAt: new Date("2026-09-01T10:00:00.000Z"),
          closingAt,
          closedAt: null,
        }}
        labels={labels}
      />,
    );

    expect(screen.queryByText("Closed")).not.toBeInTheDocument();
    expect(screen.getByTestId("project-pinned-mark")).toBeInTheDocument();
    expect(screen.getByTestId("time-ago")).toHaveAttribute(
      "data-title-prefix",
      "Last activity",
    );
  });
});

describe("ProjectListItem for a closing project", () => {
  const closing = {
    ...project,
    briefing: "Sell 200 loaves",
    closingAt: new Date("2026-09-10T08:00:00.000Z"),
    closedAt: null,
  };

  it("shows a Closing badge and the scheduled runs still owed, in place of the briefing", () => {
    render(
      <ListedProject
        project={{
          ...closing,
          closeStatus: { state: "CLOSING", owedOccurrenceCount: 2 },
        }}
        labels={labels}
      />,
    );

    expect(screen.getByText("closing.badge")).toHaveAttribute(
      "data-slot",
      "badge",
    );
    expect(
      screen.getByText('closing.remaining {"count":2}'),
    ).toBeInTheDocument();
    expect(screen.queryByText("Sell 200 loaves")).not.toBeInTheDocument();
  });

  it("says a failed close needs the project opened, not that it is closing", () => {
    render(
      <ListedProject
        project={{
          ...closing,
          closeStatus: { state: "CLOSE_FAILED", owedOccurrenceCount: 1 },
        }}
        labels={labels}
      />,
    );

    expect(screen.getByText("closing.failedBadge")).toBeInTheDocument();
    expect(screen.getByText("closing.failed")).toBeInTheDocument();
    expect(screen.queryByText("closing.badge")).not.toBeInTheDocument();
  });

  it("shows the badge alone when the close status could not be read", () => {
    render(
      <ListedProject
        project={{ ...closing, closeStatus: null }}
        labels={labels}
      />,
    );

    expect(screen.getByText("closing.badge")).toBeInTheDocument();
    expect(screen.queryByText(/^closing\.remaining/)).not.toBeInTheDocument();
  });

  it("shows no closing line on an ordinary Open project", () => {
    render(<ListedProject project={project} labels={labels} />);

    expect(screen.queryByTestId("project-closing")).not.toBeInTheDocument();
  });
});
