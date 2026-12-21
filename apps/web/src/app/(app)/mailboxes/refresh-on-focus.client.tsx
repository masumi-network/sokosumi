"use client";

import { useRouter } from "next/navigation";
import { useRef } from "react";
import { useEventListener } from "@/hooks/effects/use-event-listener";

/** A tab return refreshes at most once per 30 s (docs/agents/web-ui.md). */
export const RETURN_REFRESH_THROTTLE_MS = 30_000;

/** Mailbox pages read fresh on window focus (spec, UI). */
export function RefreshOnFocus() {
  const router = useRouter();
  const refreshedAt = useRef(Number.NEGATIVE_INFINITY);
  useEventListener("window", "focus", () => {
    if (Date.now() - refreshedAt.current < RETURN_REFRESH_THROTTLE_MS) return;
    refreshedAt.current = Date.now();
    router.refresh();
  });
  return null;
}
