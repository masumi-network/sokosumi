"use client";

import { useEffect } from "react";

/**
 * Hands a connection control's error to the view that shows it, and clears it
 * when the control leaves the view.
 */
export function useSeoConnectionErrorReport(
  onError: ((error: string | null) => void) | undefined,
  reported: string | null,
) {
  useEffect(() => {
    onError?.(reported);
    return () => onError?.(null);
  }, [onError, reported]);
}
