"use client";

import { type RefObject, useEffect } from "react";

/** Room above a message the thread opens at, so its first line is not on the edge. */
const LANDED_INSET_PX = 16;

/**
 * Scrolls the SEO chat thread container to its end while following a new
 * question, or to the top of the element `startAt` selects (the latest
 * `<article>` when a sent reply lands, or a newest report).
 */
export function useSeoChatThreadScroll(
  thread: RefObject<HTMLDivElement | null>,
  follow: string,
  startAt: string | null,
  active = true,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: DOM scrollTop/scrollHeight/offsetTop require the committed thread after async React Query turns render, and keying the container would remount the thread and drop focus/scroll; follow intentionally re-runs scroll when the newest turn or pending state changes
  useEffect(() => {
    const box = thread.current;
    if (!box || !active) return;
    const start = startAt ? box.querySelector<HTMLElement>(startAt) : null;
    box.scrollTop = start
      ? start.offsetTop - LANDED_INSET_PX
      : box.scrollHeight;
  }, [follow, startAt, active, thread]);
}
