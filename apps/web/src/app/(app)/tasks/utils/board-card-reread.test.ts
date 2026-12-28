import { TaskStatus } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import type {
  KanbanColumnId,
  TasksBoardDataState,
  TaskWithCoworker,
} from "@/app/tasks/types/task-board";

import {
  applyBoardCardReread,
  findDoubtfulBoardCards,
} from "./board-card-reread";
import { compareTasks } from "./task-sort";

function buildTask(
  id: string,
  overrides: Partial<{
    columnId: KanbanColumnId;
    priority: "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE";
    dueOn: string | null;
    name: string;
  }> = {},
): TaskWithCoworker {
  return {
    id,
    name: overrides.name ?? `Task ${id}`,
    status: TaskStatus.READY,
    identifier: null,
    priority: overrides.priority ?? "NONE",
    dueOn: overrides.dueOn ?? null,
    visibility: "PUBLIC",
    ownerId: "user-1",
    owner: { id: "user-1", name: "Test User", image: null },
    project: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
    jobsCount: 0,
    commentsCount: 0,
    participants: [],
    columnId: overrides.columnId ?? "todo",
    events: [],
    agents: [],
  } as unknown as TaskWithCoworker;
}

function buildBoard(
  snapshot: TaskWithCoworker[],
  loaded: TaskWithCoworker[],
): TasksBoardDataState {
  return {
    snapshot,
    items: [...snapshot, ...loaded],
    columnCursorById: {
      backlog: null,
      todo: "cursor",
      "in-progress": null,
      "input-required": null,
      done: null,
    },
    columnHiddenById: {
      backlog: 0,
      todo: 0,
      "in-progress": 0,
      "input-required": 0,
      done: 0,
    },
    loadedBoardColumnByTaskId: new Map(
      loaded.map((task) => [task.id, task.columnId]),
    ),
    loadedSinceRefreshIds: new Set(),
    pendingArchiveIdsByColumn: new Map(),
  };
}

const byPriority = compareTasks("priority");
const byDueOn = compareTasks("dueOn");
const skipNone = () => false;

function asOf(board: TasksBoardDataState) {
  return new Map(board.items.map((task) => [task.id, task]));
}

describe("findDoubtfulBoardCards", () => {
  it("names a loaded card that sorts inside the refreshed first page", () => {
    // The first page now ends at a LOW card, so an URGENT card belongs on it.
    const board = buildBoard(
      [
        buildTask("a", { priority: "HIGH" }),
        buildTask("b", { priority: "LOW" }),
      ],
      [buildTask("c", { priority: "URGENT" })],
    );

    const doubtful = findDoubtfulBoardCards({
      board,
      compare: byPriority,
      skipIds: skipNone,
    });

    expect(doubtful).toEqual(new Map([["todo", ["c"]]]));
  });

  it("leaves a loaded card that sorts after the first page", () => {
    const board = buildBoard(
      [
        buildTask("a", { dueOn: "2026-03-01" }),
        buildTask("b", { dueOn: "2026-03-02" }),
      ],
      [
        buildTask("c", { dueOn: "2026-03-09" }),
        buildTask("d", { dueOn: null }),
      ],
    );

    const doubtful = findDoubtfulBoardCards({
      board,
      compare: byDueOn,
      skipIds: skipNone,
    });

    expect(doubtful.size).toBe(0);
  });

  it("judges each card against its own column", () => {
    const board = buildBoard(
      [
        buildTask("a", { columnId: "todo", priority: "URGENT" }),
        buildTask("b", { columnId: "done", priority: "NONE" }),
      ],
      [
        buildTask("c", { columnId: "todo", priority: "HIGH" }),
        buildTask("d", { columnId: "done", priority: "HIGH" }),
      ],
    );

    const doubtful = findDoubtfulBoardCards({
      board,
      compare: byPriority,
      skipIds: skipNone,
    });

    expect(doubtful).toEqual(new Map([["done", ["d"]]]));
  });

  it("skips archived and dragged cards, and ignores them as the page end", () => {
    const board = buildBoard(
      [
        buildTask("a", { priority: "URGENT" }),
        buildTask("b", { priority: "NONE" }),
      ],
      [
        buildTask("c", { priority: "HIGH" }),
        buildTask("d", { priority: "HIGH" }),
      ],
    );

    const doubtful = findDoubtfulBoardCards({
      board,
      compare: byPriority,
      // "b" is mid-drag, so the page ends at "a"; "d" is archived here.
      skipIds: (id) => id === "b" || id === "d",
    });

    expect(doubtful.size).toBe(0);
  });
});

describe("applyBoardCardReread", () => {
  it("drops a card the read did not return and takes the fresh copy of one it did", () => {
    const prev = buildBoard([buildTask("a")], [buildTask("c"), buildTask("d")]);

    const next = applyBoardCardReread(prev, {
      columnId: "todo",
      ids: ["c", "d"],
      tasks: [buildTask("d", { name: "Renamed" })],
      skipIds: skipNone,
      askedCards: asOf(prev),
      rereadCopies: new WeakSet(),
    });

    expect(next.items.map((task) => task.id)).toEqual(["a", "d"]);
    expect(next.items[1]?.name).toBe("Renamed");
    expect([...next.loadedBoardColumnByTaskId.keys()]).toEqual(["d"]);
    expect([...(next.loadedSinceRefreshIds ?? [])]).toEqual(["d"]);
  });

  it("leaves a card that moved column or that a first page now holds", () => {
    const prev = buildBoard(
      [buildTask("a")],
      [buildTask("c", { columnId: "done" })],
    );

    const next = applyBoardCardReread(prev, {
      columnId: "todo",
      ids: ["a", "c"],
      tasks: [],
      skipIds: skipNone,
      askedCards: asOf(prev),
      rereadCopies: new WeakSet(),
    });

    expect(next).toBe(prev);
  });

  it("leaves a card that is archived or dragged since the read began", () => {
    const prev = buildBoard([buildTask("a")], [buildTask("c")]);

    const next = applyBoardCardReread(prev, {
      columnId: "todo",
      ids: ["c"],
      tasks: [],
      skipIds: (id) => id === "c",
      askedCards: asOf(prev),
      rereadCopies: new WeakSet(),
    });

    expect(next).toBe(prev);
  });

  it("leaves a card that changed on the board since the read began", () => {
    const prev = buildBoard([buildTask("a")], [buildTask("c")]);
    const askedCards = asOf(prev);
    // Dragged out and back while the read was in flight.
    const moved = {
      ...prev,
      items: prev.items.map((task) =>
        task.id === "c" ? { ...task, name: "Moved back" } : task,
      ),
    };

    const next = applyBoardCardReread(moved, {
      columnId: "todo",
      ids: ["c"],
      tasks: [],
      skipIds: skipNone,
      askedCards,
      rereadCopies: new WeakSet(),
    });

    expect(next).toBe(moved);
  });

  it("takes a newer answer over the copy an older re-read wrote", () => {
    const before = buildBoard([buildTask("a")], [buildTask("c")]);
    const askedCards = asOf(before);
    const firstCopy = buildTask("c", { name: "First answer" });
    const afterFirst = {
      ...before,
      items: before.items.map((task) => (task.id === "c" ? firstCopy : task)),
    };

    const next = applyBoardCardReread(afterFirst, {
      columnId: "todo",
      ids: ["c"],
      tasks: [buildTask("c", { name: "Second answer" })],
      skipIds: skipNone,
      askedCards,
      rereadCopies: new WeakSet([firstCopy]),
    });

    expect(next.items.find((task) => task.id === "c")?.name).toBe(
      "Second answer",
    );
  });
});
