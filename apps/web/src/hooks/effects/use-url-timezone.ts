"use client";

import { isValidTimezone } from "@sokosumi/utils";
import { parseAsString, useQueryState } from "nuqs";
import { useEffect, useEffectEvent } from "react";
import { getDefaultTimezone } from "@/lib/schedules/timezones";

/**
 * Returns the zone a calendar shows: the URL's, or the browser's when the URL
 * has none. When the server rendered in another zone, asks it again with the
 * browser's in the URL, on mount or Activity reveal. When the zones agree the
 * URL stays as it is, so the page is not rendered a second time.
 *
 * `renderedTimezone` is the zone the server computed the page's items and
 * range in.
 */
export function useUrlTimezone(renderedTimezone: string | undefined): string {
  const [urlTimezone, setUrlTimezone] = useQueryState(
    "timezone",
    parseAsString,
  );
  const hasTimezone = isValidTimezone(urlTimezone);
  const timeZone = hasTimezone ? urlTimezone : getDefaultTimezone();

  const normalizeTimezone = useEffectEvent(() => {
    if (!hasTimezone && timeZone !== renderedTimezone) {
      void setUrlTimezone(timeZone, { shallow: false });
    }
  });

  useEffect(() => {
    normalizeTimezone();
  }, []);

  return timeZone;
}
