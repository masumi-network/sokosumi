"use client";

import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";

const KEY = "sokosumi:rail-collapsed";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function read() {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/** Desktop icon-rail collapse, persisted per browser; SSR starts expanded. */
export function useRailCollapsed(): readonly [boolean, () => void] {
  const collapsed = useSyncExternalStore(subscribe, read, () => false);

  useLayoutEffect(() => {
    document
      .querySelector<HTMLElement>("[data-app-shell]")
      ?.style.setProperty(
        "--app-rail-width",
        collapsed ? "calc(var(--spacing) * 12)" : "",
      );
  }, [collapsed]);

  const toggle = useCallback(() => {
    try {
      localStorage.setItem(KEY, read() ? "0" : "1");
    } catch {}
    for (const listener of listeners) listener();
  }, []);

  return [collapsed, toggle] as const;
}
