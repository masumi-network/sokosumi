"use client";

import { useEffect, useEffectEvent } from "react";

/**
 * Next.js navigation and `<Activity>` lifecycle: runs `onReset` when a keyed
 * `SearchToolbar` unmounts or hides so the shared page search query resets
 * without remounting persistent route children.
 */
export function usePageSearchToolbarReset(onReset: () => void): void {
  const reset = useEffectEvent(onReset);

  useEffect(() => {
    return () => {
      reset();
    };
  }, []);
}
