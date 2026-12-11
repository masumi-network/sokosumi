"use client";

import { useEffect, useEffectEvent } from "react";

interface UseIntervalOptions {
  /** Runs before the interval starts, including when Activity reveals it. */
  onStart?: () => void;
  /** Restarts the interval even when its delay stays the same. */
  resetKey?: unknown;
}

/**
 * Calls `callback` every `delayMs` milliseconds. Passing `null` pauses the
 * interval. Updating `callback` never resets the timer.
 */
export function useInterval(
  callback: () => void,
  delayMs: number | null,
  { onStart, resetKey }: UseIntervalOptions = {},
): void {
  const onTick = useEffectEvent(callback);
  const start = useEffectEvent(() => onStart?.());

  useEffect(() => {
    void resetKey;
    if (delayMs === null) return;
    start();
    const id = setInterval(() => {
      onTick();
    }, delayMs);
    return () => clearInterval(id);
  }, [delayMs, resetKey]);
}
