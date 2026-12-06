"use client";

import { type RefObject, useEffect, useRef } from "react";

export function useSeoWorklistFocus(
  root: RefObject<HTMLDivElement | null>,
  filterLine: RefObject<HTMLFieldSetElement | null>,
  list: RefObject<HTMLUListElement | null>,
  /** A jump from another tab: "strategy" lands on the strategy group, "list" on the first row. */
  focusStrategy: false | "strategy" | "list",
  onFocusHandled: () => void,
  /** A row that comes back to the list, by its action key; the list gives it the focus once it shows. */
  returned?: { key: string | null; handled: () => void },
  /** A row highlighted from an Agent/Chat action popup (may be active or inside the dismissed fold). */
  highlighted?: { key: string | null; handled: () => void },
) {
  // Read in each render, before its commit: a new check can take away the filter, the row or the whole filter
  // line that has the focus.
  const hadFocus = useRef(false);
  hadFocus.current = Boolean(root.current?.contains(document.activeElement));
  // A focus that left with its control goes to All, or to the first row when the filter line left too.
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
      target?.scrollIntoView?.({ block: "nearest" });
      target?.focus({ preventScroll: true });
      onFocusHandled();
      return;
    }
    if (highlighted?.key) {
      const row = root.current?.querySelector<HTMLElement>(
        `[data-action-key="${highlighted.key}"]`,
      );
      if (row) {
        row.scrollIntoView?.({ block: "center" });
        row.focus({ preventScroll: true });
      }
      highlighted.handled();
      return;
    }
    if (returned?.key) {
      const row = list.current?.querySelector<HTMLElement>(
        `[data-action-key="${returned.key}"]`,
      );
      if (row) {
        row.focus({ preventScroll: true });
        returned.handled();
      }
      return;
    }
    if (!hadFocus.current || document.activeElement !== document.body) return;
    hadFocus.current = false;
    (
      filterLine.current?.querySelector<HTMLButtonElement>("button") ??
      list.current?.querySelector<HTMLElement>("button, summary")
    )?.focus();
  });
}
