"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";

import {
  DETECTED_TIME_FORMAT_COOKIE_NAME,
  detectBrowserTimeFormat,
  readTimeFormatCookie,
  serializeDetectedTimeFormatCookie,
  TIME_FORMAT_COOKIE_NAME,
} from "@/i18n/time-format";
import {
  serializeTimeZoneCookie,
  TIME_ZONE_COOKIE_NAME,
} from "@/i18n/time-zone";
import { getDefaultTimezone } from "@/lib/schedules/timezones";

// Auth routes render no server-formatted dates or times. Writing the cookies
// silently on mount keeps them warm for the post-sign-in load without paying
// an extra RSC refresh mid-load.
const TIME_SYNC_NO_REFRESH_PREFIXES = [
  "/signin",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/oauth",
  "/auth",
] as const;

function skipsTimeSyncRefresh(pathname: string | null): boolean {
  if (!pathname) {
    return false;
  }
  return TIME_SYNC_NO_REFRESH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function readDetectedTimeFormat() {
  return readTimeFormatCookie(
    document.cookie,
    DETECTED_TIME_FORMAT_COOKIE_NAME,
  );
}

/**
 * Keeps the browser's IANA time zone and detected 12h/24h time format cookies
 * current, coalescing any required `router.refresh()` into a single request
 * and skipping refreshes on auth routes where no times are displayed.
 */
export function useBrowserTimeSync(renderedTimeZone: string | undefined): void {
  const router = useRouter();
  const pathname = usePathname();
  const pendingFormatRefreshRef = useRef(false);
  const refreshRouter = useEffectEvent(() => {
    router.refresh();
  });

  useEffect(() => {
    let timeZoneNeedsRefresh = false;
    const browserTimeZone = getDefaultTimezone();
    if (browserTimeZone !== renderedTimeZone) {
      document.cookie = serializeTimeZoneCookie(browserTimeZone);
      timeZoneNeedsRefresh = document.cookie
        .split("; ")
        .some((part) => part.startsWith(`${TIME_ZONE_COOKIE_NAME}=`));
    }

    const browserTimeFormat = detectBrowserTimeFormat();
    if (readDetectedTimeFormat() !== browserTimeFormat) {
      document.cookie = serializeDetectedTimeFormatCookie(browserTimeFormat);
      const rendersAuto =
        readTimeFormatCookie(document.cookie, TIME_FORMAT_COOKIE_NAME) === null;
      if (rendersAuto && readDetectedTimeFormat() === browserTimeFormat) {
        pendingFormatRefreshRef.current = true;
      }
    }

    if (skipsTimeSyncRefresh(pathname)) {
      return;
    }

    if (timeZoneNeedsRefresh || pendingFormatRefreshRef.current) {
      pendingFormatRefreshRef.current = false;
      refreshRouter();
    }
  }, [renderedTimeZone, pathname]);
}
