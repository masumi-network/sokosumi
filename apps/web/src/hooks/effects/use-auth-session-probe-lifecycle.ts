"use client";

import { scheduleWhenIdle } from "@sokosumi/lazy-chunk";
import { type RefObject, useEffect } from "react";

/** The probe waits for idle at most this long after mount or reveal. */
const PROBE_IDLE_TIMEOUT_MS = 2000;

/**
 * Tracks whether `AuthSessionGuard` is mounted, starts a session probe once
 * the browser is idle after mount or React `<Activity>` reveal, and
 * invalidates in-flight probes on unmount or hide. Idle keeps the probe off
 * the page's first load; it still runs then, because the server render may
 * have accepted a session Core revoked meanwhile (Better Auth's cookie
 * cache). A cleanup before idle cancels the probe, so StrictMode's replay
 * probes once, as production does.
 */
export function useAuthSessionProbeLifecycle(
  mountedRef: RefObject<boolean>,
  probeGenerationRef: RefObject<number>,
  probe: () => Promise<void> | void,
): void {
  useEffect(() => {
    mountedRef.current = true;
    const cancelProbe = scheduleWhenIdle(
      () => void probe(),
      PROBE_IDLE_TIMEOUT_MS,
    );

    return () => {
      cancelProbe();
      mountedRef.current = false;
      probeGenerationRef.current += 1;
    };
  }, [mountedRef, probeGenerationRef, probe]);
}
