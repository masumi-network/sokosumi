"use client";

import { type RefObject, useEffect, useState } from "react";

/** Keep an inert popup mounted through its CSS exit. Reopening cancels removal. */
export function usePopupPresence(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
) {
  const [present, setPresent] = useState(open);

  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    const transitions = ref.current?.getAnimations?.() ?? [];
    if (!transitions.length) {
      setPresent(false);
      return;
    }
    let cancelled = false;
    void Promise.allSettled(
      transitions.map((animation) => animation.finished),
    ).then(() => {
      if (!cancelled) setPresent(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, ref]);

  return open || present;
}
