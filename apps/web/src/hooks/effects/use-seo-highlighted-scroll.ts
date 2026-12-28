"use client";

import { type RefObject, useEffect } from "react";

/** Scrolls a highlighted priority plan step into view when jumped to from the Agent/Chat popup. */
export function useSeoHighlightedScroll(
  root: RefObject<HTMLElement | null>,
  highlightedKey: string | null | undefined,
) {
  useEffect(() => {
    if (!highlightedKey) return;
    const target = root.current?.querySelector<HTMLElement>(
      '[data-highlighted="true"]',
    );
    if (!target) return;
    target.scrollIntoView?.({ block: "center" });
    (target.querySelector<HTMLElement>("summary, button, a") ?? target).focus({
      preventScroll: true,
    });
  }, [root, highlightedKey]);
}
