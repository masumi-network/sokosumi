"use client";

import type { useRouter } from "next/navigation";
import { type TransitionStartFunction, useEffect, useRef } from "react";

export interface UseRoutePollerOptions {
  everyMs: number;
  isPending: boolean;
  router: Pick<ReturnType<typeof useRouter>, "refresh">;
  startTransition: TransitionStartFunction;
  times: number;
}

/**
 * Polls `router.refresh()` inside `startTransition` every `everyMs` while the
 * tab is visible, pausing during pending transitions and stopping after
 * `times` refreshes.
 */
export function useRoutePoller({
  everyMs,
  isPending,
  router,
  startTransition,
  times,
}: UseRoutePollerOptions): void {
  const asked = useRef(0);
  useEffect(() => {
    if (isPending) return;

    const id = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      if (asked.current >= times) return clearInterval(id);
      asked.current += 1;
      startTransition(() => router.refresh());
    }, everyMs);
    return () => clearInterval(id);
  }, [everyMs, isPending, router, startTransition, times]);
}
