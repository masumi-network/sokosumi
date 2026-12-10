"use client";

import { type RefObject, useEffectEvent, useLayoutEffect, useRef } from "react";
import type {
  KanbanColumnDefinition,
  KanbanColumnId,
  PendingMove,
  TasksBoardDataState,
  TaskWithCoworker,
} from "@/app/tasks/types/task-board";
import { isTaskArchivePending } from "@/app/tasks/utils/archived-task-ids";
import { mergeTasksOnServerRefresh } from "@/app/tasks/utils/merge-tasks-on-server-refresh";
import { buildInitialColumnCursorById } from "@/app/tasks/utils/task-pages";
import { compareTasks, effectiveTasksSort } from "@/app/tasks/utils/task-sort";
import type { TasksFilters } from "@/app/tasks/utils/tasks-filters";
import type { TasksViewMode } from "@/lib/ui-preferences/tasks-view-mode";

interface UseTasksBoardServerSyncOptions {
  tasks: TaskWithCoworker[];
  columns: KanbanColumnDefinition[];
  defaultViewMode: TasksViewMode | undefined;
  initialFilters: Pick<
    TasksFilters,
    "search" | "tag" | "needsMe" | "mentions" | "sort"
  >;
  initialColumnNextCursorById: Record<KanbanColumnId, string | null>;
  initialColumnHiddenCountById: Record<KanbanColumnId, number>;
  initialListNextCursor: string | null;
  archivedTaskIds: ReadonlySet<string>;
  pendingMoveByTaskIdRef: RefObject<Map<string, PendingMove>>;
  itemsRef: RefObject<TaskWithCoworker[]>;
  listCursorRef: RefObject<string | null>;
  isLoadingListMoreRef: RefObject<boolean>;
  loadingColumnIdsRef: RefObject<ReadonlySet<KanbanColumnId>>;
  resetBoard: (board: TasksBoardDataState) => void;
  mergeBoard: (
    merge: (prev: TasksBoardDataState) => TasksBoardDataState,
  ) => void;
  resetListCursor: (cursor: string | null) => void;
  clearLoadingColumns: () => void;
  stopListLoadingMore: () => void;
}

/**
 * Re-seeds the Tasks board from the server snapshot before paint: a changed
 * default view mode replaces the whole board, and every new snapshot (or
 * archive change) merges into it.
 */
