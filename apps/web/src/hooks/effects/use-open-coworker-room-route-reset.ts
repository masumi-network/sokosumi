"use client";

import { usePathname } from "next/navigation";
import { useEffect, useEffectEvent } from "react";

/**
 * Next.js navigation: runs `onReset` on every pathname change and when a route
 * kept in `<Activity>` is shown again, so the coworker chat CTA lock that
 * `router.push` leaves set does not survive back navigation.
 */
export function useOpenCoworkerRoomRouteReset(onReset: () => void): void {
  const pathname = usePathname();
  const reset = useEffectEvent(onReset);

  // biome-ignore lint/correctness/useExhaustiveDependencies(pathname): a pathname change is the reset trigger
  useEffect(() => {
    reset();
  }, [pathname]);
}
