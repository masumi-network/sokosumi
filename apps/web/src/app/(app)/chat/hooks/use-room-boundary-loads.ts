"use client";

import { type SetStateAction, useRef, useState } from "react";
import { listRoomMessagesAction } from "@/app/chat/actions";
import type { TranscriptBoundaryStatus } from "@/app/chat/components/transcript-boundary-row";
import type { readThenMerge } from "@/app/chat/utils/room-transcript-cache";
import {
  mergeRoomOlderPage,
  ROOM_HISTORY_WINDOW_LIMIT,
  type RoomTranscript,
} from "@/app/chat/utils/room-transcript-ranges";

interface RoomBoundaryLoadsParams {
  /** The room on screen; null while none is, which loads nothing. */
  roomId: string | null;
  isStillSelectedRoom: (roomId: string) => boolean;
  /** The transcript's read fence: a page read against an older revision is read again. */
  readThenMerge: typeof readThenMerge;
  setTranscript: (update: SetStateAction<RoomTranscript>) => void;
  /** Called when a write lands during the read, so the room refreshes its head. */
  onStale: () => void;
}

/**
 * Loads the page older than a transcript boundary row: the top of the
 * transcript and every gap row alike. Each row keeps its own status, so a
 * failure stays on the row, with its retry, rather than in a toast the reader
 * has to connect back to it.
 */
export function useRoomBoundaryLoads({
  roomId,
  isStillSelectedRoom,
  readThenMerge,
  setTranscript,
  onStale,
}: RoomBoundaryLoadsParams) {
  const [boundaryStatus, setBoundaryStatus] = useState<
    Record<string, TranscriptBoundaryStatus>
  >({});
  // Held in a ref as well as in state: the row's tap and its visibility
  // observer can fire in the same tick, before the loading state renders.
  const loadingBoundariesRef = useRef<Set<string>>(new Set());
  const boundaryLoadGenerationRef = useRef(0);

  /** Drop every row's status and retire loads in flight. Called on a room switch. */
  function resetBoundaryLoads() {
    setBoundaryStatus({});
    loadingBoundariesRef.current = new Set();
    boundaryLoadGenerationRef.current += 1;
  }

  /** Load the page directly older than the range that starts at `cursorMessageId`. */
  function loadBoundary(cursorMessageId: string) {
    if (!roomId || loadingBoundariesRef.current.has(cursorMessageId)) {
      return;
    }
    const loadRoomId = roomId;
    const generation = boundaryLoadGenerationRef.current;
    loadingBoundariesRef.current.add(cursorMessageId);
    setBoundaryStatus((current) => ({
      ...current,
      [cursorMessageId]: "loading",
    }));
    void (async () => {
      const isCurrentLoad = () =>
        isStillSelectedRoom(loadRoomId) &&
        generation === boundaryLoadGenerationRef.current;
      try {
        const result = await readThenMerge({
          isCurrent: isCurrentLoad,
          onStale,
          read: () =>
            listRoomMessagesAction(loadRoomId, {
              cursor: cursorMessageId,
              limit: ROOM_HISTORY_WINDOW_LIMIT,
            }),
          merge: (page) => {
            setTranscript((current) =>
              mergeRoomOlderPage(current, cursorMessageId, page),
            );
            setBoundaryStatus((current) => {
              const { [cursorMessageId]: _done, ...rest } = current;
              return rest;
            });
          },
        });
        if (!result?.ok && isCurrentLoad()) {
          setBoundaryStatus((current) => ({
            ...current,
            [cursorMessageId]: "failed",
          }));
        }
      } catch {
        // A dropped connection rejects the action itself. The row keeps its
        // retry rather than spinning until the next reload.
        if (isCurrentLoad()) {
          setBoundaryStatus((current) => ({
            ...current,
            [cursorMessageId]: "failed",
          }));
        }
      } finally {
        if (generation === boundaryLoadGenerationRef.current) {
          loadingBoundariesRef.current.delete(cursorMessageId);
        }
      }
    })();
  }

  return {
    boundaryStatus,
    loadBoundary,
    resetBoundaryLoads,
    boundaryLoadGenerationRef,
  };
}
