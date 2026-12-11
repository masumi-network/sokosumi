"use client";

import { useEffect, useEffectEvent } from "react";

type TimeoutDelay = number | null | "immediate";

/**
 * Calls `callback` once after the delay in milliseconds. Use a stable getter
 * to read an absolute deadline or browser state at setup, including on Activity
 * reveal. Use `null` to cancel and `"immediate"` to run during setup.
 * Updating `callback` never resets the timer; pass a changing `resetKey`
 * to restart it with the same delay.
 */
export function useTimeout(
  callback: () => void,
  delay: TimeoutDelay | (() => TimeoutDelay),
  resetKey?: unknown,
): void {
  const onTimeout = useEffectEvent(callback);

  useEffect(() => {
    void resetKey;
    const delayMs = typeof delay === "function" ? delay() : delay;
    if (delayMs === null) return;
    if (delayMs === "immediate") {
      onTimeout();
      return;
    }
    const id = setTimeout(() => {
      onTimeout();
    }, delayMs);
    return () => clearTimeout(id);
  }, [delay, resetKey]);
}
