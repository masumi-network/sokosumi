import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  KanbanColumnDefinition,
  KanbanColumnId,
  PendingMove,
  TasksBoardDataState,
  TaskWithCoworker,
} from "@/app/tasks/types/task-board";
import type { TasksSort } from "@/app/tasks/utils/task-sort";
import type { TasksViewMode } from "@/lib/ui-preferences/tasks-view-mode";
import { useTasksBoardServerSync } from "./use-tasks-board-server-sync";

const COLUMNS: KanbanColumnDefinition[] = [
  { id: "todo", translationKey: "todo" },
  { id: "done", translationKey: "done" },
];
const NO_MORE_PAGES: Record<KanbanColumnId, string | null> = {
  backlog: null,
  todo: null,
  "in-progress": null,
  "input-required": null,
  done: null,
};
const NO_HIDDEN: Record<KanbanColumnId, number> = {
  backlog: 0,
  todo: 0,
  "in-progress": 0,
  "input-required": 0,
  done: 0,
};
const NO_FILTERS = { search: "", tag: "", needsMe: false, mentions: false };

function task(id: string, name = id): TaskWithCoworker {
  return { id, name, columnId: "todo" } as unknown as TaskWithCoworker;
}

function boardOf(items: TaskWithCoworker[]): TasksBoardDataState {
  return {
    snapshot: items,
    items,
    columnCursorById: NO_MORE_PAGES,
    columnHiddenById: NO_HIDDEN,
    loadedBoardColumnByTaskId: new Map(),
    pendingArchiveIdsByColumn: new Map(),
  };
}

function setup(initial: {
  tasks: TaskWithCoworker[];
  defaultViewMode?: TasksViewMode;
  archivedTaskIds?: ReadonlySet<string>;
  pendingMoves?: Map<string, PendingMove>;
  columnNextCursors?: Record<KanbanColumnId, string | null>;
  columnHiddenCounts?: Record<KanbanColumnId, number>;
  filters?: typeof NO_FILTERS & { sort?: TasksSort };
}) {
  const callbacks = {
    resetBoard: vi.fn(),
    mergeBoard: vi.fn(),
    resetListCursor: vi.fn(),
    clearLoadingColumns: vi.fn(),
    stopListLoadingMore: vi.fn(),
  };
  const refs = {
    pendingMoveByTaskIdRef: { current: initial.pendingMoves ?? new Map() },
    itemsRef: { current: [] as TaskWithCoworker[] },
    listCursorRef: { current: "stale" as string | null },
    isLoadingListMoreRef: { current: true },
    loadingColumnIdsRef: { current: new Set<KanbanColumnId>() },
  };
  const archivedTaskIds = initial.archivedTaskIds ?? new Set<string>();
  const build = ({
    initialListNextCursor = "cursor-1",
    ...props
  }: {
    tasks: TaskWithCoworker[];
    defaultViewMode: TasksViewMode | undefined;
    initialListNextCursor?: string | null;
  }) => ({
    ...props,
    columns: COLUMNS,
    initialFilters: initial.filters ?? NO_FILTERS,
    initialColumnNextCursorById: initial.columnNextCursors ?? NO_MORE_PAGES,
    initialColumnHiddenCountById: initial.columnHiddenCounts ?? NO_HIDDEN,
    initialListNextCursor,
    archivedTaskIds,
    ...refs,
    ...callbacks,
  });
  const initialProps: Parameters<typeof build>[0] = {
    tasks: initial.tasks,
    defaultViewMode: initial.defaultViewMode,
  };
  const hook = renderHook((props) => useTasksBoardServerSync(build(props)), {
    initialProps,
  });
  const lastMerge = (prev: TasksBoardDataState) => {
    const updater = callbacks.mergeBoard.mock.calls.at(-1)?.[0] as (
      prev: TasksBoardDataState,
    ) => TasksBoardDataState;
    return updater(prev);
  };
  return { ...hook, callbacks, refs, lastMerge };
}

