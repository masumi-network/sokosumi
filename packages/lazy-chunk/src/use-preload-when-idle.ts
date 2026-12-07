"use client";

import { useEffect } from "react";
import { preloadChunk } from "./lazy-chunk.js";
import { scheduleWhenIdle } from "./schedule-when-idle.js";

/**
 * Runs `load` once the browser is idle on mount, falling back to a 2s timeout
 * when `requestIdleCallback` is unavailable. Pass `null` or `undefined` to
 * skip preloading while disabled. Use it to warm a lazy chunk off the critical
 * path; `load` must be stable (a module-level function). A failed load is
 * swallowed: the render that needs the chunk shows the failure.
 */
export function usePreloadWhenIdle(
  load: (() => unknown) | null | undefined,
): void {
  useEffect(() => {
    if (!load) return;
    return scheduleWhenIdle(() => void preloadChunk(load), 2000);
  }, [load]);
}
