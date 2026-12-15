"use client";

import type {
  GetNotificationsData,
  NotificationItem,
} from "@sokosumi/core-client";
import { isNeedsActionNotification } from "@sokosumi/utils";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { createNotificationReadQueue } from "@/contexts/notification-read-queue";
import {
  NOTIFICATION_PAGE_SIZE,
  type NotificationAction,
  type NotificationCenterView,
  type NotificationState,
  notificationReducer,
} from "@/contexts/notification-state";
import { useNotificationViewPreference } from "@/hooks/effects/use-notification-view-preference";
import type { NotificationEventData } from "@/lib/ably/schema";
import { notificationsBrowserClient } from "@/lib/clients/core.notifications.browser.client";
import { CoreApiRequestError } from "@/lib/clients/core.request";
import { NOTIFICATION_TOASTER_ID } from "@/lib/constants/notification-toaster";

/**
 * Where the next page of older rows stands.
 *
 * `failed` is a stop, not a retry loop: the boundary row keeps the failure on
 * screen and waits for the reader rather than asking the server again.
 */
export type NotificationOlderStatus = "idle" | "loading" | "failed";

export interface NotificationContextValue {
  notifications: NotificationItem[];
  unreadCount: number;
  /** Rows whose request still waits on the reader, for the Needs you tab. */
  needsActionCount: number;
  /** Unread mentions, for the Mentions tab. */
  mentionsCount: number;
  /** Which rows the list shows. Both frames read and write the same value. */
  view: NotificationCenterView;
  /** Switch views, restarting the list under the new one. */
  setView: (view: NotificationCenterView) => void;
  markRead: (id: string) => Promise<void>;
  /** Put one row back to unread, the reader's way out of a read they did not mean. */
  markUnread: (id: string) => Promise<void>;
  /** Mark several rows read in one write, for a surface the reader has seen. */
  markAllRead: () => Promise<void>;
  /** Drop a notification from local feed state (e.g. resolved vendor grant). */
  removeNotification: (id: string) => void;
  refetch: () => Promise<void>;
  isLoading: boolean;
  hasFetchError: boolean;
  /** Whether Core holds rows older than the ones loaded here. */
  hasMore: boolean;
  olderStatus: NotificationOlderStatus;
  /** Ask for the page of rows older than the oldest one loaded. */
  loadOlder: () => void;
}

/**
 * Whether Core refused a page because the row it starts from is not in the
 * feed any more. The limit is fixed, so the cursor is the only thing in an
 * older-page request that can be bad.
 */
function isRejectedCursor(error: unknown): boolean {
  return error instanceof CoreApiRequestError && error.status === 400;
}

/**
 * The list request for a view: the Unread view asks Core for unread rows
 * only, reusing the list's existing read-status filter. The page size never
 * changes; the cursor only pages older.
 */
function buildListQuery(
  view: NotificationCenterView,
  cursor?: string,
): GetNotificationsData["query"] {
  return {
    limit: NOTIFICATION_PAGE_SIZE,
    ...(cursor === undefined ? {} : { cursor }),
    ...(view === "unread" ? { isRead: "false" as const } : {}),
    // Needs you lists the active workspace's waiting Tasks itself, so Core
    // leaves their asks out of the rows, as it does out of the count.
    ...(view === "needs-action"
      ? { needsAction: "true" as const, exceptWorkspaceTasks: "true" as const }
      : {}),
    ...(view === "mentions" ? { mentions: "true" as const } : {}),
  };
}

/**
 * The row the next older page starts from. Unread keeps a row the reader has
 * just read on screen, but Core looks the cursor up among unread rows only
 * and refuses a read one. The read rows below the oldest unread row are
 * already loaded, so paging from that row leaves no gap.
 */
function oldestPageableRow(
  view: NotificationCenterView,
  notifications: NotificationItem[],
): NotificationItem | undefined {
  return view === "unread"
    ? notifications.findLast((notification) => !notification.isRead)
    : notifications.at(-1);
}

