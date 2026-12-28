"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { loadMoreTasksColumn, loadMoreTasksList } from "@/app/tasks/actions";
import {
  KANBAN_COLUMNS,
  type KanbanColumnId,
  type PendingMove,
  type TasksBoardDataState,
  type TaskWithCoworker,
} from "@/app/tasks/types/task-board";
import {
  getArchivedTaskIds,
  subscribeArchivedTaskIds,
} from "@/app/tasks/utils/archived-task-ids";
import { buildPendingTask } from "@/app/tasks/utils/pending-created-task";
import {
  appendUniqueTasks,
  buildInitialColumnCursorById,
} from "@/app/tasks/utils/task-pages";
import { effectiveTasksSort } from "@/app/tasks/utils/task-sort";
import {
  getTasksFiltersFromSearchParams,
  getTasksFiltersResetKey,
  normalizeTaskSearch,
  type TasksFilters,
} from "@/app/tasks/utils/tasks-filters";
import {
  type TaskEventListeners,
  useBoardCardReread,
} from "@/hooks/effects/use-board-card-reread";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { usePendingCreatedTasks } from "@/hooks/effects/use-pending-created-tasks";
import { useRefreshWhenShown } from "@/hooks/effects/use-refresh-when-shown";
import { useTasksBoardAlive } from "@/hooks/effects/use-tasks-board-alive";
import { useTasksBoardServerSync } from "@/hooks/effects/use-tasks-board-server-sync";
import type { TaskEventData } from "@/lib/ably/schema";
import {
  serializeTasksDensityCookie,
  type TasksDensity,
} from "@/lib/ui-preferences/tasks-density";
import {
  serializeTasksViewModeCookie,
  type TasksViewMode,
} from "@/lib/ui-preferences/tasks-view-mode";
import { previewSearchHits } from "@/lib/utils/page-search";
import { useTasksSearchParams } from "./tasks-search-params";
import type { TasksViewProps } from "./tasks-view";
import { useTasksBoardDrag } from "./use-tasks-board-drag";

const EMPTY_ARCHIVED_TASK_IDS: ReadonlySet<string> = new Set();

function getServerArchivedTaskIds(): ReadonlySet<string> {
  return EMPTY_ARCHIVED_TASK_IDS;
}

function withoutPendingArchiveColumn(
  prev: ReadonlyMap<KanbanColumnId, readonly string[]>,
  columnId: KanbanColumnId,
): ReadonlyMap<KanbanColumnId, readonly string[]> {
  if (!prev.has(columnId)) {
    return prev;
  }
  const next = new Map(prev);
  next.delete(columnId);
  return next;
}

const hydrationStore = (() => {
  let isHydrated = false;
  const listeners = new Set<() => void>();

  function notify() {
    listeners.forEach((listener) => listener());
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (!isHydrated && typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        if (isHydrated) return;
        isHydrated = true;
        notify();
      });
    }
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot() {
    return isHydrated;
  }

  function getServerSnapshot() {
    return false;
  }

  return { subscribe, getSnapshot, getServerSnapshot };
})();

