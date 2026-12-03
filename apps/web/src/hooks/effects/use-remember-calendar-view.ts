"use client";

import { useEffect } from "react";

const KEY = "sokosumi.calendar.view";

/** Remembers the Calendar's view (day, week, month…) each time it is on screen. */
export function useRememberCalendarView(pathname: string, view: string | null) {
  useEffect(() => {
    if (pathname !== "/calendar" || !view) return;
    try {
      localStorage.setItem(KEY, view);
    } catch {
      // Storage blocked: the Calendar then opens on its default view.
    }
  }, [pathname, view]);
}

/** `/calendar` on the view the person last used; the page's own default without one. */
export function lastCalendarPath(): string {
  try {
    const view = localStorage.getItem(KEY);
    return view ? `/calendar?view=${encodeURIComponent(view)}` : "/calendar";
  } catch {
    return "/calendar";
  }
}
