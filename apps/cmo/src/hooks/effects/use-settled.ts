"use client";

import { useEffect, useEffectEvent } from "react";

/**
 * Calls `onValue` once `promise` resolves, or `onError` once it rejects,
 * while it is still the promise passed (and mounted). Pass a new promise to
 * wait for that one instead; `null` waits for nothing.
 */
export function useSettled<T>(
  promise: Promise<T> | null | undefined,
  onValue: (value: T) => void,
  onError: () => void,
): void {
  const resolved = useEffectEvent(onValue);
  const rejected = useEffectEvent(onError);
  useEffect(() => {
    if (!promise) return;
    let current = true;
    promise.then(
      (value) => {
        if (current) resolved(value);
      },
      () => {
        if (current) rejected();
      },
    );
    return () => {
      current = false;
    };
  }, [promise]);
}
