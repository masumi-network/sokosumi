"use client";

import type { ChatRoom } from "@sokosumi/core-client";
import {
  createContext,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { fetchSidebarRoomCollection } from "@/components/chat/fetch-sidebar-room-collection";
import {
  getLatestMembershipVisibleRoomsSnapshot,
  hasLiveMembershipVisibleRoomsPublisher,
  subscribeMembershipVisibleRooms,
} from "@/components/chat/membership-visible-rooms-store";
import {
  useOrganizationChatRoomRead,
  useOrganizationChatRoomsChanged,
} from "@/components/chat/organization-chat-events";
import { keepRoomUnreadState } from "@/components/chat/room-attention";
import {
  applyRoomReadOverlays,
  beginRoomAttentionRefresh,
  reconcileRoomAttention,
} from "@/components/chat/room-read-overlay";
import { useChatRefreshScheduler } from "@/hooks/effects/use-chat-refresh-scheduler";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { useTimeout } from "@/hooks/effects/use-timeout";
import { MOBILE_BREAKPOINT } from "@/hooks/use-mobile";
import { useAblyConnectionHealthy } from "@/lib/ably/ably-connection-health-store";
import { useSession } from "@/lib/auth/auth.client";

/** Poll cadence while the Ably connection is unavailable. */
const LIVE_CHAT_ROOMS_FALLBACK_MS = 15_000;

/** The user and workspace a list of rooms belongs to. */
function roomsScope(
  organizationId: string | null,
  userId: string,
): string | null {
  return userId ? `${organizationId ?? ""}:${userId}` : null;
}

/** Rows with the scope they were read in, so another scope's never show. */

/** How long a desktop page waits for its sidebar to take over the reads. */
const SIDEBAR_REGISTRATION_WAIT_MS = 2_000;

function sidebarRegistrationDelay(): number | "immediate" {
  return window.innerWidth < MOBILE_BREAKPOINT
    ? "immediate"
    : SIDEBAR_REGISTRATION_WAIT_MS;
}

interface HeldRooms {
  scope: string | null;
  rooms: ChatRoom[] | null;
}

function getInitialRoomsFromSessionSnapshot(): HeldRooms {
  const snapshot = getLatestMembershipVisibleRoomsSnapshot();
  if (snapshot == null) {
    return { scope: null, rooms: null };
  }
  return {
    scope: roomsScope(snapshot.organizationId, snapshot.currentUserId),
    rooms: applyRoomReadOverlays([...snapshot.rooms]),
  };
}

interface LiveChatRoomsRead {
  rooms: ChatRoom[] | null;
  failed: boolean;
}

const EMPTY_LIVE_CHAT_ROOMS: LiveChatRoomsRead = {
  rooms: null,
  failed: false,
};

/** @internal Read by `useLiveChatRoomsRead` and the DOM test setup fallback. */
export const LiveChatRoomsContext = createContext<LiveChatRoomsRead | null>(
  null,
);

/**
 * Runs the live membership-visible rooms reader once for the app shell and
 * shares its `{ rooms, failed }` result with every descendant caller.
 */
export function LiveChatRoomsProvider({ children }: { children: ReactNode }) {
  const { rooms, failed } = useLiveChatRoomsOwner();
  const value = useMemo(() => ({ rooms, failed }), [rooms, failed]);
  return createElement(LiveChatRoomsContext, { value }, children);
}

/**
 * The reader's live membership-visible rooms, for chat surfaces that need
 * what is unread without mounting the sidebar list: the Chats tab's unread
 * dot, and the Threads view (SOK-1159).
 *
 * While a sidebar list is mounted it already reads the active collection, so
 * this mirrors its rows. Without one (the phone, away from the Chats list) it
 * runs the same read on the same schedule itself, and applies the same room
 * read and rooms-changed events the list does.
 *
 * Null until a first read or a session snapshot says what the rooms are, so
 * a reader in no room (an empty list) is not mistaken for one not read yet.
 */
export function useLiveChatRooms(): ChatRoom[] | null {
  return useLiveChatRoomsRead().rooms;
}

/**
 * `useLiveChatRooms`, plus whether this user and workspace's first read
 * failed with no rows held, so a caller can say so while the reader retries.
 */
export function useLiveChatRoomsRead(): LiveChatRoomsRead {
  return useContext(LiveChatRoomsContext) ?? EMPTY_LIVE_CHAT_ROOMS;
}

/** @internal Owned by `LiveChatRoomsProvider` (and the DOM test setup fallback). */
export function useLiveChatRoomsOwner(): LiveChatRoomsRead {
  const { data: session } = useSession();
  const currentUserId = session?.user.id ?? "";
  const organizationId = session?.session.activeOrganizationId ?? null;
  const latestAppliedRefreshRef = useRef(0);
  const [held, setHeld] = useState<HeldRooms>(
    getInitialRoomsFromSessionSnapshot,
  );
  const scope = roomsScope(organizationId, currentUserId);
  // Read by the async refresh, which keeps one identity across scopes.
  const scopeRef = useLatestRef(scope);
  // The scope whose latest own read failed; cleared by a read that answers.
  const [failedScope, setFailedScope] = useState<string | null>(null);
  // Updates a held list in place; a list not read yet stays unread.
  const updateRooms = useCallback(
    (apply: (rooms: ChatRoom[]) => ChatRoom[]) =>
      setHeld((current) =>
        current.rooms === null
          ? current
          : { ...current, rooms: apply(current.rooms) },
      ),
    [],
  );

  // A mounted sidebar list already reads the active collection on the same
  // schedule; mirror its rows rather than run a second reader (desktop).
  // The mirrored rows stay after the list unmounts until the own read lands.
  const sidebarOwnsReads = useSyncExternalStore(
    subscribeMembershipVisibleRooms,
    hasLiveMembershipVisibleRoomsPublisher,
    () => false,
  );
  // The desktop sidebar registers as the reader from an effect, often in a
  // later streamed commit than this hook's. Reading at once would read the
  // same collection twice, so on desktop this waits a moment for it; on a
  // phone there is no sidebar to wait for.
  const [ownershipSettled, setOwnershipSettled] = useState(false);
  useTimeout(() => setOwnershipSettled(true), sidebarRegistrationDelay);
  const liveSnapshot = useSyncExternalStore(
    subscribeMembershipVisibleRooms,
    getLatestMembershipVisibleRoomsSnapshot,
    () => null,
  );

  const [trackedScope, setTrackedScope] = useState<string | null>(scope);

  const mirroredSnapshot =
    sidebarOwnsReads &&
    liveSnapshot &&
    liveSnapshot.currentUserId === currentUserId &&
    liveSnapshot.organizationId === organizationId
      ? liveSnapshot
      : null;
  const [syncedSnapshot, setSyncedSnapshot] = useState<
    typeof liveSnapshot | null
  >(null);
  if (mirroredSnapshot && mirroredSnapshot !== syncedSnapshot) {
    setSyncedSnapshot(mirroredSnapshot);
    setHeld({
      scope,
      rooms: applyRoomReadOverlays([...mirroredSnapshot.rooms]),
    });
  } else if (!mirroredSnapshot && syncedSnapshot !== null) {
    setSyncedSnapshot(null);
  }

  // Drop the previous workspace's rows before the new GET lands so an
  // in-flight response cannot light the dot for the wrong org (SOK-986).
  // Runs after the mirror so a matching snapshot's local read overlays win.
  if (trackedScope !== scope) {
    const previous = trackedScope;
    setTrackedScope(scope);
    if (scope && previous !== null) {
      latestAppliedRefreshRef.current = 0;
      const snapshot = getLatestMembershipVisibleRoomsSnapshot();
      setHeld({
        scope,
        rooms:
          snapshot &&
          snapshot.currentUserId === currentUserId &&
          snapshot.organizationId === organizationId
            ? applyRoomReadOverlays([...snapshot.rooms])
            : null,
      });
    }
  }

  // Same GET read and scheduling rules as the sidebar's active collection
  // (SOK-986): timer reads pause while hidden or unfocused with one read on
  // return, invalidations read at once, and a slow recovery cadence while
  // Ably is connected.
  const refreshRooms = useCallback(
    async (isCurrent: () => boolean) => {
      const requestRevision = beginRoomAttentionRefresh();
      // The ref moves in the layout phase, before the scheduler's passive
      // cleanup makes `isCurrent` false, so an answer can land between them.
      const requestScope = scopeRef.current;
      const page = await fetchSidebarRoomCollection("active");
      if (!isCurrent() || scopeRef.current !== requestScope) return;
      if (!page) {
        setFailedScope(requestScope);
        return;
      }
      if (requestRevision < latestAppliedRefreshRef.current) return;
      setFailedScope(null);
      latestAppliedRefreshRef.current = requestRevision;
      setHeld({
        scope: requestScope,
        rooms: reconcileRoomAttention(page.rooms, requestRevision),
      });
    },
    [scopeRef],
  );
  const requestRefresh = useChatRefreshScheduler({
    key:
      scope && ownershipSettled && !sidebarOwnsReads ? `${scope}:unread` : null,
    refresh: refreshRooms,
    healthy: useAblyConnectionHealthy(),
    fallbackIntervalMs: LIVE_CHAT_ROOMS_FALLBACK_MS,
    refreshOnMount: true,
    refreshOnRecovery: true,
  });

  useOrganizationChatRoomRead((apply) => updateRooms(apply));

  useOrganizationChatRoomsChanged({
    onRemoved: (removedRoomId) =>
      updateRooms((current) =>
        applyRoomReadOverlays(
          current.filter((row) => row.id !== removedRoomId),
        ),
      ),
    onRoom: (room) =>
      // The answers that land here do not count what is unread, so the
      // room keeps what the title already counted for it.
      // One room is not the list; the first read still decides it.
      updateRooms((current) => {
        const held = current.find((row) => row.id === room.id);
        const without = current.filter((row) => row.id !== room.id);
        return applyRoomReadOverlays([
          keepRoomUnreadState(held, room),
          ...without,
        ]);
      }),
    onInvalidated: (collections) => {
      // Only the active collection holds what is unread.
      if (!collections || collections.includes("active")) {
        requestRefresh();
      }
    },
  });

  // Rows read for another user or workspace never show, even before this
  // scope's own read lands.
  const rooms = scope !== null && held.scope === scope ? held.rooms : null;
  return {
    rooms,
    failed: rooms === null && scope !== null && failedScope === scope,
  };
}
