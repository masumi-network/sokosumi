import type { ChatRoom, ChatRoomMessage, Member } from "@sokosumi/core-client";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { setMessageReactionAction } from "@/app/chat/actions";
import {
  mergeConfirmedReaction,
  overlayPendingReactions,
  type PendingReaction,
  type PendingReactionKey,
  pendingReactionKey,
} from "@/app/chat/utils/pending-reactions";

interface RoomMessageReactionsOptions {
  room: ChatRoom | null;
  currentUserId: string;
  organizationMembers: readonly Member[];
  isStillSelectedRoom: (roomId: string) => boolean;
  patchMessage: (
    messageId: string,
    patch: (row: ChatRoomMessage) => ChatRoomMessage,
  ) => void;
}

export function useRoomMessageReactions({
  room,
  currentUserId,
  organizationMembers,
  isStillSelectedRoom,
  patchMessage,
}: RoomMessageReactionsOptions) {
  // Pending reactions: the viewer's latest intent per message and emoji,
  // shown on top of confirmed rows until the request settles (ADR 0032).
  // Keyed by message id, so leaving the room hides them without clearing.
  const [pendingReactions, setPendingReactions] = useState<
    ReadonlyMap<PendingReactionKey, PendingReaction>
  >(() => new Map());
  // An entry also marks a running request, even before React renders it.
  const pendingReactionsRef = useRef(pendingReactions);

  function publishPendingReactions(next: typeof pendingReactions) {
    pendingReactionsRef.current = next;
    setPendingReactions(next);
  }

  const { overlayReaction, overlayReactions } = useMemo(() => {
    const viewer = {
      id: currentUserId,
      name:
        room?.userMembers.find((user) => user.id === currentUserId)?.name ??
        organizationMembers.find((member) => member.user.id === currentUserId)
          ?.user.name ??
        null,
    };
    const overlayReaction = (row: ChatRoomMessage) =>
      overlayPendingReactions(row, pendingReactions, viewer);
    return {
      overlayReaction,
      overlayReactions: (rows: ChatRoomMessage[]) =>
        pendingReactions.size === 0 ? rows : rows.map(overlayReaction),
    };
  }, [currentUserId, organizationMembers, pendingReactions, room]);

  function handleToggleReaction(message: ChatRoomMessage, emoji: string) {
    if (!room) return;
    const roomId = room.id;
    const key = pendingReactionKey(message.id, emoji);
    const pending = pendingReactionsRef.current.get(key);
    // `message` is the displayed row, overlay included, so flipping it is
    // "last tap wins": every tap shows at once and records the newest intent.
    // A second tap can arrive before that row renders the first tap.
    const reacted = !(
      pending?.reacted ??
      message.reactions.some(
        (entry) => entry.emoji === emoji && entry.reactedByCurrentUser,
      )
    );
    const intent: PendingReaction = { messageId: message.id, emoji, reacted };
    publishPendingReactions(
      new Map(pendingReactionsRef.current).set(key, intent),
    );
    if (pending) {
      // The running request sends the newest intent once it returns.
      return;
    }
    void (async () => {
      let sent = reacted;
      try {
        for (;;) {
          const result = await setMessageReactionAction(
            roomId,
            message.id,
            emoji,
            sent,
          );
          if (!result.ok) {
            // Rollback is dropping the overlay: rows underneath are confirmed.
            toast.error(result.error.message);
            return;
          }
          if (isStillSelectedRoom(roomId)) {
            // Only `emoji`'s entry moves; edits and other reactions stay (ADR 0032).
            patchMessage(message.id, (row) =>
              mergeConfirmedReaction(row, result.value, emoji),
            );
          }
          const latest = pendingReactionsRef.current.get(key)?.reacted;
          if (latest == null || latest === sent) {
            return;
          }
          sent = latest;
        }
      } finally {
        const next = new Map(pendingReactionsRef.current);
        next.delete(key);
        publishPendingReactions(next);
      }
    })();
  }

  return { handleToggleReaction, overlayReaction, overlayReactions };
}
