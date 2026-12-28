"use client";

import type { ChatRoom, ChatRoomMessage } from "@sokosumi/core-client";
import { useEffect, useEffectEvent } from "react";

interface ReopenActiveStreamThreadParams {
  isCoworkerStreamRoom: boolean;
  selectedRoom: ChatRoom | null;
  activeStreamParentMessageId: string | null;
  threadParentMessage: ChatRoomMessage | null;
  topLevelRoomMessages: readonly ChatRoomMessage[];
  loadThreadMessages: (parentMessage: ChatRoomMessage) => unknown;
}

/**
 * Re-opens the thread panel in `RoomsClient` when a coworker thread stream is
 * active or resumed so overlays stay visible after remount or if the panel was
 * closed mid-stream.
 */
export function useRoomsClientReopenActiveStreamThread({
  isCoworkerStreamRoom,
  selectedRoom,
  activeStreamParentMessageId,
  threadParentMessage,
  topLevelRoomMessages,
  loadThreadMessages,
}: ReopenActiveStreamThreadParams): void {
  const reopenThread = useEffectEvent(loadThreadMessages);

  useEffect(() => {
    if (
      !isCoworkerStreamRoom ||
      !selectedRoom ||
      !activeStreamParentMessageId
    ) {
      return;
    }
    if (threadParentMessage?.id === activeStreamParentMessageId) {
      return;
    }
    const parent =
      topLevelRoomMessages.find(
        (message) => message.id === activeStreamParentMessageId,
      ) ?? null;
    if (!parent) {
      return;
    }
    reopenThread(parent);
  }, [
    isCoworkerStreamRoom,
    selectedRoom,
    activeStreamParentMessageId,
    threadParentMessage?.id,
    topLevelRoomMessages,
  ]);
}
