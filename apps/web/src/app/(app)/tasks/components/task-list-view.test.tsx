import { TaskStatus, TaskVisibility } from "@sokosumi/core-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TaskWithCoworker } from "@/app/tasks/types/task-board";

import { TaskListView } from "./task-list-view";
import { ShowOpenSubtasksContext } from "./task-open-subtasks";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) =>
    key === "privateBadge" ? "Private" : key,
  useFormatter: () => ({
    dateTime: (value: Date) => value.toISOString(),
  }),
  useNow: () => new Date("2026-03-10T00:00:00.000Z"),
}));

vi.mock("@/components/time-ago", () => ({
  TimeAgo: ({ date }: { date: string }) => <time>{date}</time>,
}));

vi.mock("./task-detail-link", () => ({
  TaskDetailLink: ({
    children,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    className?: string;
  }) => (
    <a {...props} data-testid="task-detail-link">
      {children}
    </a>
  ),
}));

vi.mock("@/lib/utils/datetime.client", () => ({
  useLocalizedDateTime: () => ({ formatShortDate: () => "Mar 1" }),
}));

function buildTask(visibility: TaskVisibility): TaskWithCoworker {
  return {
    id: "task-1",
    name: "Ship filter",
    status: TaskStatus.READY,
    identifier: null,
    priority: "NONE",
    visibility,
    description: null,
    descriptionPlain: null,
    ownerId: "user-1",
    owner: { id: "user-1", name: "Owner", image: null },
    project: null,
    assignee: null,
    participants: [],
    commentsCount: 0,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
    jobsCount: 0,
    columnId: "todo",
    events: [],
    agents: [],
  };
}

function TaskRow({
  task,
  compact,
}: {
  task: TaskWithCoworker;
  compact?: boolean;
}) {
  return <TaskListView tasks={[task]} compact={compact} />;
}

function bodyRow() {
  const [, row] = screen.getAllByRole("row");
  if (!row) throw new Error("Missing task row");
  return row;
}

