"use client";

import { type RefObject, useEffect } from "react";

/**
 * Keeps `--suggest-room` on the composer's wrap matched to the room the
 * suggestion chips take: their rows plus the gap under them
 * (`--suggest-gap`). The field grows by exactly that much while the chips
 * fold away, so the composer keeps its height. The chips' own boxes are
 * measured, not the row, so a fold under way never skews the number.
 */
export function useSuggestRoom(
  ref: RefObject<HTMLElement | null>,
  chips: string,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new set of chips needs observing; the measure itself reads the DOM.
  useEffect(() => {
    const node = ref.current;
    const wrap = node?.parentElement;
    if (!node || !wrap) return;

    const update = () => {
      let top = Number.POSITIVE_INFINITY;
      let bottom = Number.NEGATIVE_INFINITY;
      for (const chip of node.children) {
        const box = chip.getBoundingClientRect();
        top = Math.min(top, box.top);
        bottom = Math.max(bottom, box.bottom);
      }
      const rows = bottom > top ? Math.ceil(bottom - top) : 0;
      const gap =
        Number.parseFloat(
          getComputedStyle(wrap).getPropertyValue("--suggest-gap"),
        ) || 0;
      wrap.style.setProperty("--suggest-room", `${rows ? rows + gap : 0}px`);
    };

    update();

    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(node);
    for (const chip of node.children) observer?.observe(chip);

    // The number stays when the chips change: dropping it would restart a
    // fold under way. The next update writes the new one.
    return () => observer?.disconnect();
  }, [ref, chips]);
}