describe("useTasksBoardServerSync", () => {
  it("resets the board from the server snapshot only when the default view mode changes", () => {
    const first = [task("a")];
    const second = [task("b")];
    const { rerender, callbacks, refs } = setup({
      tasks: first,
      defaultViewMode: "board",
      pendingMoves: new Map([["a", { version: 1, fromColumn: "todo" }]]),
    });
    expect(callbacks.resetBoard).not.toHaveBeenCalled();
    expect(refs.pendingMoveByTaskIdRef.current.size).toBe(1);

    rerender({ tasks: second, defaultViewMode: "list" });

    expect(callbacks.resetBoard).toHaveBeenCalledTimes(1);
    expect(callbacks.resetBoard).toHaveBeenCalledWith(
      expect.objectContaining({ snapshot: second, items: second }),
    );
    expect(refs.pendingMoveByTaskIdRef.current.size).toBe(0);
    expect(refs.itemsRef.current).toBe(second);
    expect(callbacks.resetListCursor).toHaveBeenLastCalledWith("cursor-1");
    expect(refs.listCursorRef.current).toBe("cursor-1");
    expect(callbacks.clearLoadingColumns).toHaveBeenCalled();
    expect(callbacks.stopListLoadingMore).toHaveBeenCalled();
    expect(refs.isLoadingListMoreRef.current).toBe(false);
  });

  it("clears the loading flags when the view switches back to the board", () => {
    const { rerender, callbacks, refs } = setup({
      tasks: [task("a")],
      defaultViewMode: "list",
    });
    callbacks.clearLoadingColumns.mockClear();
    callbacks.stopListLoadingMore.mockClear();
    refs.isLoadingListMoreRef.current = true;

    // The board merge leaves loading flags alone, so only the view switch clears them.
    rerender({ tasks: [task("a")], defaultViewMode: "board" });

    expect(callbacks.clearLoadingColumns).toHaveBeenCalledTimes(1);
    expect(callbacks.stopListLoadingMore).toHaveBeenCalledTimes(1);
    expect(refs.isLoadingListMoreRef.current).toBe(false);
  });

  it("keeps a pending-move task and drops archived and settled local-only tasks on a new board snapshot", () => {
    const server = [task("srv"), task("moving", "server copy")];
    const local = [
      task("srv"),
      task("moving", "optimistic copy"),
      task("pendingOnly"),
      task("archived"),
      task("gone"),
    ];
    const { lastMerge } = setup({
      tasks: server,
      defaultViewMode: "board",
      archivedTaskIds: new Set(["archived"]),
      pendingMoves: new Map([
        ["moving", { version: 1, fromColumn: "todo" }],
        ["pendingOnly", { version: 1, fromColumn: "todo" }],
      ]),
    });

    const next = lastMerge(boardOf(local));

    expect(next.snapshot).toBe(server);
    expect(next.items.map((item) => [item.id, item.name])).toEqual([
      ["srv", "srv"],
      ["moving", "optimistic copy"],
      ["pendingOnly", "pendingOnly"],
    ]);
  });

  it("keeps a pending loaded task and its source-column cursor through a refresh", () => {
    const first = [task("first-page")];
    const moved = {
      ...task("loaded-task"),
      columnId: "done",
    } satisfies TaskWithCoworker;
    const fresh = [task("first-page", "Updated")];
    const { rerender, callbacks, refs, lastMerge } = setup({
      tasks: first,
      defaultViewMode: "board",
      columnNextCursors: { ...NO_MORE_PAGES, todo: "fresh-first-page" },
      columnHiddenCounts: { ...NO_HIDDEN, todo: 2 },
    });
    const previous: TasksBoardDataState = {
      ...boardOf(first),
      items: [...first, moved],
      columnCursorById: { ...NO_MORE_PAGES, todo: "after-loaded-page" },
      columnHiddenById: { ...NO_HIDDEN, todo: 1 },
      loadedBoardColumnByTaskId: new Map([[moved.id, "todo"]]),
    };

    refs.pendingMoveByTaskIdRef.current.set(moved.id, {
      version: 1,
      fromColumn: "todo",
    });
    rerender({ tasks: fresh, defaultViewMode: "board" });
    expect(callbacks.resetBoard).not.toHaveBeenCalled();
    expect(refs.pendingMoveByTaskIdRef.current.has(moved.id)).toBe(true);

    refs.pendingMoveByTaskIdRef.current.delete(moved.id);
    const merged = lastMerge(previous);
    expect(merged.items).toEqual([...fresh, moved]);
    expect(merged.columnCursorById.todo).toBe("after-loaded-page");
    expect(merged.columnHiddenById.todo).toBe(1);

    rerender({ tasks: [...fresh], defaultViewMode: "board" });
    const settled = lastMerge(merged);
    expect(settled.items).toEqual(fresh);
    expect(settled.columnCursorById.todo).toBe("fresh-first-page");
    expect(settled.columnHiddenById.todo).toBe(2);
  });

  it("keeps an advanced list cursor until a new server snapshot arrives", () => {
    const server = [task("first-page")];
    const { rerender, callbacks, refs, lastMerge } = setup({
      tasks: server,
      defaultViewMode: "list",
    });

    refs.listCursorRef.current = "after-loaded-page";
    refs.isLoadingListMoreRef.current = true;
    rerender({ tasks: server, defaultViewMode: "list" });

    expect(callbacks.mergeBoard).toHaveBeenCalledTimes(1);
    expect(callbacks.resetListCursor).toHaveBeenCalledTimes(1);
    expect(callbacks.clearLoadingColumns).toHaveBeenCalledTimes(1);
    expect(callbacks.stopListLoadingMore).toHaveBeenCalledTimes(1);
    expect(refs.listCursorRef.current).toBe("after-loaded-page");
    expect(refs.isLoadingListMoreRef.current).toBe(true);

    const fresh = [task("updated-first-page")];
    rerender({
      tasks: fresh,
      defaultViewMode: "list",
      initialListNextCursor: "fresh-first-page",
    });

    expect(callbacks.resetBoard).not.toHaveBeenCalled();
    expect(callbacks.mergeBoard).toHaveBeenCalledTimes(2);
    expect(callbacks.resetListCursor).toHaveBeenLastCalledWith(
      "fresh-first-page",
    );
    expect(callbacks.clearLoadingColumns).toHaveBeenCalledTimes(2);
    expect(callbacks.stopListLoadingMore).toHaveBeenCalledTimes(2);
    expect(refs.listCursorRef.current).toBe("fresh-first-page");
    expect(refs.isLoadingListMoreRef.current).toBe(false);
    expect(lastMerge(boardOf([...server, task("loaded-task")])).items).toEqual(
      fresh,
    );
  });

  it("drops a first-page task the refresh no longer returns from a column with more pages", () => {
    const first = [task("ready-1"), task("started-by-agent")];
    const fresh = [task("ready-1")];
    const loaded = {
      ...task("loaded-page-2"),
      columnId: "done",
    } as TaskWithCoworker;
    const { rerender, lastMerge } = setup({
      tasks: first,
      defaultViewMode: "board",
      columnNextCursors: {
        ...NO_MORE_PAGES,
        todo: "fresh-first-page",
        done: "fresh-done-page",
      },
      columnHiddenCounts: { ...NO_HIDDEN, todo: 3, done: 3 },
    });
    const previous: TasksBoardDataState = {
      ...boardOf(first),
      items: [...first, loaded],
      columnCursorById: { ...NO_MORE_PAGES, done: "after-loaded-page" },
      loadedBoardColumnByTaskId: new Map([[loaded.id, "done"]]),
    };

    rerender({ tasks: fresh, defaultViewMode: "board" });
    const merged = lastMerge(previous);

    expect(merged.items.map((item) => item.id)).toEqual([
      "ready-1",
      "loaded-page-2",
    ]);
    expect(merged.loadedBoardColumnByTaskId).toEqual(
      new Map([[loaded.id, "done"]]),
    );
  });

  it("drops a deleted card that sorted inside the refreshed first page, with its Load more entry", () => {
    const at = (minute: number) =>
      `2026-03-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
    const card = (id: string, minute: number) =>
      ({ ...task(id), updatedAt: at(minute) }) as TaskWithCoworker;
    const first = [card("top", 10), card("deleted", 8), card("last", 6)];
    const loaded = card("loaded-page-2", 2);
    const fresh = [card("top", 10), card("last", 6)];
    const previous: TasksBoardDataState = {
      ...boardOf(first),
      items: [...first, loaded],
      columnCursorById: { ...NO_MORE_PAGES, todo: "after-loaded-page" },
      loadedBoardColumnByTaskId: new Map([
        [loaded.id, "todo"],
        ["deleted", "todo"],
      ]),
    };
    const run = (sort: TasksSort | undefined) => {
      const { rerender, lastMerge } = setup({
        tasks: first,
        defaultViewMode: "board",
        columnNextCursors: { ...NO_MORE_PAGES, todo: "fresh-first-page" },
        columnHiddenCounts: { ...NO_HIDDEN, todo: 3 },
        filters: { ...NO_FILTERS, sort },
      });
      rerender({ tasks: fresh, defaultViewMode: "board" });
      return lastMerge(previous);
    };

    const merged = run(undefined);
    expect(merged.items.map((item) => item.id)).toEqual([
      "top",
      "last",
      "loaded-page-2",
    ]);
    expect(merged.loadedBoardColumnByTaskId).toEqual(
      new Map([[loaded.id, "todo"]]),
    );

    // A priority change can move a card still in the column past page 1.
    expect(run("priority").items.map((item) => item.id)).toEqual([
      "top",
      "last",
      "deleted",
      "loaded-page-2",
    ]);
  });

  it("keeps a card a Load more brought since the last snapshot, then forgets it", () => {
    const at = (minute: number) =>
      `2026-03-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
    const card = (id: string, minute: number) =>
      ({ ...task(id), updatedAt: at(minute) }) as TaskWithCoworker;
    const first = [card("top", 10), card("last", 6)];
    // Updated after the refresh read page 1; a Load more brought the new copy.
    const loaded = card("updated-then-loaded", 8);
    const previous: TasksBoardDataState = {
      ...boardOf(first),
      items: [...first, loaded],
      columnCursorById: { ...NO_MORE_PAGES, todo: "after-loaded-page" },
      loadedBoardColumnByTaskId: new Map([[loaded.id, "todo"]]),
      loadedSinceRefreshIds: new Set([loaded.id]),
    };
    const { rerender, lastMerge } = setup({
      tasks: first,
      defaultViewMode: "board",
      columnNextCursors: { ...NO_MORE_PAGES, todo: "fresh-first-page" },
      columnHiddenCounts: { ...NO_HIDDEN, todo: 3 },
    });
    rerender({ tasks: [...first], defaultViewMode: "board" });

    const merged = lastMerge(previous);
    expect(merged.items.map((item) => item.id)).toEqual([
      "top",
      "last",
      "updated-then-loaded",
    ]);
    expect(merged.loadedSinceRefreshIds).toBeUndefined();
  });
});
