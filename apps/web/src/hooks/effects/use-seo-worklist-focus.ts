"use client";

import { type RefObject, useEffect, useEffectEvent, useRef } from "react";

/**
 * Synchronizes DOM focus in the SEO worklist with strategy jumps, highlighted rows,
 * restored rows, and lost-focus recovery when the focused row unmounts.
 */
export function useSeoWorklistFocus(
  root: RefObject<HTMLDivElement | null>,
  list: RefObject<HTMLUListElement | null>,
  /** A jump from another tab: "strategy" lands on the strategy group, "list" on the first row. */
  focusStrategy: false | "strategy" | "list",
  onFocusHandled: () => void,
  /** A row that comes back to the list, by its action key; the list gives it the focus once it shows. */
  returned?: { key: string | null; handled: () => void },
  /** A row highlighted from an Agent/Chat action popup (may be active or inside the dismissed fold). */
  highlighted?: { key: string | null; handled: () => void },
) {
  // Read in each render, before its commit: a new check can take away the row that has the focus.
  const hadFocus = useRef(false);
  const hasFocus = Boolean(root.current?.contains(document.activeElement));
  hadFocus.current = hasFocus;
  const highlightedKey = highlighted?.key ?? null;
  const returnedKey = returned?.key ?? null;
  // Advance only while focus is inside the worklist or a restored row is waiting to mount.
  const domSyncTick = useRef(0);
  if (hasFocus || returnedKey) domSyncTick.current += 1;
  const syncVersion = domSyncTick.current;
  const lastSyncVersion = useRef(0);
  const handleFocus = useEffectEvent(onFocusHandled);
  const handleHighlighted = useEffectEvent(() => highlighted?.handled());
  const handleReturned = useEffectEvent(() => returned?.handled());
  // A focus that left with its row goes to the first row.
  useEffect(() => {
    if (focusStrategy) {
      // A check without strategy rows: the jump lands on the first row of the list.
      const target =
        (focusStrategy === "strategy"
          ? list.current?.querySelector<HTMLButtonElement>(
              "[data-strategy-row] button",
            )
          : null) ??
        list.current?.querySelector<HTMLElement>("button, summary");
      target?.scrollIntoView?.({
        block: focusStrategy === "list" ? "center" : "nearest",
      });
      target?.focus({ preventScroll: true });
      handleFocus();
      return;
    }
    if (highlightedKey) {
      const row = root.current?.querySelector<HTMLElement>(
        `[data-action-key="${CSS.escape(highlightedKey)}"]`,
      );
      if (row) {
        row.scrollIntoView?.({ block: "center" });
        row.focus({ preventScroll: true });
      }
      handleHighlighted();
      return;
    }
    if (syncVersion === lastSyncVersion.current) return;
    lastSyncVersion.current = syncVersion;
    if (returnedKey) {
      const row = list.current?.querySelector<HTMLElement>(
        `[data-action-key="${CSS.escape(returnedKey)}"]`,
      );
      if (row) {
        row.focus({ preventScroll: true });
        handleReturned();
      }
      return;
    }
    if (!hadFocus.current || document.activeElement !== document.body) return;
    hadFocus.current = false;
    list.current?.querySelector<HTMLElement>("button, summary")?.focus();
  }, [root, list, focusStrategy, highlightedKey, returnedKey, syncVersion]);
}
