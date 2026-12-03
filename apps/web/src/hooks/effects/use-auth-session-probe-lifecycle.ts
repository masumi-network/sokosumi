"use client";

import { type RefObject, useEffect, useRef } from "react";

/**
 * Tracks whether `AuthSessionGuard` is mounted, starts a session probe on a
 * React `<Activity>` reveal or a new `probe`, and invalidates in-flight probes
 * on unmount or hide. The mount itself does not probe: the server render that
 * mounted the guard has just checked the session, and a probe then would only
 * compete with the page's first load. Focus and tab return probe instead.
 */
export function useAuthSessionProbeLifecycle(
  mountedRef: RefObject<boolean>,
  probeGenerationRef: RefObject<number>,
  probe: () => Promise<void> | void,
): void {
  const ranRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    if (ranRef.current) void probe();
    ranRef.current = true;

    return () => {
      mountedRef.current = false;
      probeGenerationRef.current += 1;
    };
  }, [probe]);
}
