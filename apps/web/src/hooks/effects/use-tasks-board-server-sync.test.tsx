import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  KanbanColumnDefinition,
  KanbanColumnId,
  PendingMove,
  TasksBoardDataState,
  TaskWithCoworker,
} from "@/app/tasks/types/task-board";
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
  };
  const build = (props: {
    tasks: TaskWithCoworker[];
    defaultViewMode: TasksViewMode | undefined;
  }) => ({
    ...props,
    columns: COLUMNS,
    initialFilters: NO_FILTERS,
    initialColumnNextCursorById: NO_MORE_PAGES,
    initialColumnHiddenCountById: NO_HIDDEN,
    initialListNextCursor: "cursor-1",
    archivedTaskIds: initial.archivedTaskIds ?? new Set<string>(),
    ...refs,
    ...callbacks,
  });
  const hook = renderHook((props) => useTasksBoardServerSync(build(props)), {
    initialProps: {
      tasks: initial.tasks,
      defaultViewMode: initial.defaultViewMode,
    },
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

  it("list view drops load-more rows and clears loading flags", () => {
    const server = [task("a")];
    const { lastMerge, callbacks, refs } = setup({
      tasks: server,
      defaultViewMode: "list",
    });

    const next = lastMerge(boardOf([task("a"), task("loadedMore")]));

    expect(next.items.map((item) => item.id)).toEqual(["a"]);
    expect(callbacks.clearLoadingColumns).toHaveBeenCalled();
    expect(callbacks.stopListLoadingMore).toHaveBeenCalled();
    expect(refs.isLoadingListMoreRef.current).toBe(false);
    expect(refs.listCursorRef.current).toBe("cursor-1");
  });
});