/**
 * Where the next older page starts: Core's saved cursor, else the oldest
 * pageable row. `undefined` asks for the first page; `null` means there is
 * nothing to ask for.
 */
function olderPageCursor(
  view: NotificationCenterView,
  state: NotificationState,
  override: string | null,
): string | undefined | null {
  // Unread + a 0 badge: collapsing rows can expose the older-page sentinel
  // while hasMore is still true. The badge already says there is nothing left.
  if (view === "unread" && state.unreadCount === 0) return null;
  const cursor = override ?? oldestPageableRow(view, state.notifications)?.id;
  // Unread with every loaded row read: no row Core would accept as a
  // cursor, so ask for the first unread page and merge it as older rows.
  if (!cursor && (view !== "unread" || state.notifications.length === 0))
    return null;
  return cursor;
}

function dismissNotificationToast(notificationId: string) {
  toast.dismiss(notificationId);
}

function dismissAllNotificationToasts() {
  for (const activeToast of toast.getToasts()) {
    if ("dismiss" in activeToast) {
      continue;
    }

    if (activeToast.toasterId === NOTIFICATION_TOASTER_ID) {
      toast.dismiss(activeToast.id);
    }
  }
}

/**
 * Owns the Notification Center feed state, optimistic read queue, paging,
 * realtime reconciliation, and initial/workspace-switch REST fetch for
 * `NotificationProvider`.
 */
