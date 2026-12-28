"use client";

import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import {
  RAIL_COLLAPSED_ATTRIBUTE,
  RAIL_COLLAPSED_STORAGE_KEY,
} from "@/lib/ui-preferences/rail-collapsed";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function read() {
  try {
    return localStorage.getItem(RAIL_COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Desktop icon-rail collapse, persisted per browser; SSR starts expanded. */
export function useRailCollapsed(): readonly [boolean, () => void] {
  const collapsed = useSyncExternalStore(subscribe, read, () => false);

  // Reads storage, not `collapsed`: the hydration pass is always `false` and
  // would drop the mark the boot script set before paint.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `collapsed` is the trigger.
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute(RAIL_COLLAPSED_ATTRIBUTE, read());
  }, [collapsed]);

  const toggle = useCallback(() => {
    try {
      localStorage.setItem(RAIL_COLLAPSED_STORAGE_KEY, read() ? "0" : "1");
    } catch {}
    for (const listener of listeners) listener();
  }, []);

  return [collapsed, toggle] as const;
}
