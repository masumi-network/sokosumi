"use client";

import type { TaskEvent } from "@sokosumi/core-client";
import { useEffect, useEffectEvent, useState } from "react";
import { highlightListMessage } from "@/app/chat/utils/room-message-highlight";
import { TASK_ACTIVITY_MESSAGE_LIST } from "@/app/tasks/utils/task-activity-feed";

/**
 * Tracks a pending "Jump to latest" comment id in `TaskActivitySection` and
 * highlights the message once it is rendered in the activity feed.
 */
export function useTaskActivityJumpHighlight(
  localEvents: TaskEvent[],
  commentsExpanded: boolean,
  feedItems: readonly unknown[],
  land: (eventId: string) => boolean = (eventId) =>
    highlightListMessage(TASK_ACTIVITY_MESSAGE_LIST, eventId),
): (eventId: string | null) => void {
  const [pendingJumpId, setPendingJumpId] = useState<string | null>(null);
  const landRef = useEffectEvent(land);

  useEffect(() => {
    if (!pendingJumpId) {
      return;
    }
    if (landRef(pendingJumpId)) {
      setPendingJumpId(null);
    }
  }, [pendingJumpId, localEvents, commentsExpanded, feedItems]);

  return setPendingJumpId;
}