export function useNotificationFeed(organizationId: string | null) {
  const [state, setState] = useState<NotificationState>({
    notifications: [],
    unreadCount: 0,
    needsActionCount: 0,
    mentionsCount: 0,
  });
  const confirmedState = useRef(state);
  const readQueue = useRef(createNotificationReadQueue());
  const { view, viewRef, commitView } = useNotificationViewPreference();
  const [isLoading, setIsLoading] = useState(true);
  const [hasFetchError, setHasFetchError] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [olderStatus, setOlderStatus] =
    useState<NotificationOlderStatus>("idle");
  const olderInFlight = useRef(false);
  // Where to page from when the oldest row loaded cannot say: a page that
  // added nothing leaves that row where it was, and asking from it again
  // would return the same page forever. Core's own cursor always moves on.
  const olderCursorOverride = useRef<string | null>(null);
  const rejectedCursorDropped = useRef(false);
  const fetchGenerationRef = useRef(0);
  const latestFetchGeneration = useRef(0);
  const latestReadGeneration = useRef(0);
  // Bumped when a fetch lands, so an older page that took off before it
  // cannot append under a list that fetch just started over.
  const pagingGeneration = useRef(0);
  const realtimeDuringFetch = useRef(new Set<string>());

  const dispatch = useCallback(
    (action: NotificationAction) => {
      if (
        action.type === "mark_read_optimistic" ||
        action.type === "mark_unread_optimistic" ||
        action.type === "mark_all_read"
      ) {
        // A fetch started before this intent cannot restore its old read state.
        latestReadGeneration.current = ++fetchGenerationRef.current;
        setIsLoading(false);
      }
      if (
        viewRef.current === "unread" &&
        (action.type === "mark_all_read" ||
          (action.type === "mark_read_optimistic" &&
            action.id === olderCursorOverride.current))
      ) {
        // The saved cursor is now a read row, which the Unread filter refuses.
        olderCursorOverride.current = null;
      }
      confirmedState.current = notificationReducer(
        confirmedState.current,
        action,
      );
      setState(confirmedState.current);
    },
    [viewRef],
  );

  const fetchNotifications = useCallback(async (): Promise<void> => {
    const generation = ++fetchGenerationRef.current;
    latestFetchGeneration.current = generation;
    await readQueue.current.whenIdle();
    if (generation !== fetchGenerationRef.current) {
      if (
        latestFetchGeneration.current === generation &&
        latestReadGeneration.current === fetchGenerationRef.current
      )
        void fetchNotifications();
      return;
    }
    const realtimeIds = new Set<string>();
    realtimeDuringFetch.current = realtimeIds;
    setIsLoading(true);
    const view = viewRef.current;
    const listQuery = buildListQuery(view);

    try {
      const [listResponse, countsResponse] = await Promise.all([
        notificationsBrowserClient.getNotifications(listQuery),
        notificationsBrowserClient.getNotificationsCounts(),
      ]);

      if (generation !== fetchGenerationRef.current) {
        if (
          latestFetchGeneration.current === generation &&
          latestReadGeneration.current === fetchGenerationRef.current
        )
          void fetchNotifications();
        return;
      }

      const readStateChanged = confirmedState.current.notifications.some(
        (notification) =>
          realtimeIds.has(notification.id) &&
          listResponse.data.some(
            (row) =>
              row.id === notification.id && row.isRead !== notification.isRead,
          ),
      );
      const nextCursor = listResponse.meta.pagination.nextCursor;
      dispatch({
        type: "fetch_success",
        fetched: listResponse.data,
        serverUnreadCount: countsResponse.data.unread,
        serverNeedsActionCount: countsResponse.data.needsAction,
        serverMentionsCount: countsResponse.data.mentions,
        realtimeIds,
        hasMore: nextCursor !== null,
        view,
      });
      pagingGeneration.current += 1;
      // A refresh reads the newest page only. When it reports nothing after
      // it, the feed ends inside that page and the rows below went with it;
      // otherwise there is more to reach, whether or not the reader has
      // already paged past this point.
      setHasMore(nextCursor !== null);
      olderCursorOverride.current = null;
      // A failed older page waits for the reader, whatever a refresh finds.
      // Only a feed that now ends inside the first page makes it moot. An
      // older page still in the air keeps its loading state until it lands
      // and is dropped: going idle now would re-arm the boundary while that
      // request still blocks a new one, and the boundary would not arm again.
      if (nextCursor === null) setOlderStatus("idle");
      setHasFetchError(false);
      if (readStateChanged) void fetchNotifications();
    } catch (error) {
      console.error("Failed to fetch notifications:", error);
      if (generation === fetchGenerationRef.current) {
        setHasFetchError(true);
      } else if (
        latestFetchGeneration.current === generation &&
        latestReadGeneration.current === fetchGenerationRef.current
      ) {
        // A read overtook this fetch and cleared the loading state, so
        // nothing else would ask again or show the failure.
        void fetchNotifications();
      }
    } finally {
      if (generation === fetchGenerationRef.current) {
        setIsLoading(false);
      }
    }
  }, [dispatch, viewRef]);

  /**
   * Switch the list between views. The rows loaded under one view
   * speak for ranges the other never asked for, so the switch drops them,
   * the older-page cursor, and anything in flight, and reads the first page
   * of the new view. It never marks anything read.
   */
  const setView = useCallback(
    (next: NotificationCenterView) => {
      if (viewRef.current === next) return;
      commitView(next);
      // A page in flight answers for the old view. Bumping both generations
      // drops its result when it lands, like a refresh that started over.
      fetchGenerationRef.current += 1;
      pagingGeneration.current += 1;
      dispatch({ type: "reset_list" });
      olderCursorOverride.current = null;
      rejectedCursorDropped.current = false;
      setHasMore(false);
      setOlderStatus("idle");
      setHasFetchError(false);
      setIsLoading(true);
      void fetchNotifications();
    },
    [commitView, dispatch, fetchNotifications, viewRef],
  );

  const loadOlder = useCallback(() => {
    if (olderInFlight.current) return;
    if (
      olderPageCursor(
        viewRef.current,
        confirmedState.current,
        olderCursorOverride.current,
      ) === null
    )
      return;

    olderInFlight.current = true;
    setOlderStatus("loading");
    const generation = pagingGeneration.current;
    let cursor: string | undefined;

    void (async () => {
      try {
        // Core filters Unread by read state. A read still on its way there
        // comes back as an unread row this list already holds, or gets a
        // saved cursor refused once it lands, so Unread pages only after
        // this tab's reads settle. A wait never sends a request of its own.
        if (viewRef.current === "unread") await readQueue.current.whenIdle();
        const next = olderPageCursor(
          viewRef.current,
          confirmedState.current,
          olderCursorOverride.current,
        );
        if (generation !== pagingGeneration.current || next === null) {
          // Nothing asked: the list started over, or has nothing to page. In
          // the second case the next call stops before it goes loading, so
          // the boundary this re-arms cannot ask in a loop.
          setOlderStatus("idle");
          return;
        }
        cursor = next;
        const oldest = oldestPageableRow(
          viewRef.current,
          confirmedState.current.notifications,
        );
        const listQuery = buildListQuery(viewRef.current, cursor);
        const response =
          await notificationsBrowserClient.getNotifications(listQuery);
        if (generation !== pagingGeneration.current) {
          // The list this page was fetched for started over while it was in
          // the air: more than a page of newer rows arrived, and applying
          // these rows under the new first page would leave the ones
          // between them out for good. The refresh already said whether
          // there is more.
          setOlderStatus("idle");
          return;
        }
        dispatch({ type: "load_older_success", fetched: response.data });
        const nextCursor = response.meta.pagination.nextCursor;
        const movedOn =
          oldestPageableRow(
            viewRef.current,
            confirmedState.current.notifications,
          )?.id !== oldest?.id;
        olderCursorOverride.current = movedOn ? null : nextCursor;
        rejectedCursorDropped.current = false;
        setHasMore(nextCursor !== null);
        setOlderStatus("idle");
      } catch (error) {
        if (generation !== pagingGeneration.current) {
          setOlderStatus("idle");
          return;
        }
        console.error("Failed to load older notifications:", error);
        olderCursorOverride.current = null;
        if (
          cursor &&
          isRejectedCursor(error) &&
          !rejectedCursorDropped.current
        ) {
          // The row the page started from has left the feed, which is how a
          // request resolved in another tab goes. Drop it here too and page
          // from the row above it. Once per attempt: a second refusal in a
          // row waits for the reader, because draining the list one request
          // at a time would be worse than asking.
          rejectedCursorDropped.current = true;
          // Unread refuses a row the reader read while this page was in the
          // air. That row is still in the feed and keeps its place here; the
          // retry waits for its read and pages from the row above it.
          const readHere =
            viewRef.current === "unread" &&
            confirmedState.current.notifications.some(
              (row) => row.id === cursor && row.isRead,
            );
          if (!readHere) dispatch({ type: "remove", id: cursor });
          setOlderStatus("idle");
        } else {
          // Only the reader starts a load from here, and their retry may
          // drop one more refused row.
          rejectedCursorDropped.current = false;
          setOlderStatus("failed");
        }
      } finally {
        olderInFlight.current = false;
      }
    })();
  }, [dispatch, viewRef]);

  const markAllRead = useCallback(async () => {
    // Paint read state immediately so mark-all-read clicks stay within good INP.
    dispatch({ type: "mark_all_read" });
    dismissAllNotificationToasts();

    try {
      await readQueue.current.enqueue(null, () =>
        notificationsBrowserClient.patchNotificationsReadAll(),
      );
    } catch (error) {
      console.error("Failed to mark all notifications as read:", error);
      void fetchNotifications();
      throw error;
    }
  }, [dispatch, fetchNotifications]);

  const markRead = useCallback(
    async (id: string) => {
      const wasUnread = confirmedState.current.notifications.some(
        (row) => row.id === id && !row.isRead,
      );
      // Optimistic update paints before the network round-trip, which keeps
      // notification clicks from blocking Interaction to Next Paint.
      dispatch({ type: "mark_read_optimistic", id });
      dismissNotificationToast(id);

      try {
        await readQueue.current.enqueue([id], async (isCurrent) => {
          const response = await notificationsBrowserClient
            .patchNotificationRead({ id })
            .catch((error: unknown) => {
              // Back to the state the reader can see is true. The refetch
              // below reconciles when Core is reachable; offline, this is
              // the only thing that undoes the optimistic read.
              if (wasUnread && isCurrent(id))
                dispatch({ type: "mark_unread_optimistic", id });
              throw error;
            });

          if (!isCurrent(id)) return;
          dispatch({
            type: "mark_read_success",
            id,
            updated: response.data,
          });
        });
      } catch (error) {
        console.error("Failed to mark notification as read:", error);
        void fetchNotifications();
        throw error;
      }
    },
    [dispatch, fetchNotifications],
  );

  const markUnread = useCallback(
    async (id: string) => {
      const wasRead = confirmedState.current.notifications.some(
        (row) => row.id === id && row.isRead,
      );
      // Optimistic, like the read path, so the row and the badge answer the
      // click before the round-trip.
      dispatch({ type: "mark_unread_optimistic", id });

      try {
        await readQueue.current.enqueue([id], async (isCurrent) => {
          const response = await notificationsBrowserClient
            .patchNotificationUnread({ id })
            .catch((error: unknown) => {
              if (wasRead && isCurrent(id))
                dispatch({ type: "mark_read_optimistic", id });
              throw error;
            });

          if (!isCurrent(id)) return;
          dispatch({
            type: "mark_unread_success",
            id,
            updated: response.data,
          });
        });
      } catch (error) {
        console.error("Failed to mark notification as unread:", error);
        void fetchNotifications();
        throw error;
      }
    },
    [dispatch, fetchNotifications],
  );

  const removeNotification = useCallback(
    (id: string) => {
      dispatch({ type: "remove", id });
      dismissNotificationToast(id);
    },
    [dispatch],
  );

  const handleNotificationEvent = useCallback(
    (notification: NotificationEventData) => {
      // Silenced in the app by the reader's preference matrix. It still arrives,
      // because an OS banner rides the same event.
      if (!notification.inApp) {
        return;
      }

      // State-only publishes can arrive after a newer local write. Read the
      // current server state instead of replaying that possibly stale snapshot.
      // Unloaded rows also need a fresh count without changing pagination.
      if (
        notification.created === false &&
        !confirmedState.current.notifications.some(
          (row) =>
            row.id === notification.id && row.isRead === notification.isRead,
        )
      ) {
        void fetchNotifications();
        return;
      }
      realtimeDuringFetch.current.add(notification.id);
      dispatch({
        type: "realtime",
        created: notification.created,
        notification: {
          ...notification,
          kind: notification.kind as NotificationItem["kind"],
          readAt: notification.readAt ? new Date(notification.readAt) : null,
          createdAt: new Date(notification.createdAt),
        },
      });

      // A new request for the reader changes the Needs you count, and only
      // Core can say by how much: a task that asked again is still one row.
      // The row is already painted; the fetch brings the number.
      if (
        notification.created &&
        isNeedsActionNotification(notification.messageKey)
      ) {
        void fetchNotifications();
      }
    },
    [dispatch, fetchNotifications],
  );

  const handleRealtimeSubscribed = useCallback(() => {
    void fetchNotifications();
  }, [fetchNotifications]);

  // Again on a workspace switch: Core's Needs you rows and count leave out
  // the Tasks the new workspace lists. A response for the old workspace that
  // lands later is an older generation, so it is dropped.
  // biome-ignore lint/correctness/useExhaustiveDependencies(organizationId): A workspace switch refetches the feed for the new workspace.
  useEffect(() => {
    void fetchNotifications();
  }, [fetchNotifications, organizationId]);

  const value: NotificationContextValue = {
    notifications: state.notifications,
    unreadCount: state.unreadCount,
    needsActionCount: state.needsActionCount,
    mentionsCount: state.mentionsCount,
    view,
    setView,
    markRead,
    markUnread,
    markAllRead,
    removeNotification,
    refetch: fetchNotifications,
    isLoading,
    hasFetchError,
    hasMore,
    olderStatus,
    loadOlder,
  };

  return {
    value,
    markRead,
    handleNotificationEvent,
    handleRealtimeSubscribed,
  };
}
