"use client";

import { type RefObject, useEffect } from "react";

/**
 * Keeps `--cookie-bar-h` on `document.body` matched to the consent banner's
 * real rendered height so sticky onboarding actions stay clear across wrapping,
 * text zoom, and safe-area insets.
 */
export function useCookieBarHeight(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    const body = document.body;
    if (!active) {
      body.style.removeProperty("--cookie-bar-h");
      return;
    }

    const node = ref.current;
    if (!node) return;

    const update = () => {
      const measured = Math.ceil(
        node.getBoundingClientRect().height || node.offsetHeight,
      );
      if (measured > 0) {
        body.style.setProperty("--cookie-bar-h", `${measured}px`);
      }
    };

    update();

    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(node);
    window.addEventListener("resize", update);

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
      body.style.removeProperty("--cookie-bar-h");
    };
  }, [ref, active]);
}
