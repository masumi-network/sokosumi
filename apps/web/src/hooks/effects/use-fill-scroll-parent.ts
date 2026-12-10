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
 * Sizes `box` to fill its scroll container from where the box starts to the
 * container's bottom padding, so a page opened at its top ends with the box.
 * Re-measures when the container or anything above the box changes size.
 */
export function useFillScrollParent(
  box: RefObject<HTMLElement | null>,
  minHeightPx: number,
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
      const top =
        element.getBoundingClientRect().top -
        parent.getBoundingClientRect().top -
        parent.clientTop +
        parent.scrollTop;
      const bottomPadding = Number.parseFloat(
        getComputedStyle(parent).paddingBottom,
      );
      const height = Math.max(
        minHeightPx,
        parent.clientHeight - top - bottomPadding,
      );
      element.style.height = `${Math.floor(height)}px`;
    },
    { immediate: true, observeChildren: true },
  );
}
