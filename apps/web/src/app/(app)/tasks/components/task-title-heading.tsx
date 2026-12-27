"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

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

/** Ref of a Tasks page's h1: moves focus to it once, on arrival. */
export function focusHeadingOnMount(node: HTMLHeadingElement | null): void {
  if (!node) return;
  if (isFreshTaskPageLoad()) return;
  if (document.activeElement?.closest(KEEP_FOCUS_SELECTOR)) return;
  node.focus({ preventScroll: true });
}

/**
 * The task page's h1. Next announces a client navigation by the page title
 * only if it has changed by the time the page commits, and the task's title
 * streams in later, so opening a task was often silent. Focusing the heading
 * once per task makes screen readers read the task name every time. The
 * board and Archived use it the same way, keyed by page.
 */
export function TaskTitleHeading({
  focusKey,
  title,
  className,
}: {
  focusKey: string;
  title: ReactNode;
  className?: string;
}) {
  // Once per task, not on every re-render: keying the heading by focusKey
  // runs the ref callback on navigation so a rename or a status change must
  // not pull focus away from the control someone is using.
  return (
    <h1
      key={focusKey}
      ref={focusHeadingOnMount}
      tabIndex={-1}
      // Ring only for keyboard users, like the SEO verdict heading, with a
      // gap so the title never reads as a text field.
      className={cn(
        "focus-visible:outline-ring rounded-sm text-xl leading-tight font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2",
        className,
      )}
    >
      {title}
    </h1>
  );
}
