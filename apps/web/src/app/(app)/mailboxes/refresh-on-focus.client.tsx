"use client";

import { useRouter } from "next/navigation";
import { useRef } from "react";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { hasSearch } from "./[id]/list-query";

/** A tab return refreshes at most once per 30 s (docs/agents/web-ui.md). */
export const RETURN_REFRESH_THROTTLE_MS = 30_000;

const OPEN_DIALOG =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], dialog[open]';

/**
 * Mailbox pages read fresh on window focus (spec, UI), but not while the tab
 * is hidden or under an open dialog, whose content a refresh could reset, or
 * while a search is shown: each one asks Resend anew.
 */
export function RefreshOnFocus() {
  const router = useRouter();
  const refreshedAt = useRef(Number.NEGATIVE_INFINITY);
  useEventListener("window", "focus", () => {
    if (Date.now() - refreshedAt.current < RETURN_REFRESH_THROTTLE_MS) return;
    if (
      document.visibilityState !== "visible" ||
      document.querySelector(OPEN_DIALOG) ||
      hasSearch(window.location.search)
    )
      return;
    refreshedAt.current = Date.now();
    router.refresh();
  });
  return null;
}