export function useTasksViewShell({
  coworkerOptions,
  projectOptions,
  activeOrganizationId,
  initialFilters,
  defaultViewMode,
  defaultDensity,
}: Pick<
  TasksViewProps,
  | "coworkerOptions"
  | "projectOptions"
  | "activeOrganizationId"
  | "initialFilters"
  | "defaultViewMode"
  | "defaultDensity"
>) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useTasksSearchParams();
  const routeFilters = useMemo(
    () =>
      getTasksFiltersFromSearchParams(
        searchParams,
        activeOrganizationId,
        coworkerOptions,
        projectOptions,
      ),
    [activeOrganizationId, coworkerOptions, projectOptions, searchParams],
  );
  const [viewMode, setViewMode] = useState<TasksViewMode>(
    defaultViewMode ?? "board",
  );
  const [previousDefaultViewMode, setPreviousDefaultViewMode] =
    useState(defaultViewMode);
  if (previousDefaultViewMode !== defaultViewMode) {
    setPreviousDefaultViewMode(defaultViewMode);
    setViewMode(defaultViewMode ?? "board");
  }
  const [density, setDensity] = useState<TasksDensity>(
    defaultDensity ?? "normal",
  );
  const refreshRoute = useRefreshWhenShown(() => router.refresh());

  const serverTasksFiltersResetKey = useMemo(
    () => getTasksFiltersResetKey(initialFilters, activeOrganizationId),
    [activeOrganizationId, initialFilters],
  );
  const routeTasksFiltersResetKey = useMemo(
    () => getTasksFiltersResetKey(routeFilters, activeOrganizationId),
    [activeOrganizationId, routeFilters],
  );
  const defaultProjectId = routeFilters.projectId;
  const isTaskPaginationInSync =
    routeTasksFiltersResetKey === serverTasksFiltersResetKey;

  const handleEventUpdate = (_data: TaskEventData) => {
    refreshRoute();
  };

  const handleViewModeChange = (next: TasksViewMode) => {
    setViewMode(next);
    document.cookie = serializeTasksViewModeCookie(next);
    // A link's `?view=` held only that visit; once chosen here, the saved
    // view decides, so drop it or the refresh would read the old view.
    if (searchParams.has("view")) {
      const params = new URLSearchParams(searchParams.toString());
      params.delete("view");
      const nextQuery = params.toString();
      router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname);
      return;
    }
    router.refresh();
  };

  const handleDensityChange = (next: TasksDensity) => {
    setDensity(next);
    document.cookie = serializeTasksDensityCookie(next);
  };

  return {
    router,
    pathname,
    searchParams,
    routeFilters,
    viewMode,
    density,
    defaultProjectId,
    serverTasksFiltersResetKey,
    isTaskPaginationInSync,
    handleEventUpdate,
    handleViewModeChange,
    handleDensityChange,
  };
}

export interface TasksBoardModelProps
  extends Pick<
    TasksViewProps,
    | "tasks"
    | "listNextCursor"
    | "columnNextCursorById"
    | "columnHiddenCountById"
    | "columns"
    | "coworkerOptions"
    | "projectOptions"
    | "initialFilters"
    | "defaultViewMode"
    | "labels"
  > {
  routeFilters: TasksFilters;
  viewMode: TasksViewMode;
  serverTasksFiltersResetKey: string;
  isTaskPaginationInSync: boolean;
  /** Realtime Task events, so a loaded card past the first page is read again. */
  taskEventListeners?: TaskEventListeners;
}

