"use client";

import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { rereadTasksColumn } from "@/app/tasks/actions";
import type {
  KanbanColumnId,
  PendingMove,
  TasksBoardDataState,
  TaskWithCoworker,
} from "@/app/tasks/types/task-board";
import {
  applyBoardCardReread,
  findDoubtfulBoardCards,
} from "@/app/tasks/utils/board-card-reread";
import { compareTasks, effectiveTasksSort } from "@/app/tasks/utils/task-sort";
import type { TasksFilters } from "@/app/tasks/utils/tasks-filters";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";

/** Core takes at most this many ids in one list read. */
const REREAD_LIMIT = 50;

export type TaskEventListeners = Set<(taskId: string) => void>;

interface UseBoardCardRereadOptions {
  boardData: TasksBoardDataState;
  setBoardData: Dispatch<SetStateAction<TasksBoardDataState>>;
  /**
   * The board keeps cards it loaded across refreshes: a board view, in sync
   * with the route, under no filter that a card can leave without a trace.
   */
  enabled: boolean;
  routeFilters: TasksFilters;
  archivedTaskIds: ReadonlySet<string>;
  pendingMoveByTaskIdRef: RefObject<Map<string, PendingMove>>;
  pagingContextRef: RefObject<unknown>;
  taskEventListeners?: TaskEventListeners;
}

/**
 * Reads a loaded card again when the board cannot tell from a refresh whether
 * it is still in its column: after a refresh that leaves it in doubt, or when
 * a realtime event names it. Nothing is read while no card is in doubt.
 */
export function useBoardCardReread({
  boardData,
  setBoardData,
  enabled,
  routeFilters,
  archivedTaskIds,
  pendingMoveByTaskIdRef,
  pagingContextRef,
  taskEventListeners,
}: UseBoardCardRereadOptions): void {
  const boardDataRef = useLatestRef(boardData);
  const routeFiltersRef = useLatestRef(routeFilters);
  const archivedTaskIdsRef = useLatestRef(archivedTaskIds);
  const enabledRef = useLatestRef(enabled);
  // The newest read of each card; an older answer must not undo it.
  const latestReadByTaskId = useRef(new Map<string, number>());
  const readCount = useRef(0);
  const rereadCopies = useRef(new WeakSet<TaskWithCoworker>());

  const skipIds = useCallback(
    (id: string) =>
      archivedTaskIdsRef.current.has(id) ||
      pendingMoveByTaskIdRef.current.has(id),
    [archivedTaskIdsRef, pendingMoveByTaskIdRef],
  );

  const readBatch = useCallback(
    (columnId: KanbanColumnId, ids: readonly string[]) => {
      const read = ++readCount.current;
      for (const id of ids) latestReadByTaskId.current.set(id, read);
      const context = pagingContextRef.current;
      const filters = routeFiltersRef.current;
      // The cards as asked about: a card changed here since (a drag there and
      // back) is newer than the answer.
      const askedCards = new Map(
        boardDataRef.current.items
          .filter((task) => ids.includes(task.id))
          .map((task) => [task.id, task]),
      );

      void rereadTasksColumn({
        columnId,
        ids: [...ids],
        ...filters,
        // Same order as the board's pages.
        sort: effectiveTasksSort(filters.sort, "board"),
      })
        .then((result) => {
          if (pagingContextRef.current !== context) return;
          const newest = ids.filter(
            (id) => latestReadByTaskId.current.get(id) === read,
          );
          for (const task of result.tasks) rereadCopies.current.add(task);
          setBoardData((prev) =>
            applyBoardCardReread(prev, {
              columnId,
              ids: newest,
              tasks: result.tasks,
              skipIds,
              askedCards,
              rereadCopies: rereadCopies.current,
            }),
          );
        })
        // The card stays as it was; the next refresh or event asks again.
        .catch(() => undefined)
        .finally(() => {
          for (const id of ids) {
            if (latestReadByTaskId.current.get(id) === read) {
              latestReadByTaskId.current.delete(id);
            }
          }
        });
    },
    [boardDataRef, pagingContextRef, routeFiltersRef, setBoardData, skipIds],
  );

  // Core takes REREAD_LIMIT ids per read, so a longer list goes in batches.
  const reread = useCallback(
    (columnId: KanbanColumnId, taskIds: readonly string[]) => {
      for (let start = 0; start < taskIds.length; start += REREAD_LIMIT) {
        readBatch(columnId, taskIds.slice(start, start + REREAD_LIMIT));
      }
    },
    [readBatch],
  );

  const checkedSnapshotRef = useRef<TasksBoardDataState["snapshot"] | null>(
    null,
  );
  const { snapshot } = boardData;
  useEffect(() => {
    if (!enabled || checkedSnapshotRef.current === snapshot) return;
    checkedSnapshotRef.current = snapshot;
    const doubtful = findDoubtfulBoardCards({
      board: boardDataRef.current,
      compare: compareTasks(
        effectiveTasksSort(routeFiltersRef.current.sort, "board"),
      ),
      skipIds,
    });
    for (const [columnId, ids] of doubtful) reread(columnId, ids);
  }, [boardDataRef, enabled, reread, routeFiltersRef, skipIds, snapshot]);

  useEffect(() => {
    if (!taskEventListeners) return;
    // A loaded card past the first page: a refresh will not show its change.
    const listener = (taskId: string) => {
      if (!enabledRef.current) return;
      const board = boardDataRef.current;
      if (
        !board.loadedBoardColumnByTaskId.has(taskId) ||
        board.snapshot.some((task) => task.id === taskId) ||
        skipIds(taskId)
      ) {
        return;
      }
      const task = board.items.find((item) => item.id === taskId);
      if (task) reread(task.columnId, [taskId]);
    };
    taskEventListeners.add(listener);
    return () => {
      taskEventListeners.delete(listener);
    };
  }, [boardDataRef, enabledRef, reread, skipIds, taskEventListeners]);
}
