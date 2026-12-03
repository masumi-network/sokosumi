"use client";

import { useTimeZone } from "next-intl";

import { useBrowserTimeSync } from "@/hooks/effects/use-browser-time-sync";

/**
 * Keeps the server-side render time zone and Auto time format in step with the
 * browser's. Writes both cookies on mount, skips refreshing on auth routes
 * (which display no times), and coalesces any required refresh elsewhere into
 * a single `router.refresh()`.
 */
export function BrowserTimeSync() {
  const renderedTimeZone = useTimeZone();

  useBrowserTimeSync(renderedTimeZone);

  return null;
}
