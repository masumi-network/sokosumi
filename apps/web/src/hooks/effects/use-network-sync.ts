"use client";

import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { setNetworkAction } from "@/lib/actions/network/set-network-action";
import { MAINNET, readNetworkChoice } from "@/lib/network/network-choice";

export const NETWORK_SYNC_STORAGE_KEY = "sokosumi:network-sync";

export function notifyNetworkChange(): void {
  try {
    localStorage.setItem(NETWORK_SYNC_STORAGE_KEY, String(Date.now()));
  } catch {}
}

// Synchronizes the rendered Network with browser document.cookie across tabs and Back/Forward navigation.
export function useNetworkSync(hydratedWorkspaceId: string | null): void {
  const reloadingRef = useRef(false);
  const sync = () => {
    if (reloadingRef.current || typeof document === "undefined") return;
    if (
      (readNetworkChoice(document.cookie)?.workspaceId ?? null) ===
      hydratedWorkspaceId
    )
      return;
    reloadingRef.current = true;
    window.location.reload();
  };
  useEventListener("window", "focus", sync);
  useEventListener("window", "pageshow", sync);
  useEventListener("window", "popstate", sync);
  useEventListener("window", "storage", (e) => {
    if (e.key === null || e.key === NETWORK_SYNC_STORAGE_KEY) sync();
  });
  useEventListener("document", "visibilitychange", () => {
    if (document.visibilityState === "visible") sync();
  });
}

// Synchronizes a stale browser Preprod cookie with the server action reset on mount.
export function useStalePreprodReset(noticeMessage: string | null): void {
  const startedRef = useRef(false);
  useEffect(() => {
    if (!noticeMessage || startedRef.current) return;
    startedRef.current = true;
    toast.info(noticeMessage);
    const returnTo = `${window.location.pathname}${window.location.search}`;
    void setNetworkAction({ network: MAINNET, returnTo }).then(
      (res) => !res && notifyNetworkChange(),
      () => {},
    );
  }, [noticeMessage]);
}
