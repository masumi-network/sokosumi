"use client";

import { useEffect, useEffectEvent } from "react";

/**
 * Browser URL: fills the page's shared search from the query the page was
 * opened with. Runs again when `<Activity>` shows the page, because hiding it
 * empties the field.
 */
export function useSeedPageSearch(
  urlQuery: string,
  setQuery: ((value: string) => void) | undefined,
): void {
  const seed = useEffectEvent(() => {
    if (urlQuery) setQuery?.(urlQuery);
  });

  useEffect(() => {
    seed();
  }, []);
}
