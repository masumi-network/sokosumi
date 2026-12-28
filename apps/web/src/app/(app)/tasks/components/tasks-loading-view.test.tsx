import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TasksLoadingView } from "@/app/tasks/components/tasks-loading-view";
import {
  TASKS_BOARD_EDGE_ROW_CLASS,
  TASKS_BOARD_MIN_HEIGHT_CLASS,
} from "@/app/tasks/constants";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";

const TASKS_LOADING_DEFAULT_LABELS = {
  columns: {
    backlog: "Backlog",
    todo: "Todo",
    "in-progress": "In progress",
    "input-required": "Input required",
    done: "Done",
  },
};

describe("TasksLoadingView", () => {
  it("renders board columns by default", () => {
    render(<TasksLoadingView labels={TASKS_LOADING_DEFAULT_LABELS} />);

    expect(screen.getByText("Backlog")).toBeInTheDocument();
    expect(screen.getByText("Todo")).toBeInTheDocument();
  });

  it.each(["board", "list"] as const)(
    "draws the page's own toolbar above the %s",
    (viewMode) => {
      const { container } = render(
        <TasksLoadingView
          viewMode={viewMode}
          labels={TASKS_LOADING_DEFAULT_LABELS}
          toolbar={<button type="button">View options</button>}
        />,
      );

      expect(container.firstElementChild?.firstElementChild).toBe(
        screen.getByRole("button", { name: "View options" }),
      );
    },
  );

  it("shows no column counts before the board has loaded", () => {
    render(<TasksLoadingView labels={TASKS_LOADING_DEFAULT_LABELS} />);

    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });

  it("omits desktop create buttons and pads for the mobile FAB", () => {
    const { container } = render(
      <TasksLoadingView labels={TASKS_LOADING_DEFAULT_LABELS} />,
    );

    const headerCreate = container.querySelector(
      "[data-tasks-add-task-header-anchor]",
    );
    expect(headerCreate).toBeNull();
    expect(
      screen.queryByRole("button", { name: "New Task" }),
    ).not.toBeInTheDocument();
    expect(container.firstElementChild?.className).toContain(
      "pb-[calc(3.5rem+1rem)]",
    );
    expect(container.firstElementChild?.className).toContain("md:pb-0");

    const boardScrollport = container.querySelector(".overflow-y-auto");
    expect(boardScrollport?.className).toContain("pb-[calc(3.5rem+1rem)]");
    expect(boardScrollport?.className).toContain("md:pb-2");
  });

  it("draws the list's own box, with no board behind it", () => {
    const { container } = render(
      <TasksLoadingView
        viewMode="list"
        labels={TASKS_LOADING_DEFAULT_LABELS}
      />,
    );

    const box = container.querySelector(".rounded-xl");
    expect(box).toHaveClass(...LIST_BOX_CLASS.split(" "));
    expect(box?.className).not.toContain("bg-card-background");
    expect(screen.queryByText("Backlog")).not.toBeInTheDocument();
    expect(screen.queryByTestId("task-card-skeleton")).not.toBeInTheDocument();
  });

  it("gives the board the height it has once loaded", () => {
    const { container } = render(
      <TasksLoadingView labels={TASKS_LOADING_DEFAULT_LABELS} />,
    );

    // The frame holds the edge-shortcut row and the columns, so the loaded
    // board's columns open where the skeleton drew them.
    const scroller = container.querySelector(".overflow-x-auto");
    const frame = scroller?.parentElement;
    expect(frame).toHaveClass(TASKS_BOARD_MIN_HEIGHT_CLASS);
    expect(scroller?.previousElementSibling).toHaveClass(
      ...TASKS_BOARD_EDGE_ROW_CLASS.split(" "),
    );
  });

  it.each([
    [false, "h-12"],
    [true, "h-9"],
  ])(
    "gives the list rows their loaded height (compact: %s)",
    (compact, rowHeight) => {
      const { container } = render(
        <TasksLoadingView
          viewMode="list"
          compact={compact}
          labels={TASKS_LOADING_DEFAULT_LABELS}
        />,
      );

      const [head, ...rows] = Array.from(
        container.querySelector(".rounded-xl")?.children ?? [],
      );
      expect(head).toHaveClass("h-8");
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row).toHaveClass(rowHeight);
    },
  );
});
