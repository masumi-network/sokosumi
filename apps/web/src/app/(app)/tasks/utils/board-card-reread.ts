import type {
  KanbanColumnId,
  TasksBoardDataState,
  TaskWithCoworker,
} from "@/app/tasks/types/task-board";

/**
 * Cards a Load more brought that the board's refreshed first pages cannot
 * place: each sorts at or before its column's last refreshed card, so the
 * column's first page should hold it, yet it does not. It may have left the
 * column (deleted, archived, moved, filtered out), or a change the refresh
 * read before (a lower priority, a later due day, a Load more newer than the
 * refresh) moved it. Only a read of the card itself can tell.
 */
export function findDoubtfulBoardCards({
  board,
  compare,
  skipIds,
}: {
  board: Pick<
    TasksBoardDataState,
    "snapshot" | "items" | "loadedBoardColumnByTaskId"
  >;
  compare: (a: TaskWithCoworker, b: TaskWithCoworker) => number;
  /** Cards to leave alone: archived here, or with a drag in flight. */
  skipIds: (id: string) => boolean;
}): Map<KanbanColumnId, string[]> {
  const snapshotIds = new Set<string>();
  const lastByColumn = new Map<KanbanColumnId, TaskWithCoworker>();
  for (const task of board.snapshot) {
    snapshotIds.add(task.id);
    if (skipIds(task.id)) continue;
    const last = lastByColumn.get(task.columnId);
    if (!last || compare(task, last) > 0) lastByColumn.set(task.columnId, task);
  }

  const doubtful = new Map<KanbanColumnId, string[]>();
  for (const task of board.items) {
    if (
      snapshotIds.has(task.id) ||
      !board.loadedBoardColumnByTaskId.has(task.id) ||
      skipIds(task.id)
    ) {
      continue;
    }
    const last = lastByColumn.get(task.columnId);
    if (!last || compare(task, last) > 0) continue;
    const ids = doubtful.get(task.columnId);
    if (ids) ids.push(task.id);
    else doubtful.set(task.columnId, [task.id]);
  }
  return doubtful;
}

/**
 * Applies a column re-read: a card the read returned takes its fresh copy, a
 * card it did not return has left the column. A card the board no longer
 * holds as a loaded card in that column, or that a refreshed first page now
 * holds, or that changed on the board since the read began, is left as it
 * is: something newer already placed it.
 */
export function applyBoardCardReread(
  prev: TasksBoardDataState,
  {
    columnId,
    ids,
    tasks,
    skipIds,
    askedCards,
    rereadCopies,
  }: {
    columnId: KanbanColumnId;
    ids: readonly string[];
    tasks: readonly TaskWithCoworker[];
    skipIds: (id: string) => boolean;
    /** Each card as it was when the read began. */
    askedCards: ReadonlyMap<string, TaskWithCoworker>;
    /** Copies earlier re-reads wrote: older answers, not local changes. */
    rereadCopies: Pick<WeakSet<TaskWithCoworker>, "has">;
  },
): TasksBoardDataState {
  const fresh = new Map(tasks.map((task) => [task.id, task]));
  const snapshotIds = new Set(prev.snapshot.map((task) => task.id));
  const asked = new Set(
    ids.filter(
      (id) =>
        !snapshotIds.has(id) &&
        prev.loadedBoardColumnByTaskId.has(id) &&
        !skipIds(id),
    ),
  );
  const handled = new Set<string>();
  const items: TaskWithCoworker[] = [];
  for (const task of prev.items) {
    // A card changed here since the read began is newer than the answer.
    if (
      !asked.has(task.id) ||
      task.columnId !== columnId ||
      (askedCards.get(task.id) !== task && !rereadCopies.has(task))
    ) {
      items.push(task);
      continue;
    }
    handled.add(task.id);
    const copy = fresh.get(task.id);
    if (copy) items.push(copy);
  }
  if (handled.size === 0) return prev;

  const loadedBoardColumnByTaskId = new Map(prev.loadedBoardColumnByTaskId);
  for (const id of handled) {
    if (!fresh.has(id)) loadedBoardColumnByTaskId.delete(id);
  }
  // A fresh copy is as new as a Load more: a refresh that lands next may
  // have read its first page before it, so it must not judge it by key.
  const loadedSinceRefreshIds = new Set(prev.loadedSinceRefreshIds);
  for (const id of handled) {
    if (fresh.has(id)) loadedSinceRefreshIds.add(id);
    else loadedSinceRefreshIds.delete(id);
  }
  return {
    ...prev,
    items,
    loadedBoardColumnByTaskId,
    loadedSinceRefreshIds,
  };
}
