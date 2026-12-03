"use client";

import { useEffect } from "react";

/** Runs `onReturn` once when the page opens with `?connected=<provider>`. */
export function useConnectionReturn(
  provider: string | null,
  onReturn: (provider: string) => void,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs per returned provider only
  useEffect(() => {
    if (provider) onReturn(provider);
  }, [provider]);
}
