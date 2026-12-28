"use client";

import { type RefObject, useEffect } from "react";

/**
 * Restores keyboard focus to the moved sub-task's drag handle after
 * `TaskSubtaskList` commits a new row order, and clears `movedId`.
 */
export function useTaskSubtaskMoveFocus(
  handles: RefObject<Map<string, HTMLButtonElement>>,
  movedId: RefObject<string | null>,
  order: string,
): void {
  // Runs when the order changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: DOM focus cannot run in render, move() commits rows asynchronously via React Query onMutate after the handler returns, and keying the list would remount rows and drop drag/focus state; order re-runs focus once the moved row commits
  useEffect(() => {
    // React moves the row's node, which can drop focus on the way.
    if (movedId.current) handles.current.get(movedId.current)?.focus();
    movedId.current = null;
  }, [order, handles, movedId]);
}
