"use client";

import { useSyncExternalStore } from "react";

let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

function setSlot(node: HTMLElement | null) {
  if (node === slot) return;
  slot = node;
  for (const listener of listeners) listener();
}

/** The place under the Calendar rows where the Calendar page draws its own filters. */
export function CalendarSidebarSlot() {
  return <div data-testid="calendar-sidebar-slot" ref={setSlot} />;
}

/** The slot's element once the sidebar has mounted it; null on the server and on phones. */
export function useCalendarSidebarSlot(): HTMLElement | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => slot,
    () => null,
  );
}