export function useTasksBoardServerSync({
  tasks,
  columns,
  defaultViewMode,
  initialFilters,
  initialColumnNextCursorById,
  initialColumnHiddenCountById,
  initialListNextCursor,
  archivedTaskIds,
  pendingMoveByTaskIdRef,
  itemsRef,
  listCursorRef,
  isLoadingListMoreRef,
  loadingColumnIdsRef,
  resetBoard: onResetBoard,
  mergeBoard: onMergeBoard,
  resetListCursor: onResetListCursor,
  clearLoadingColumns: onClearLoadingColumns,
  stopListLoadingMore: onStopListLoadingMore,
}: UseTasksBoardServerSyncOptions): void {
  const resetBoard = useEffectEvent(onResetBoard);
  const mergeBoard = useEffectEvent(onMergeBoard);
  const resetListCursor = useEffectEvent(onResetListCursor);
  const clearLoadingColumns = useEffectEvent(onClearLoadingColumns);
  const stopListLoadingMore = useEffectEvent(onStopListLoadingMore);
  const previousDefaultViewModeRef = useRef(defaultViewMode);

  useLayoutEffect(() => {
    if (previousDefaultViewModeRef.current === defaultViewMode) {
      return;
    }

    previousDefaultViewModeRef.current = defaultViewMode;
    pendingMoveByTaskIdRef.current.clear();

    itemsRef.current = tasks;
    resetBoard({
      snapshot: tasks,
      items: tasks,
      columnCursorById: buildInitialColumnCursorById(
        columns,
        initialColumnNextCursorById,
      ),
      columnHiddenById: initialColumnHiddenCountById,
      loadedBoardColumnByTaskId: new Map(),
      pendingArchiveIdsByColumn: new Map(),
    });
    resetListCursor(initialListNextCursor);
    listCursorRef.current = initialListNextCursor;
    clearLoadingColumns();
    stopListLoadingMore();
    isLoadingListMoreRef.current = false;
  }, [
    columns,
    defaultViewMode,
    initialColumnHiddenCountById,
    initialColumnNextCursorById,
    initialListNextCursor,
    isLoadingListMoreRef,
    itemsRef,
    listCursorRef,
    pendingMoveByTaskIdRef,
    tasks,
  ]);

  // Before paint: the commit that brings new rows also drops a pending row,
  // and the board must not show a frame without either.
  useLayoutEffect(() => {
    const isListView = defaultViewMode === "list";
    const keepLocalOnlyTasks =
      !isListView &&
      !initialFilters.search &&
      !initialFilters.tag &&
      !initialFilters.needsMe &&
      !initialFilters.mentions;
    const serverTasks = tasks.filter((task) => !archivedTaskIds.has(task.id));
    const serverTaskIds = new Set(serverTasks.map((task) => task.id));
    const pendingMoves = new Map(pendingMoveByTaskIdRef.current);
    const pendingMoveTaskIds = new Set(pendingMoves.keys());
    const loadingColumnIds = new Set(loadingColumnIdsRef.current);
    // createdAt never changes and updatedAt only grows, so under these orders
    // a card still in its column can only move up. A priority or due day
    // change can move it down past the first page.
    const boardSort = effectiveTasksSort(initialFilters.sort, "board");
    const compareFirstPages =
      boardSort === "createdAt" || boardSort === "updatedAt"
        ? compareTasks(boardSort)
        : undefined;

    mergeBoard((prev) => {
      const isNewSnapshot = prev.snapshot !== tasks;
      const nextColumnCursorById = buildInitialColumnCursorById(
        columns,
        initialColumnNextCursorById,
      );
      const completeColumnIds =
        !isListView && isNewSnapshot
          ? new Set(
              columns
                .filter((column) => nextColumnCursorById[column.id] === null)
                .map((column) => column.id),
            )
          : undefined;
      const next = mergeTasksOnServerRefresh({
        prev: prev.items.filter((task) => !archivedTaskIds.has(task.id)),
        serverTasks,
        pendingMoveTaskIds,
        // List is a single updatedAt stream: keep load-more rows across
        // router.refresh() and listCursor goes stale vs the new first page.
        // A missing Task on a tagged board may have lost its tag, and under
        // Needs me it may no longer wait for a person. Under Mentions the
        // reader may have answered.
        keepLocalOnlyTasks,
        loadedBoardColumnByTaskId: prev.loadedBoardColumnByTaskId,
        loadingColumnIds,
        completeColumnIds,
        // Only a fresh read: a Load more after this snapshot can hold a card
        // whose newer key sorts inside a first page that predates it.
        compareBoardTasks: isNewSnapshot ? compareFirstPages : undefined,
        loadedSinceRefreshIds: prev.loadedSinceRefreshIds,
      });
      // A new snapshot starts the next window; a re-merge of the same one
      // keeps it.
      const loadedSinceRefreshIds = isNewSnapshot
        ? undefined
        : prev.loadedSinceRefreshIds;

      if (isListView) {
        return {
          snapshot: tasks,
          items: next,
          columnCursorById: nextColumnCursorById,
          columnHiddenById: initialColumnHiddenCountById,
          loadedBoardColumnByTaskId: new Map(),
          loadedSinceRefreshIds,
          pendingArchiveIdsByColumn: new Map(),
        };
      }

      const localOnlyCountByColumn = new Map<KanbanColumnId, number>();
      for (const task of next) {
        if (serverTaskIds.has(task.id)) continue;
        const columnId =
          pendingMoves.get(task.id)?.fromColumn ??
          prev.loadedBoardColumnByTaskId.get(task.id) ??
          task.columnId;
        localOnlyCountByColumn.set(
          columnId,
          (localOnlyCountByColumn.get(columnId) ?? 0) + 1,
        );
      }

      // On filtered boards where keepLocalOnlyTasks is false, archive membership
      // cannot tell whether a missing non-archived row still matches the filter
      // or lost its tag, so dropping it requires resyncing that column's cursor
      // instead of stranding the row behind a hidden Load more button.
      const droppedNonArchivedColumns = new Set<KanbanColumnId>();
      if (!keepLocalOnlyTasks) {
        for (const task of prev.items) {
          if (archivedTaskIds.has(task.id) || serverTaskIds.has(task.id))
            continue;
          droppedNonArchivedColumns.add(
            pendingMoves.get(task.id)?.fromColumn ??
              prev.loadedBoardColumnByTaskId.get(task.id) ??
              task.columnId,
          );
        }
      }

      // Pin a column's cursor while a loaded row's background DELETE is still
      // pending, or when re-merging the same kept snapshot after settle (e.g.
      // Activity reveal); once a new server snapshot arrives after settle (or
      // the archive fails and unmarks), stop pinning so the fresh server read
      // supplies the current cursor.
      const shouldPinArchivedTask = (id: string) =>
        archivedTaskIds.has(id) && (isTaskArchivePending(id) || !isNewSnapshot);
      const nextPendingArchiveIdsByColumn = new Map<
        KanbanColumnId,
        readonly string[]
      >();
      for (const [columnId, ids] of prev.pendingArchiveIdsByColumn) {
        if (droppedNonArchivedColumns.has(columnId)) continue;
        const stillPendingIds = ids.filter(shouldPinArchivedTask);
        if (stillPendingIds.length > 0) {
          nextPendingArchiveIdsByColumn.set(columnId, stillPendingIds);
        }
      }

      for (const task of prev.items) {
        if (!shouldPinArchivedTask(task.id)) continue;
        const loadedColumn = prev.loadedBoardColumnByTaskId.get(task.id);
        if (!loadedColumn || droppedNonArchivedColumns.has(loadedColumn)) {
          continue;
        }
        const existing = nextPendingArchiveIdsByColumn.get(loadedColumn);
        if (!existing) {
          nextPendingArchiveIdsByColumn.set(loadedColumn, [task.id]);
        } else if (!existing.includes(task.id)) {
          nextPendingArchiveIdsByColumn.set(loadedColumn, [
            ...existing,
            task.id,
          ]);
        }
      }

      const nextColumnHiddenById = { ...initialColumnHiddenCountById };
      for (const column of columns) {
        const columnId = column.id;
        if (nextColumnCursorById[columnId] === null) {
          nextPendingArchiveIdsByColumn.delete(columnId);
          continue;
        }
        const retainedCount = localOnlyCountByColumn.get(columnId) ?? 0;
        const reportedOverflow = initialColumnHiddenCountById[columnId] ?? 0;
        const preserveForPendingArchive =
          nextPendingArchiveIdsByColumn.has(columnId);
        if (preserveForPendingArchive) {
          nextColumnCursorById[columnId] = prev.columnCursorById[columnId];
          nextColumnHiddenById[columnId] = prev.columnHiddenById[columnId];
          continue;
        }
        if (retainedCount > 0) {
          if (
            prev.columnCursorById[columnId] !== null ||
            retainedCount >= reportedOverflow
          ) {
            nextColumnCursorById[columnId] = prev.columnCursorById[columnId];
          }
          nextColumnHiddenById[columnId] = Math.max(
            0,
            reportedOverflow - retainedCount,
          );
        }
      }

      const remainingLoadedBoardColumnByTaskId = new Map<
        string,
        KanbanColumnId
      >();
      for (const task of next) {
        if (serverTaskIds.has(task.id)) continue;
        const loadedColumn = prev.loadedBoardColumnByTaskId.get(task.id);
        if (loadedColumn) {
          remainingLoadedBoardColumnByTaskId.set(task.id, loadedColumn);
        }
      }

      return {
        snapshot: tasks,
        items: next,
        columnCursorById: nextColumnCursorById,
        columnHiddenById: nextColumnHiddenById,
        loadedBoardColumnByTaskId: remainingLoadedBoardColumnByTaskId,
        loadedSinceRefreshIds,
        pendingArchiveIdsByColumn: nextPendingArchiveIdsByColumn,
      };
    });

    resetListCursor(initialListNextCursor);
    listCursorRef.current = initialListNextCursor;
    if (isListView) {
      clearLoadingColumns();
      stopListLoadingMore();
      isLoadingListMoreRef.current = false;
    }
  }, [
    archivedTaskIds,
    columns,
    defaultViewMode,
    initialColumnHiddenCountById,
    initialColumnNextCursorById,
    initialFilters.mentions,
    initialFilters.needsMe,
    initialFilters.search,
    initialFilters.sort,
    initialFilters.tag,
    initialListNextCursor,
    isLoadingListMoreRef,
    listCursorRef,
    loadingColumnIdsRef,
    pendingMoveByTaskIdRef,
    tasks,
  ]);
}
