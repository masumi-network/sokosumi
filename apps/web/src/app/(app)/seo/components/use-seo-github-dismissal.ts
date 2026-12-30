"use client";

import { useSyncExternalStore } from "react";

const DISMISSED_PREFIX = "sokosumi.seo.github-suggestion-dismissed";

const listeners = new Set<() => void>();
/** Dismissals that blocked storage could not keep: they hold until reload. */
const unsaved = new Set<string>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function isDismissed(key: string): boolean {
  if (unsaved.has(key)) return true;
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

/**
 * One dismissal per member and workspace in this browser, shared by the Audit
 * list and every workspace. The server counts as dismissed, so a dismissed
 * suggestion never flashes before hydration.
 */
export function useSeoGithubDismissal(viewer: string) {
  const key = `${DISMISSED_PREFIX}:${viewer}`;
  const dismissed = useSyncExternalStore(
    subscribe,
    () => isDismissed(key),
    () => true,
  );
  function dismiss() {
    try {
      window.localStorage.setItem(key, "1");
    } catch {
      unsaved.add(key);
    }
    for (const listener of listeners) listener();
  }
  return { dismissed, dismiss };
}
