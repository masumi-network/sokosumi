import type {
  KanbanColumnId,
  TaskWithCoworker,
} from "@/app/tasks/types/task-board";

interface MergeTasksOnServerRefreshParams {
  prev: TaskWithCoworker[];
  serverTasks: TaskWithCoworker[];
  pendingMoveTaskIds: ReadonlySet<string>;
  /**
   * Board load-more keeps rows outside the refreshed first page.
   * List view must drop them — `updatedAt` order invalidates advanced cursors.
   */
  keepLocalOnlyTasks: boolean;
  /**
   * Rows a board column "Load more" appended. A first-page row the refresh
   * lacks stays only in a column that has such rows: there it may have
   * shifted to a page already loaded, so dropping it would leave a gap.
   * Elsewhere it left (deleted, moved on elsewhere) or sits behind Load more.
   */
  loadedBoardColumnByTaskId: ReadonlyMap<string, KanbanColumnId>;
  /**
   * Columns with a Load more in flight. Its page starts after the old first
   * page, so a row that shifted off it would never come back.
   */
  loadingColumnIds?: ReadonlySet<KanbanColumnId>;
  /**
   * Columns whose server response has no next cursor: missing non-moving rows
   * left the column (e.g. archived in another tab) and must be dropped.
   */
  completeColumnIds?: ReadonlySet<KanbanColumnId>;
}

/**
 * Merge a server tasks refresh into client list/board state.
 * Preserves optimistic drag status while a move is in flight.
 */
export function mergeTasksOnServerRefresh({
  prev,
  serverTasks,
  pendingMoveTaskIds,
  keepLocalOnlyTasks,
  loadedBoardColumnByTaskId,
  loadingColumnIds,
  completeColumnIds,
}: MergeTasksOnServerRefreshParams): TaskWithCoworker[] {
  const prevById = new Map(prev.map((task) => [task.id, task]));
  const next = serverTasks.map((task) => {
    if (pendingMoveTaskIds.has(task.id)) {
      const localTask = prevById.get(task.id);
      if (localTask) return localTask;
    }
    return task;
  });

  if (!keepLocalOnlyTasks) {
    return next;
  }

  const nextIds = new Set(serverTasks.map((task) => task.id));
  const loadedColumnIds = new Set([
    ...loadedBoardColumnByTaskId.values(),
    ...(loadingColumnIds ?? []),
  ]);
  for (const task of prev) {
    if (nextIds.has(task.id)) continue;
    if (
      !pendingMoveTaskIds.has(task.id) &&
      (completeColumnIds?.has(task.columnId) ||
        !(
          loadedBoardColumnByTaskId.has(task.id) ||
          loadedColumnIds.has(task.columnId)
        ))
    ) {
      continue;
    }
    next.push(task);
  }

  return next;
}
