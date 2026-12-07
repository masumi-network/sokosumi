"use client";

import { useEffect, useRef } from "react";

/**
 * Automatically starts writing the strategy once per project when onboarding
 * lands on the Strategy step with a confirmed Brand Brain and no strategy turn
 * running yet. Stops after one attempt so a refusal or failure falls back to
 * the manual retry button instead of looping.
 */
export function useAutoRequestStrategy(
  enabled: boolean,
  projectId: string,
  attemptedRef: { current: string | null },
  run: () => void,
): void {
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    if (!enabled) return;
    if (attemptedRef.current === projectId) return;
    attemptedRef.current = projectId;
    runRef.current();
  }, [enabled, projectId, attemptedRef]);
}
