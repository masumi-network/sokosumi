"use client";

import { useEffect } from "react";

/** Toasts rise from the same corner: this keeps them over the button (its height plus both gaps). */
const SEO_TOAST_BOTTOM_OFFSET =
  "calc(max(1.5rem, env(safe-area-inset-bottom)) + 3.25rem)";

/** Marks the root while the button shows: seo-ask-button.css keys the scroll room under it on this. */
export const SEO_ASK_BUTTON_ROOT_ATTRIBUTE = "data-seo-ask-button";

/** Marks the root while the SEO sticky tab bar shows: seo-ask-button.css keys top scroll padding on this. */
export const SEO_STICKY_TABS_ROOT_ATTRIBUTE = "data-seo-sticky-tabs";

/**
 * Sets `--toast-bottom-offset` on `document.documentElement` while the SEO
 * ask button is mounted so toasts clear it, removing the property on cleanup.
 * The root marker follows the same effect, so a route that Activity hides takes it away too.
 * Both stay while any other button still shows.
 */
let activeButtons = 0;

export function useSeoAskButtonToastOffset(): void {
  useEffect(() => {
    const root = document.documentElement;
    activeButtons += 1;
    root.style.setProperty("--toast-bottom-offset", SEO_TOAST_BOTTOM_OFFSET);
    root.setAttribute(SEO_ASK_BUTTON_ROOT_ATTRIBUTE, "");
    return () => {
      activeButtons -= 1;
      // Another shown button still needs both.
      if (activeButtons > 0) return;
      root.style.removeProperty("--toast-bottom-offset");
      root.removeAttribute(SEO_ASK_BUTTON_ROOT_ATTRIBUTE);
    };
  }, []);
}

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
