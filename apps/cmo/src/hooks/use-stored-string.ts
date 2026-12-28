"use client";

import { useCallback, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function readStoredString(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * One value kept in this browser's storage, shared by every component that
 * reads the same key and kept in step across tabs. The server renders null.
 */
export function useStoredString(
  key: string,
): [string | null, (next: string | null) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => readStoredString(key),
    () => null,
  );
  const setValue = useCallback(
    (next: string | null) => {
      try {
        if (next === null) localStorage.removeItem(key);
        else localStorage.setItem(key, next);
      } catch {
        // Storage refused (private mode): the choice lasts until reload.
      }
      for (const notify of listeners) notify();
    },
    [key],
  );
  return [value, setValue];
}
