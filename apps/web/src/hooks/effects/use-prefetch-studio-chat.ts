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
 * Starts warming the lazy `StudioChat` chunk as soon as Studio is interactive
 * (after hydration/commit, off the initial bundle's critical path) while the
 * assistant is available for the active project.
 */
export function usePrefetchStudioChat(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    preloadStudioChat();
  }, [enabled]);
}
