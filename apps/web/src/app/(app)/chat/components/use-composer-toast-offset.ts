"use client";

import type { RefObject } from "react";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useResizeObserver } from "@/hooks/effects/use-resize-observer";

/** Space between a toast and the composer under it. */
const TOAST_GAP_PX = 8;

/**
 * Keeps toasts just above the composer (incl. mobile keyboard). Pass a null
 * form where the composer does not sit at the foot of the page.
 */
export function useComposerToastOffset(
  form: HTMLFormElement | null,
  formRef: RefObject<HTMLFormElement | null>,
) {
  const updateToastOffset = () => {
    if (!form || formRef.current !== form || !form.isConnected) {
      return;
    }
    const top = form.getBoundingClientRect().top;
    document.documentElement.style.setProperty(
      "--toast-bottom-offset",
      `${Math.max(0, window.innerHeight - top) + TOAST_GAP_PX}px`,
    );
  };
  useResizeObserver(form, updateToastOffset, { immediate: true });
  useEventListener(form ? "window" : null, "resize", updateToastOffset);
  useEventListener(
    form ? window.visualViewport : null,
    "resize",
    updateToastOffset,
  );
}
