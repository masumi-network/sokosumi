"use client";

import { type RefObject, useEffect } from "react";

/**
 * Moves focus to the SEO focus-handoff status target when a handoff is armed,
 * the line is visible, and focus fell to `document.body`.
 */
export function useSeoFocusHandoffTarget(
  handoff: RefObject<boolean>,
  target: RefObject<HTMLParagraphElement | null>,
  key: unknown,
  hidden: boolean,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: DOM focus cannot run in render, cause changes can arrive asynchronously and remove the focused control at commit, and keying the role="status" node would remount the live region and break screen reader announcements; key intentionally re-runs focus handoff when the cause changes while visible
  useEffect(() => {
    if (!handoff.current || hidden) return;
    handoff.current = false;
    // The page stays where the reader scrolled it.
    if (document.activeElement === document.body)
      target.current?.focus({ preventScroll: true });
  }, [key, hidden, handoff, target]);
}
