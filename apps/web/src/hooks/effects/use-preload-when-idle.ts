"use client";

import { useEffect } from "react";

/**
 * Runs `load` once the browser is idle on mount, falling back to a 2s timeout
 * when `requestIdleCallback` is unavailable. Use it to warm a lazy chunk off
 * the critical path; `load` must be stable (a module-level function).
 */
export function usePreloadWhenIdle(load: () => unknown): void {
  useEffect(() => {
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(() => void load(), {
        timeout: 2000,
      });
      return () => window.cancelIdleCallback(handle);
    }
    const timeout = window.setTimeout(() => void load(), 2000);
    return () => window.clearTimeout(timeout);
  }, [load]);
}
