import type { TaskEvent } from "@sokosumi/core-client";
import { TaskStatus } from "@sokosumi/core-client";
import { isInternalTaskActivityEvent } from "./task-event-charge-presentation";

/** Visible comments when the thread is collapsed. More than this → group chrome. */
export const TASK_ACTIVITY_VISIBLE_COMMENT_LIMIT = 5;

/** List name for chat land-and-highlight (`highlightListMessage`). */
export const TASK_ACTIVITY_MESSAGE_LIST = "task-activity";

export function isTaskActivityComment(event: TaskEvent): boolean {
  return event.comment != null && !isInternalTaskActivityEvent(event);
}

export function visibleTaskCommentCount(
  events: readonly TaskEvent[],
  commentCountProp: number | undefined,
): number {
  const local = events.filter(isTaskActivityComment).length;
  const hidden = events.filter(isInternalTaskActivityEvent).length;
  return Math.max((commentCountProp ?? 0) - hidden, local);
}

export function sortTaskEventsAscending(
  events: readonly TaskEvent[],
): TaskEvent[] {
  return [...events].sort((a, b) => {
    const byTime =
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (byTime !== 0) {
      return byTime;
    }
    return a.id.localeCompare(b.id);
  });
}

/**
 * Initial Activities window from the events a task payload carries: all
 * non-comment events + the newest 5 comments. Older comments load on expand
 * via `listTaskEventsBefore`.
 * `keepAllComments` is for views that cannot load them later.
 */
export function taskActivityFeedFromEvents(
  events: readonly TaskEvent[],
  options: { keepAllComments: boolean },
): {
  events: TaskEvent[];
  pagination: { commentCount: number; latestCommentId: string | null };
} {
  const ordered = sortTaskEventsAscending(
    events.filter((event) => !isInternalTaskActivityEvent(event)),
  );
  const comments = ordered.filter(isTaskActivityComment);
  const pagination = {
    commentCount: comments.length,
    latestCommentId: comments.at(-1)?.id ?? null,
  };
  if (options.keepAllComments) {
    return { events: ordered, pagination };
  }
  const kept = new Set(
    comments.slice(-TASK_ACTIVITY_VISIBLE_COMMENT_LIMIT).map(({ id }) => id),
  );
  return {
    events: ordered.filter(
      (event) => !isTaskActivityComment(event) || kept.has(event.id),
    ),
    pagination,
  };
}

export function getLatestTaskEventId(
  events: readonly TaskEvent[],
): string | null {
  const ordered = sortTaskEventsAscending(
    events.filter((event) => !isInternalTaskActivityEvent(event)),
  );
  return ordered.at(-1)?.id ?? null;
}

/**
 * Auth / out-of-credits CTAs attach only when the chronologically latest event
 * matches — not list index 0 after ascending render.
 */
export function isLatestMatchingStatusEvent(
  event: TaskEvent,
  latestEventId: string | null,
  status:
    | typeof TaskStatus.AUTHENTICATION_REQUIRED
    | typeof TaskStatus.OUT_OF_CREDITS,
): boolean {
  return (
    latestEventId != null &&
    event.id === latestEventId &&
    event.status === status
  );
}

export type TaskActivityFeedItem =
  | { type: "event"; event: TaskEvent }
  | {
      type: "comment-group";
      hiddenCount: number;
      hiddenEventIds: string[];
    };

/**
 * Build the ascending feed. When `commentCount` > 5 and comments are collapsed,
 * older comments become one group; status/billing/auth events stay in place.
 */
export function buildTaskActivityFeedItems(
  events: readonly TaskEvent[],
  options: {
    commentCount: number;
    commentsExpanded: boolean;
  },
): TaskActivityFeedItem[] {
  const ordered = sortTaskEventsAscending(
    events.filter((event) => !isInternalTaskActivityEvent(event)),
  );
  const { commentCount, commentsExpanded } = options;

  if (commentsExpanded || commentCount <= TASK_ACTIVITY_VISIBLE_COMMENT_LIMIT) {
    return ordered.map((event) => ({ type: "event" as const, event }));
  }

  const loadedComments = ordered.filter(isTaskActivityComment);
  const hiddenEventIds: string[] = [];
  let commentLocalIndex = 0;

  for (const event of ordered) {
    if (!isTaskActivityComment(event)) {
      continue;
    }
    const globalIndex =
      commentCount - loadedComments.length + commentLocalIndex;
    commentLocalIndex += 1;
    if (globalIndex < commentCount - TASK_ACTIVITY_VISIBLE_COMMENT_LIMIT) {
      hiddenEventIds.push(event.id);
    }
  }

  const unloadedOlderCommentCount = Math.max(
    0,
    commentCount - loadedComments.length,
  );
  const visibleLoadedCommentCount =
    loadedComments.length - hiddenEventIds.length;
  const totalHidden = commentCount - visibleLoadedCommentCount;

  if (totalHidden <= 0) {
    return ordered.map((event) => ({ type: "event" as const, event }));
  }

  const hiddenSet = new Set(hiddenEventIds);
  const items: TaskActivityFeedItem[] = [];
  let groupInserted = false;

  const insertGroup = () => {
    if (groupInserted) {
      return;
    }
    items.push({
      type: "comment-group",
      hiddenCount: totalHidden,
      hiddenEventIds,
    });
    groupInserted = true;
  };

  // Unloaded older comments sit before the loaded window.
  if (unloadedOlderCommentCount > 0) {
    insertGroup();
  }

  for (const event of ordered) {
    if (hiddenSet.has(event.id)) {
      insertGroup();
      continue;
    }
    items.push({ type: "event", event });
  }

  if (!groupInserted && totalHidden > 0) {
    items.unshift({
      type: "comment-group",
      hiddenCount: totalHidden,
      hiddenEventIds,
    });
  }

  return items;
}

/**
 * Merge pages without dupes, ascending.
 */
export function mergeTaskActivityEvents(
  existing: readonly TaskEvent[],
  incoming: readonly TaskEvent[],
): TaskEvent[] {
  const byId = new Map<string, TaskEvent>();
  for (const event of existing) {
    byId.set(event.id, event);
  }
  for (const event of incoming) {
    byId.set(event.id, event);
  }
  return sortTaskEventsAscending([...byId.values()]);
}
