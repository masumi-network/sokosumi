"use client";

import { useEffect } from "react";

/** Toasts rise from the same corner: this keeps them over the button (its height plus both gaps). */
const SEO_TOAST_BOTTOM_OFFSET = "76px";

/** Marks the root while the button shows: seo-ask-button.css keys the scroll room under it on this. */
export const SEO_ASK_BUTTON_ROOT_ATTRIBUTE = "data-seo-ask-button";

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
