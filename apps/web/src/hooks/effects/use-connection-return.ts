"use client";

import { useEffect, useEffectEvent } from "react";

/** Runs `onReturn` once when the page opens with `?connected=<provider>`. */
export function useConnectionReturn(
  provider: string | null,
  onReturn: (provider: string) => void,
) {
  const handleReturn = useEffectEvent(onReturn);

  useEffect(() => {
    if (provider) handleReturn(provider);
  }, [provider]);
}
