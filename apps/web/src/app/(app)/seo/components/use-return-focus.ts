import { type RefObject, useRef } from "react";
import { SEO_DIALOG_CONTENT_SELECTOR } from "./seo-scroll-dialog";

/**
 * Focus for a step that opens over a dialog from state, without a Radix trigger: it goes back to the control that
 * opened the step, or to the dialog where that control is gone (a connected account hides its connect button).
 */
export function useReturnFocus(within: RefObject<HTMLElement | null>) {
  const opener = useRef<HTMLElement | null>(null);
  return {
    remember() {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement ? active : null;
    },
    restore() {
      requestAnimationFrame(() => {
        const target =
          opener.current?.isConnected &&
          within.current?.contains(opener.current)
            ? opener.current
            : within.current?.closest<HTMLElement>(SEO_DIALOG_CONTENT_SELECTOR);
        target?.focus();
      });
    },
  };
}
