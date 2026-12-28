"use client";

import { useEffect, useRef } from "react";

/**
 * Automatically discovers Trend Radar accounts once per mount when the
 * watchlist loads empty. Stops after one attempt so an intentionally emptied
 * watchlist or offline search falls back to the manual Find accounts button
 * instead of looping.
 */
export function useAutoDiscoverTrends(enabled: boolean, run: () => void): void {
  const attemptedRef = useRef(false);
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    if (!enabled || attemptedRef.current) return;
    attemptedRef.current = true;
    runRef.current();
  }, [enabled]);
}
