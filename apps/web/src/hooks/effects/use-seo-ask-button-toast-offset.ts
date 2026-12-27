"use client";

import { useEffect } from "react";

/** Marks the root while the SEO sticky tab bar shows: seo-ask-button.css keys top scroll padding on this. */
export const SEO_STICKY_TABS_ROOT_ATTRIBUTE = "data-seo-sticky-tabs";

let activeStickyTabBars = 0;

/**
 * Sets `data-seo-sticky-tabs` on `document.documentElement` while the SEO workspace sticky
 * tab bar is visible so `main[data-app-main]` reserves top scroll padding across all tabs.
 */
export function useSeoStickyTabsScrollPadding(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    activeStickyTabBars += 1;
    root.setAttribute(SEO_STICKY_TABS_ROOT_ATTRIBUTE, "");
    return () => {
      activeStickyTabBars -= 1;
      if (activeStickyTabBars > 0) return;
      root.removeAttribute(SEO_STICKY_TABS_ROOT_ATTRIBUTE);
    };
  }, [active]);
}
