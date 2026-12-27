"use client";

import { type RefObject, useEffect, useRef } from "react";

/** Recover only focus lost with a portal or the previous tab. A deliberate destination wins. */
export function useSeoNavigationFocus(
  opener: RefObject<HTMLElement | null>,
  bar: RefObject<HTMLDivElement | null>,
  dialogOpen: boolean,
  tab: string,
  loadingScope: boolean,
) {
  const prior = useRef({ dialogOpen, tab });
  useEffect(() => {
    const previous = prior.current;
    if (!loadingScope) prior.current = { dialogOpen, tab };
    if (dialogOpen || loadingScope) return;
    if (previous.tab !== tab) {
      // The old panel can keep focus until Radix unmounts it. Let more specific jumps land first.
      const frame = requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const current = bar.current?.querySelector<HTMLElement>(
          '[role="tab"][aria-selected="true"]',
        );
        current?.focus({ preventScroll: true });
        // A cross-tab link may start several screens below the tabs.
        // Leave arrow-key navigation and explicit row jumps alone.
        bar.current
          ?.closest('[data-slot="tabs"]')
          ?.scrollIntoView?.({ block: "start" });
      });
      return () => cancelAnimationFrame(frame);
    }
    if (
      previous.dialogOpen &&
      opener.current?.isConnected &&
      document.activeElement === document.body
    ) {
      opener.current.focus();
    }
  }, [bar, opener, dialogOpen, tab, loadingScope]);
}
