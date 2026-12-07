"use client";

import { type RefObject, useEffect } from "react";

// Where someone is working: leave focus there.
const KEEP_FOCUS_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], input, textarea, select, [contenteditable="true"]';

// Tasks pages with a focused h1: the board, a task, Archived and an archived
// task. Not Edit.
const TASK_PAGE_PATH = /^\/tasks(?:\/archived)?(?:\/[^/]+)?\/?$/;

let firstHeading = true;

/**
 * True for the first heading of a document that was loaded at a Tasks page
 * URL (refresh, new tab, pasted link). Reading starts at the top there
 * anyway, and moving focus would only draw the ring as a box around the
 * title. Every later task this document opens moves focus as usual.
 */
function isFreshTaskPageLoad(): boolean {
  if (!firstHeading) return false;
  firstHeading = false;
  const [entry] = performance.getEntriesByType("navigation");
  return entry ? TASK_PAGE_PATH.test(new URL(entry.name).pathname) : false;
}

/**
 * Focuses `TaskTitleHeading` once per `focusKey` with `preventScroll` on client
 * navigation, skipping a fresh Tasks-URL load and active controls matching
 * `KEEP_FOCUS_SELECTOR`.
 */
export function useTaskTitleHeadingFocus(
  heading: RefObject<HTMLHeadingElement | null>,
  focusKey: string,
): void {
  // Once per task, not on every re-render: a rename or a status change must
  // not pull focus away from the control someone is using.
  // biome-ignore lint/correctness/useExhaustiveDependencies: focusKey intentionally re-runs heading focus once per navigated task
  useEffect(() => {
    if (isFreshTaskPageLoad()) return;
    if (document.activeElement?.closest(KEEP_FOCUS_SELECTOR)) return;
    heading.current?.focus({ preventScroll: true });
  }, [focusKey, heading]);
}
