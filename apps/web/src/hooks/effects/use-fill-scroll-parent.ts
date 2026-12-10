"use client";

import { type RefObject, useCallback } from "react";
import { useLayoutResizeObserver } from "@/hooks/effects/use-resize-observer";

function scrollParentOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * Sizes `box` to `share` of the visible height of its scroll container,
 * inside its padding, so a box that starts low on the page is still most of
 * a screen tall once scrolled to, and the page around it stays in reach of
 * the wheel. Re-measures when the container changes size.
 */
export function useFillScrollParent(
  box: RefObject<HTMLElement | null>,
  minHeightPx: number,
  share = 1,
): void {
  const targets = useCallback(() => {
    const element = box.current;
    const parent = element ? scrollParentOf(element) : null;
    return parent ? [parent] : [];
  }, [box]);
  useLayoutResizeObserver(
    targets,
    () => {
      const element = box.current;
      const parent = element ? scrollParentOf(element) : null;
      if (!element || !parent) return;
      const { paddingTop, paddingBottom } = getComputedStyle(parent);
      const height = Math.max(
        minHeightPx,
        (parent.clientHeight -
          Number.parseFloat(paddingTop) -
          Number.parseFloat(paddingBottom)) *
          share,
      );
      element.style.height = `${Math.floor(height)}px`;
    },
    { immediate: true },
  );
}
