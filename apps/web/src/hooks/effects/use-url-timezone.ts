"use client";

import { isValidTimezone } from "@sokosumi/utils";
import { parseAsString, useQueryState } from "nuqs";
import { useEffect, useEffectEvent } from "react";
import { getDefaultTimezone } from "@/lib/schedules/timezones";

/**
 * Puts the browser's zone in a calendar URL that has none.
 * Returns the effective zone during render and normalizes an invalid or
 * missing URL zone on mount or Activity reveal.
 *
 * The write is shallow when the server already rendered in that zone, so the
 * page is not rendered a second time. Otherwise it asks the server again:
 * its first render was in another zone.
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
    if (!hasTimezone) {
      void setUrlTimezone(timeZone, { shallow: timeZone === renderedTimezone });
    }
  });

  useEffect(() => {
    normalizeTimezone();
  }, []);

  return timeZone;
}
