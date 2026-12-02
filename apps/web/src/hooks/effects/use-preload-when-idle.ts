"use client";

import { useEffect } from "react";
import { preloadChunk } from "@/components/lazy-chunk";

/**
 * Runs `load` once the browser is idle on mount, falling back to a 2s timeout
 * when `requestIdleCallback` is unavailable. Use it to warm a lazy chunk off
 * the critical path; `load` must be stable (a module-level function). A failed
 * load is swallowed: the render that needs the chunk shows the failure.
 */
export function usePreloadWhenIdle(load: () => unknown): void {
  useEffect(() => {
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(() => void preloadChunk(load), {
        timeout: 2000,
      });
      return () => window.cancelIdleCallback(handle);
    }
    const timeout = window.setTimeout(() => void preloadChunk(load), 2000);
    return () => window.clearTimeout(timeout);
  }, [load]);
}
