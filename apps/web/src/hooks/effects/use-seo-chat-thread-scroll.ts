"use client";

import { type RefObject, useEffect } from "react";

/** Room above a reply that just landed, so its question is not on the edge. */
const LANDED_INSET_PX = 16;

/**
 * Scrolls the SEO chat thread container to its end while following a new
 * question, or to the top of the latest `<article>` when a sent reply lands.
 */
export function useSeoChatThreadScroll(
  thread: RefObject<HTMLDivElement | null>,
  follow: string,
  landed: boolean,
  active = true,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: DOM scrollTop/scrollHeight/offsetTop require the committed thread after async React Query turns render, and keying the container would remount the thread and drop focus/scroll; follow intentionally re-runs scroll when the newest turn or pending state changes
  useEffect(() => {
    const box = thread.current;
    if (!box || !active) return;
    const last = box.querySelector<HTMLElement>("article:last-of-type");
    box.scrollTop =
      landed && last ? last.offsetTop - LANDED_INSET_PX : box.scrollHeight;
  }, [follow, landed, active, thread]);
}
