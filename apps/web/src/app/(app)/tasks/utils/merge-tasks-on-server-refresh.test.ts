import { TaskStatus } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import { mergeTasksOnServerRefresh } from "./merge-tasks-on-server-refresh";
import { compareTasks } from "./task-sort";

function buildTask(
  id: string,
  overrides: Partial<{
    status: TaskStatus;
    name: string;
    columnId: "backlog" | "todo" | "in-progress" | "input-required" | "done";
    updatedAt: string;
  }> = {},
) {
  return {
    id,
    name: overrides.name ?? `Task ${id}`,
    status: overrides.status ?? TaskStatus.READY,
    identifier: null,
    priority: "NONE" as const,
    visibility: "PUBLIC" as const,
    ownerId: "user-1",
    owner: { id: "user-1", name: "Test User", image: null },
    project: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-03-01T00:00:00.000Z",
    jobsCount: 0,
    commentsCount: 0,
    participants: [],
    columnId: overrides.columnId ?? ("todo" as const),
    events: [],
    agents: [],
  };
}

describe("mergeTasksOnServerRefresh", () => {
  it("keeps client-only load-more rows on board refresh", () => {
    const prev = [
      buildTask("task-1"),
      buildTask("task-2"),
      buildTask("task-3"),
    ];
    const serverTasks = [
      buildTask("task-1", { name: "Updated 1" }),
      buildTask("task-2", { name: "Updated 2" }),
    ];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map([["task-3", "todo"]]),
    });

    expect(next.map((task) => task.id)).toEqual(["task-1", "task-2", "task-3"]);
    expect(next[0]?.name).toBe("Updated 1");
    expect(next.length > serverTasks.length).toBe(true);
  });

  it("drops client-only load-more rows on list refresh so pagination can resync", () => {
    const prev = [
      buildTask("task-1"),
      buildTask("task-2"),
      buildTask("task-3"),
    ];
    const serverTasks = [
      buildTask("task-1", { name: "Updated 1" }),
      buildTask("task-2", { name: "Updated 2" }),
    ];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(),
      keepLocalOnlyTasks: false,
      loadedBoardColumnByTaskId: new Map(),
    });

    expect(next.map((task) => task.id)).toEqual(["task-1", "task-2"]);
    expect(next[0]?.name).toBe("Updated 1");
    expect(next.length <= serverTasks.length).toBe(true);
  });

  it("preserves local optimistic status while a move is pending", () => {
    const prev = [
      buildTask("task-1", { status: TaskStatus.RUNNING, name: "Local" }),
    ];
    const serverTasks = [
      buildTask("task-1", { status: TaskStatus.READY, name: "Server" }),
    ];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(["task-1"]),
      keepLocalOnlyTasks: false,
      loadedBoardColumnByTaskId: new Map(),
    });

    expect(next).toHaveLength(1);
    expect(next[0]?.status).toBe(TaskStatus.RUNNING);
    expect(next[0]?.name).toBe("Local");
  });

  it("drops client-only rows in columns the server reports complete while keeping rows in incomplete columns", () => {
    const prev = [
      buildTask("done-1", { columnId: "done" }),
      buildTask("done-archived-in-other-tab", { columnId: "done" }),
      buildTask("todo-1", { columnId: "todo" }),
      buildTask("todo-loaded", { columnId: "todo" }),
    ];
    const serverTasks = [
      buildTask("done-1", { columnId: "done" }),
      buildTask("todo-1", { columnId: "todo" }),
    ];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map([
        ["done-archived-in-other-tab", "done"],
        ["todo-loaded", "todo"],
      ]),
      completeColumnIds: new Set(["done"]),
    });

    expect(next.map((task) => task.id)).toEqual([
      "done-1",
      "todo-1",
      "todo-loaded",
    ]);
  });

  it("keeps a pending drag move even when its target column is complete on the server", () => {
    const prev = [
      buildTask("todo-1", { columnId: "todo" }),
      buildTask("dragged-from-page-2", { columnId: "todo" }),
    ];
    const serverTasks = [buildTask("todo-1", { columnId: "todo" })];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(["dragged-from-page-2"]),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map(),
      completeColumnIds: new Set(["todo"]),
    });

    expect(next.map((task) => task.id)).toEqual([
      "todo-1",
      "dragged-from-page-2",
    ]);
  });

  it("drops a first-page row the refresh lacks from a column with nothing loaded past it", () => {
    const prev = [
      buildTask("ready-1"),
      buildTask("started-by-agent"),
      buildTask("loaded-page-2", { columnId: "done" }),
    ];
    const serverTasks = [buildTask("ready-1")];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map([["loaded-page-2", "done"]]),
      completeColumnIds: new Set(),
    });

    expect(next.map((task) => task.id)).toEqual(["ready-1", "loaded-page-2"]);
  });

  it("keeps a first-page row the refresh lacks where Load more already ran, so a shift leaves no gap", () => {
    const prev = [
      buildTask("ready-1"),
      buildTask("shifted"),
      buildTask("loaded-page-2"),
    ];
    const serverTasks = [buildTask("new-on-top"), buildTask("ready-1")];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map([["loaded-page-2", "todo"]]),
      completeColumnIds: new Set(),
    });

    expect(next.map((task) => task.id)).toEqual([
      "new-on-top",
      "ready-1",
      "shifted",
      "loaded-page-2",
    ]);
  });

  it("keeps a first-page row the refresh lacks while its column loads more", () => {
    const prev = [buildTask("ready-1"), buildTask("shifted")];
    const serverTasks = [buildTask("new-on-top"), buildTask("ready-1")];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map(),
      loadingColumnIds: new Set(["todo"]),
      completeColumnIds: new Set(),
    });

    expect(next.map((task) => task.id)).toEqual([
      "new-on-top",
      "ready-1",
      "shifted",
    ]);
  });

  it("keeps a first-page row mid-drag when the refresh no longer returns it", () => {
    const prev = [
      buildTask("ready-1"),
      buildTask("dragged", { columnId: "in-progress" }),
    ];
    const serverTasks = [buildTask("ready-1")];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(["dragged"]),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map(),
    });

    expect(next.map((task) => task.id)).toEqual(["ready-1", "dragged"]);
  });

  it("drops a missing card that sorts before its column's last refreshed row, since page 1 would hold it", () => {
    const at = (minute: number) =>
      `2026-03-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
    const prev = [
      buildTask("new-1", { updatedAt: at(10) }),
      buildTask("dragging", { updatedAt: at(9) }),
      buildTask("deleted", { updatedAt: at(8) }),
      buildTask("moved-to-done-page-2", { updatedAt: at(6) }),
      buildTask("shifted", { updatedAt: at(4) }),
      buildTask("loaded-page-2", { updatedAt: at(2) }),
      buildTask("loaded-in-empty-column", {
        columnId: "in-progress",
        updatedAt: at(30),
      }),
    ];
    const serverTasks = [
      buildTask("new-0", { updatedAt: at(11) }),
      buildTask("new-1", { updatedAt: at(10) }),
      buildTask("page-1-last", { updatedAt: at(5) }),
      buildTask("done-1", { columnId: "done", updatedAt: at(1) }),
    ];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(["dragging"]),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map([
        ["loaded-page-2", "todo"],
        ["loaded-in-empty-column", "in-progress"],
      ]),
      completeColumnIds: new Set(),
      compareBoardTasks: compareTasks("updatedAt"),
    });

    expect(next.map((task) => task.id)).toEqual([
      "new-0",
      "new-1",
      "page-1-last",
      "done-1",
      "dragging",
      "shifted",
      "loaded-page-2",
      "loaded-in-empty-column",
    ]);
  });

  it("keeps a card Load more brought after the refresh started, even when it sorts inside page 1", () => {
    const at = (minute: number) =>
      `2026-03-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
    // Updated from minute 1 to 7 after the refresh read its first page; the
    // Load more that landed first brought the new copy.
    const prev = [
      buildTask("page-1-last", { updatedAt: at(5) }),
      buildTask("updated-then-loaded", { updatedAt: at(7) }),
    ];
    const serverTasks = [buildTask("page-1-last", { updatedAt: at(5) })];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map([["updated-then-loaded", "todo"]]),
      completeColumnIds: new Set(),
      compareBoardTasks: compareTasks("updatedAt"),
      loadedSinceRefreshIds: new Set(["updated-then-loaded"]),
    });

    expect(next.map((task) => task.id)).toEqual([
      "page-1-last",
      "updated-then-loaded",
    ]);
  });

  it("does not duplicate a load-more row the refreshed first page now returns", () => {
    const prev = [buildTask("ready-1"), buildTask("loaded-page-2")];
    const serverTasks = [
      buildTask("loaded-page-2", { name: "Server" }),
      buildTask("ready-1"),
    ];

    const next = mergeTasksOnServerRefresh({
      prev,
      serverTasks,
      pendingMoveTaskIds: new Set(),
      keepLocalOnlyTasks: true,
      loadedBoardColumnByTaskId: new Map([["loaded-page-2", "todo"]]),
    });

    expect(next.map((task) => [task.id, task.name])).toEqual([
      ["loaded-page-2", "Server"],
      ["ready-1", "Task ready-1"],
    ]);
  });
});