export function useTasksBoardModel({
  tasks,
  listNextCursor: initialListNextCursor,
  columnNextCursorById: initialColumnNextCursorById,
  columnHiddenCountById: initialColumnHiddenCountById,
  columns = KANBAN_COLUMNS,
  coworkerOptions,
  projectOptions,
  initialFilters,
  defaultViewMode,
  labels,
  routeFilters,
  viewMode,
  serverTasksFiltersResetKey,
  isTaskPaginationInSync,
  taskEventListeners,
}: TasksBoardModelProps) {
  const tTasks = useTranslations("App.Tasks");
  const aliveRef = useTasksBoardAlive();
  const [boardData, setBoardData] = useState<TasksBoardDataState>(() => ({
    snapshot: tasks,
    items: tasks,
    columnCursorById: buildInitialColumnCursorById(
      columns,
      initialColumnNextCursorById,
    ),
    columnHiddenById: initialColumnHiddenCountById,
    loadedBoardColumnByTaskId: new Map(),
    pendingArchiveIdsByColumn: new Map(),
  }));
  const { items, columnCursorById, columnHiddenById } = boardData;
  const [listCursor, setListCursor] = useState<string | null>(
    initialListNextCursor,
  );
  const [isLoadingListMore, setIsLoadingListMore] = useState(false);
  const [loadingColumnIds, setLoadingColumnIds] = useState<Set<KanbanColumnId>>(
    () => new Set(),
  );
  const isMounted = useSyncExternalStore(
    hydrationStore.subscribe,
    hydrationStore.getSnapshot,
    hydrationStore.getServerSnapshot,
  );
  const archivedTaskIds = useSyncExternalStore(
    subscribeArchivedTaskIds,
    getArchivedTaskIds,
    getServerArchivedTaskIds,
  );
  const pendingMoveByTaskIdRef = useRef(new Map<string, PendingMove>());
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // Drag, merge and paging keep reading `items`: a pending row is display only.
  const itemsWithPending = usePendingCreatedTasks(
    items,
    useCallback(
      (input) => buildPendingTask(input, { coworkerOptions, projectOptions }),
      [coworkerOptions, projectOptions],
    ),
  );
  // A pending row has no confirmed tags. Core supplies the matching row on save.
  // Needs me shows only Tasks that wait for a person, and a new Task does not.
  // Mentions shows only Tasks with a mention, and a new Task has none.
  const filteredItems =
    routeFilters.search ||
    routeFilters.tag ||
    routeFilters.needsMe ||
    routeFilters.mentions
      ? items
      : itemsWithPending;
  // The field writes `q` at once; `initialFilters` holds the search the server
  // answered. Until they agree, narrow the loaded rows to what was typed.
  const [typedSearch] = useQueryState("q", { defaultValue: "" });
  const searchStale =
    normalizeTaskSearch(typedSearch) !== initialFilters.search;
  const shownItems = useMemo(
    () =>
      previewSearchHits(filteredItems, typedSearch, searchStale, (task) => ({
        primary: [task.name, task.identifier],
        secondary: [task.descriptionPlain, task.project?.name],
      })),
    [filteredItems, typedSearch, searchStale],
  );
  const columnCursorByIdRef = useRef(columnCursorById);
  columnCursorByIdRef.current = columnCursorById;
  // Every setListCursor / setIsLoadingListMore call writes these refs directly.
  const listCursorRef = useRef(listCursor);
  const isLoadingListMoreRef = useRef(isLoadingListMore);
  const loadingColumnIdsRef = useRef(loadingColumnIds);
  loadingColumnIdsRef.current = loadingColumnIds;

  useTasksBoardServerSync({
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
    resetBoard: (board) => setBoardData(board),
    mergeBoard: (merge) => setBoardData(merge),
    resetListCursor: (cursor) => setListCursor(cursor),
    clearLoadingColumns: () => setLoadingColumnIds(new Set()),
    stopListLoadingMore: () => setIsLoadingListMore(false),
  });

  const {
    activeDragRect,
    pendingBoardReopen,
    reopenComment,
    setReopenComment,
    isReopenPending,
    sensors,
    handleDragStart,
    handleDragCancel,
    handleDragEnd,
    handleBoardReopenOpenChange,
    handleBoardReopenConfirm,
    activeDragTask,
  } = useTasksBoardDrag({
    items,
    itemsRef,
    aliveRef,
    pendingMoveByTaskIdRef,
    setBoardData,
    labels,
    tTasks,
  });

  // A departure and return to the same filter starts a new stream of pages.
  const pagingContext = useMemo(
    () => ({ filters: serverTasksFiltersResetKey, viewMode }),
    [serverTasksFiltersResetKey, viewMode],
  );
  const pagingContextRef = useLatestRef(pagingContext);

  useBoardCardReread({
    boardData,
    setBoardData,
    // Where the server sync keeps loaded cards across refreshes.
    enabled:
      viewMode === "board" &&
      isTaskPaginationInSync &&
      !routeFilters.search &&
      !routeFilters.tag &&
      !routeFilters.needsMe &&
      !routeFilters.mentions,
    routeFilters,
    archivedTaskIds,
    pendingMoveByTaskIdRef,
    pagingContextRef,
    taskEventListeners,
  });

  const handleLoadMoreColumn = useCallback(
    async (columnId: KanbanColumnId) => {
      if (!isTaskPaginationInSync) return;

      const cursor = columnCursorByIdRef.current[columnId] ?? null;
      if (cursor === null || loadingColumnIdsRef.current.has(columnId)) return;

      const nextLoading = new Set(loadingColumnIdsRef.current);
      nextLoading.add(columnId);
      loadingColumnIdsRef.current = nextLoading;
      setLoadingColumnIds(nextLoading);

      try {
        const result = await loadMoreTasksColumn({
          columnId,
          cursor,
          ...routeFilters,
          // Same order as the first page, or the cursor skips Tasks.
          sort: effectiveTasksSort(routeFilters.sort, "board"),
        });
        if (pagingContextRef.current !== pagingContext) return;
        const nextCursor = result.nextCursor;
        setBoardData((prev) => {
          const existingIds = new Set(prev.items.map((task) => task.id));
          const appended: TaskWithCoworker[] = [];
          const nextLoadedBoardColumnByTaskId = new Map(
            prev.loadedBoardColumnByTaskId,
          );
          for (const task of result.tasks) {
            if (existingIds.has(task.id)) continue;
            existingIds.add(task.id);
            appended.push(task);
            nextLoadedBoardColumnByTaskId.set(task.id, columnId);
          }
          return {
            ...prev,
            items: appendUniqueTasks(prev.items, appended),
            columnHiddenById: {
              ...prev.columnHiddenById,
              [columnId]: nextCursor
                ? Math.max(
                    0,
                    (prev.columnHiddenById[columnId] ?? 0) - appended.length,
                  )
                : 0,
            },
            columnCursorById: {
              ...prev.columnCursorById,
              [columnId]: nextCursor,
            },
            loadedBoardColumnByTaskId: nextLoadedBoardColumnByTaskId,
            loadedSinceRefreshIds: new Set([
              ...(prev.loadedSinceRefreshIds ?? []),
              ...appended.map((task) => task.id),
            ]),
            pendingArchiveIdsByColumn: withoutPendingArchiveColumn(
              prev.pendingArchiveIdsByColumn,
              columnId,
            ),
          };
        });
        columnCursorByIdRef.current = {
          ...columnCursorByIdRef.current,
          [columnId]: nextCursor,
        };
      } catch {
        if (pagingContextRef.current !== pagingContext) return;
        setBoardData((prev) => ({
          ...prev,
          columnCursorById: {
            ...prev.columnCursorById,
            [columnId]: null,
          },
          pendingArchiveIdsByColumn: withoutPendingArchiveColumn(
            prev.pendingArchiveIdsByColumn,
            columnId,
          ),
        }));
        columnCursorByIdRef.current = {
          ...columnCursorByIdRef.current,
          [columnId]: null,
        };
        if (aliveRef.current) toast.error(labels.loadMoreError);
      } finally {
        if (pagingContextRef.current === pagingContext) {
          const afterLoading = new Set(loadingColumnIdsRef.current);
          afterLoading.delete(columnId);
          loadingColumnIdsRef.current = afterLoading;
          setLoadingColumnIds(afterLoading);
        }
      }
    },
    [
      aliveRef,
      isTaskPaginationInSync,
      labels.loadMoreError,
      routeFilters,
      pagingContext,
      pagingContextRef,
    ],
  );

  const handleLoadMoreList = useCallback(async () => {
    if (!isTaskPaginationInSync) return;

    const cursor = listCursorRef.current;
    if (cursor === null || isLoadingListMoreRef.current) return;

    isLoadingListMoreRef.current = true;
    setIsLoadingListMore(true);

    try {
      const result = await loadMoreTasksList({
        cursor,
        ...routeFilters,
      });
      if (pagingContextRef.current !== pagingContext) return;
      setBoardData((prev) => ({
        ...prev,
        items: appendUniqueTasks(prev.items, result.tasks),
      }));
      const nextCursor = result.nextCursor;
      setListCursor(nextCursor);
      listCursorRef.current = nextCursor;
    } catch {
      if (pagingContextRef.current !== pagingContext) return;
      setListCursor(null);
      listCursorRef.current = null;
      if (aliveRef.current) toast.error(labels.loadMoreError);
    } finally {
      if (pagingContextRef.current === pagingContext) {
        isLoadingListMoreRef.current = false;
        setIsLoadingListMore(false);
      }
    }
  }, [
    aliveRef,
    isTaskPaginationInSync,
    labels.loadMoreError,
    routeFilters,
    pagingContext,
    pagingContextRef,
  ]);

  return {
    tTasks,
    shownItems,
    searchStale,
    columnCursorById,
    columnHiddenById,
    listCursor,
    isLoadingListMore,
    loadingColumnIds,
    activeDragRect,
    pendingBoardReopen,
    reopenComment,
    setReopenComment,
    isReopenPending,
    isMounted,
    sensors,
    handleDragStart,
    handleDragCancel,
    handleDragEnd,
    handleBoardReopenOpenChange,
    handleBoardReopenConfirm,
    handleLoadMoreColumn,
    handleLoadMoreList,
    activeDragTask,
  };
}
