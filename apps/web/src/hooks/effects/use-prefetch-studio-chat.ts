"use client";

import { useEffect } from "react";

let studioChatPromise: Promise<
  typeof import("@/app/projects/components/image-studio/studio-chat")
> | null = null;

/**
 * Loads `StudioChat` (and its `eve/react` dependency) on demand, clearing the
 * cached promise on rejection so a subsequent open or retry can recover.
 */
export function loadStudioChat() {
  studioChatPromise ??= import(
    "@/app/projects/components/image-studio/studio-chat"
  ).catch((error) => {
    studioChatPromise = null;
    throw error;
  });
  return studioChatPromise;
}

export function preloadStudioChat() {
  void loadStudioChat().catch(() => {});
}

/**
 * Warms the lazy `StudioChat` chunk once the browser is idle while the
 * assistant is available, falling back to a 2s timeout when
 * `requestIdleCallback` is unavailable.
 */
export function usePrefetchStudioChat(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(() => preloadStudioChat(), {
        timeout: 2000,
      });
      return () => window.cancelIdleCallback(handle);
    }
    const timeout = window.setTimeout(() => preloadStudioChat(), 2000);
    return () => window.clearTimeout(timeout);
  }, [enabled]);
}