describe("TaskListView table", () => {
  it("draws each Task once, under a named table with a head for every cell", () => {
    render(
      <TaskListView
        tasks={[
          buildTask(TaskVisibility.PUBLIC),
          { ...buildTask(TaskVisibility.PUBLIC), id: "task-2", name: "Second" },
        ]}
        footer={<button type="button">More</button>}
      />,
    );

    const table = screen.getByRole("table", { name: "Page.heading" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(screen.getAllByText("Ship filter")).toHaveLength(1);
    expect(within(bodyRow()).getAllByRole("cell")).toHaveLength(
      within(table).getAllByRole("columnheader").length,
    );
    expect(screen.getByRole("button", { name: "More" })).toBeInTheDocument();
  });

  it("opens nothing while a new Task is still being saved", () => {
    render(
      <TaskRow
        task={{ ...buildTask(TaskVisibility.PUBLIC), isPending: true }}
      />,
    );

    expect(bodyRow()).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Ship filter")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("TaskListView privacy cue", () => {
  it("uses the hover fill every row uses", () => {
    render(<TaskRow task={buildTask(TaskVisibility.PUBLIC)} />);

    expect(bodyRow()).toHaveClass("hover:bg-accent");
  });

  it("shows the privacy icon beside status for PRIVATE tasks", () => {
    render(<TaskRow task={buildTask(TaskVisibility.PRIVATE)} />);

    expect(screen.getByLabelText("Private")).toBeInTheDocument();
  });

  it("hides the privacy icon for PUBLIC tasks", () => {
    render(<TaskRow task={buildTask(TaskVisibility.PUBLIC)} />);

    expect(screen.queryByLabelText("Private")).not.toBeInTheDocument();
  });
});

it("shows a saved Jev workspace tag and a name-only overflow summary in the row", () => {
  const task: TaskWithCoworker = {
    ...buildTask(TaskVisibility.PUBLIC),
    workspaceTags: [
      {
        id: "procurement",
        displayName: "Procurement",
        color: "green",
        source: "jev",
      },
    ],
    tags: { manual: ["design"], automatic: ["research"], rejected: [] },
  };
  const { rerender } = render(<TaskRow task={task} compact={false} />);
  const badge = screen.getByText("Procurement").closest("[data-slot=badge]");
  expect(badge).toHaveTextContent(/^Procurement$/);
  expect(badge).toHaveAttribute("data-tag-color", "green");
  expect(badge).not.toHaveAttribute("title");
  expect(badge?.querySelector("svg")).toBeNull();
  expect(screen.getByText("+2")).toHaveAttribute(
    "title",
    "vocabulary.design, vocabulary.research",
  );
  rerender(<TaskRow task={task} compact />);
  expect(screen.getByText("+1")).toHaveAttribute(
    "title",
    "vocabulary.research",
  );
});

describe("TaskListView priority", () => {
  it("shows the priority icon before the name", () => {
    render(
      <TaskRow
        task={{ ...buildTask(TaskVisibility.PUBLIC), priority: "URGENT" }}
      />,
    );

    const icon = screen.getByRole("img", { name: "URGENT" });
    const name = screen.getByText("Ship filter");
    expect(
      icon.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("hides the priority icon when there is none", () => {
    render(<TaskRow task={buildTask(TaskVisibility.PUBLIC)} />);

    expect(screen.queryByRole("img", { name: "NONE" })).not.toBeInTheDocument();
    expect(document.querySelector("[data-priority]")).toBeNull();
  });
});

describe("TaskListView short id", () => {
  it("shows the identifier after the name and links with the slug URL", () => {
    render(
      <TaskRow
        task={{
          ...buildTask(TaskVisibility.PUBLIC),
          identifier: "SOK-12",
        }}
      />,
    );

    const identifier = screen.getByText("SOK-12");
    expect(identifier).toHaveClass("text-muted-foreground");
    expect(
      identifier.compareDocumentPosition(screen.getByText("Ship filter")) &
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    // The row's link is named by the Task alone.
    expect(screen.getByRole("link", { name: "Ship filter" })).toHaveAttribute(
      "href",
      "/tasks/SOK-12-ship-filter",
    );
  });

  it("shows no identifier and links by id without a project", () => {
    render(<TaskRow task={buildTask(TaskVisibility.PUBLIC)} />);

    expect(screen.queryByText(/^SOK-/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ship filter/ })).toHaveAttribute(
      "href",
      "/tasks/task-1",
    );
  });
});

describe("TaskListView one-line row", () => {
  it("leaves the description and a zero comment count to the Task page", () => {
    const task = {
      ...buildTask(TaskVisibility.PRIVATE),
      descriptionPlain: "Full instructions remain in task detail.",
      commentsCount: 0,
    };
    const { rerender } = render(<TaskRow task={task} />);

    expect(screen.queryByText(task.descriptionPlain)).not.toBeInTheDocument();
    expect(screen.queryByText("0")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Private")).toBeInTheDocument();

    rerender(<TaskRow task={{ ...task, commentsCount: 4 }} />);
    expect(screen.getByText("4")).toBeInTheDocument();
  });
});

describe("TaskListView Run at badge", () => {
  it("shows when a Queued Task starts", () => {
    const runAt = "2030-01-02T09:00:00.000Z";
    const task = {
      ...buildTask(TaskVisibility.PUBLIC),
      status: TaskStatus.QUEUED,
      runAt,
    };

    const { container } = render(<TaskRow task={task} />);

    const time = container.querySelector("time");
    expect(time).toHaveAttribute("dateTime", runAt);
    expect(time).toHaveTextContent("at");
  });

  it("stays hidden without a Run at", () => {
    const { container } = render(
      <TaskRow task={buildTask(TaskVisibility.PUBLIC)} />,
    );

    expect(container.querySelector("time")).toBeNull();
  });
});

describe("TaskListView actor cluster", () => {
  it("caps the assignee and participants at three faces plus a remainder, without the owner", () => {
    const people = ["Ada", "Bea", "Cy", "Dee"].map((name) => ({
      id: `user-${name}`,
      name,
      image: null,
      kind: "user" as const,
    }));
    const task = {
      ...buildTask(TaskVisibility.PUBLIC),
      assignee: { id: "cow-1", name: "Soko", kind: "coworker" as const },
      participants: people,
    };

    render(<TaskRow task={task} />);

    expect(screen.getAllByTestId("task-actor-face")).toHaveLength(3);
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Soko, Ada, Bea, Cy, Dee" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/Owner/)).not.toBeInTheDocument();
  });
});

describe("TaskListView time in status", () => {
  it("shows how long a waiting Task has sat in its status", () => {
    render(
      <TaskRow
        task={{
          ...buildTask(TaskVisibility.PUBLIC),
          statusSince: "2026-03-01T00:00:00.000Z",
        }}
      />,
    );

    expect(screen.getByText("stuck")).toBeVisible();
    expect(screen.getByText("2026-03-01T00:00:00.000Z")).toBeTruthy();
  });

  it("shows nothing without a status time", () => {
    render(<TaskRow task={buildTask(TaskVisibility.PUBLIC)} />);

    expect(screen.queryByText("stuck")).toBeNull();
    expect(screen.queryByText("label")).toBeNull();
  });
});

describe("TaskListView open sub-tasks", () => {
  it("lists them beside the row's link, never inside it", () => {
    render(
      <ShowOpenSubtasksContext value>
        <TaskRow
          task={{
            ...buildTask(TaskVisibility.PUBLIC),
            subtaskProgress: { completed: 0, total: 1 },
            openSubtasks: [
              {
                id: "sub-1",
                identifier: null,
                name: "Write copy",
                status: TaskStatus.READY,
              },
            ],
          }}
        />
      </ShowOpenSubtasksContext>,
    );

    const subtaskLink = screen.getByText("Write copy").closest("a");
    expect(subtaskLink).toHaveAttribute("href", "/tasks/sub-1");
    // A link inside a link is invalid HTML; the browser splits the row.
    expect(subtaskLink?.parentElement?.closest("a")).toBeNull();
  });
});

describe("TaskListView search", () => {
  it("shows the result text a search found under the title", () => {
    render(
      <TaskRow
        task={{
          ...buildTask(TaskVisibility.PUBLIC),
          resultMatch: "…the launch plan costs 20…",
        }}
      />,
    );

    expect(screen.getByText("inResult")).toBeInTheDocument();
    const excerpt = screen.getByText("…the launch plan costs 20…");
    // Phrasing content only.
    expect(excerpt.tagName).toBe("SPAN");
    expect(excerpt.closest("p")).toBeNull();
  });
});
