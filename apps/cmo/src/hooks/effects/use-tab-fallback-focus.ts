"use client";

import { type RefObject, useEffect, useRef } from "react";

interface TabFallbackFocusOptions {
  /** Increments each time the selected tab disappears and falls back. */
  fallbackCount: number;
  /** Whether the tab region is currently interactive (not inert/collapsed). */
  enabled: boolean;
  /** The tablist element containing the tab buttons. */
  tabListRef: RefObject<HTMLElement | null>;
  /** The active tabpanel element whose contents swap when the tab changes. */
  panelRef: RefObject<HTMLElement | null>;
  /** The fallback tab button to focus when the removed tab or panel held focus. */
  fallbackTabRef: RefObject<HTMLButtonElement | null>;
}

/**
 * Restores keyboard focus to the fallback tab when a live update removes the
 * selected tab while focus was on that tab or inside its panel. Never steals
 * focus when the user was focused elsewhere or had blurred to the document.
 */
export function useTabFallbackFocus({
  fallbackCount,
  enabled,
  tabListRef,
  panelRef,
  fallbackTabRef,
}: TabFallbackFocusOptions): void {
  const focusedInsideRef = useRef(false);
  const handledFallbackRef = useRef(0);

  useEffect(() => {
    const inside = (node: EventTarget | null): boolean =>
      node instanceof Node &&
      (Boolean(tabListRef.current?.contains(node)) ||
        Boolean(panelRef.current?.contains(node)));

    focusedInsideRef.current = inside(document.activeElement);

    const onFocusIn = (event: FocusEvent) => {
      focusedInsideRef.current = inside(event.target);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node) {
        focusedInsideRef.current = inside(event.relatedTarget);
        return;
      }
      // Removing a focused node drops activeElement without a real blur in
      // browsers; if a DOM engine still fires focusout on detach, ignore it
      // once the node is disconnected so the fallback effect still restores focus.
      if (event.target instanceof Node && event.target.isConnected) {
        focusedInsideRef.current = false;
      }
    };

    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, [tabListRef, panelRef]);

  useEffect(() => {
    if (fallbackCount === handledFallbackRef.current) return;
    handledFallbackRef.current = fallbackCount;
    if (!enabled || !focusedInsideRef.current) return;
    const active = document.activeElement;
    if (
      active === null ||
      active === document.body ||
      active === document.documentElement ||
      !active.isConnected ||
      Boolean(panelRef.current?.contains(active))
    ) {
      fallbackTabRef.current?.focus({ preventScroll: true });
    }
  }, [fallbackCount, enabled, panelRef, fallbackTabRef]);
}
