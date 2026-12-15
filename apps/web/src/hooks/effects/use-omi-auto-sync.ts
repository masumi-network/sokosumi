"use client";

import { useEffect, useEffectEvent, useRef } from "react";

export const OMI_AUTO_SYNC_STALE_MS = 2 * 60 * 1000;

interface UseOmiAutoSyncOptions {
  enabled: boolean;
  lastSyncedAtMs: number | null;
  onSyncComplete: (changed: boolean) => void;
}

// Synchronizes the Omi page with the background `/api/omi/auto-sync` route when the last sync is stale.
export function useOmiAutoSync({
  enabled,
  lastSyncedAtMs,
  onSyncComplete,
}: UseOmiAutoSyncOptions): void {
  const attemptedRef = useRef(false);
  const handleComplete = useEffectEvent(onSyncComplete);

  useEffect(() => {
    if (!enabled || attemptedRef.current) {
      return;
    }

    const isStale =
      lastSyncedAtMs === null ||
      Date.now() - lastSyncedAtMs >= OMI_AUTO_SYNC_STALE_MS;
    if (!isStale) {
      return;
    }

    attemptedRef.current = true;
    const controller = new AbortController();

    void fetch("/api/omi/auto-sync", {
      method: "POST",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok || controller.signal.aborted) {
          return;
        }
        const payload = (await response.json().catch(() => null)) as {
          data?: { imported?: number; summarized?: number };
        } | null;
        const imported = payload?.data?.imported ?? 0;
        const summarized = payload?.data?.summarized ?? 0;
        handleComplete(imported > 0 || summarized > 0);
      })
      .catch(() => {
        // Background auto-sync degrades silently; manual "Sync now" surfaces errors.
      });

    return () => {
      controller.abort();
    };
  }, [enabled, lastSyncedAtMs]);
}
