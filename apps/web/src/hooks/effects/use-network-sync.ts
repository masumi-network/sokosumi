"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { setNetworkAction } from "@/lib/actions/network/set-network-action";
import { MAINNET, readNetworkChoice } from "@/lib/network/network-choice";

const RELOAD_GUARD_KEY = "sokosumi:network-sync-reload";

function syncReloadGuard(next?: string | null): string | null {
  try {
    if (next === undefined) return sessionStorage.getItem(RELOAD_GUARD_KEY);
    if (next === null) sessionStorage.removeItem(RELOAD_GUARD_KEY);
    else sessionStorage.setItem(RELOAD_GUARD_KEY, next);
  } catch {}
  return null;
}

// Synchronizes the rendered Network with browser document.cookie on mount, focus, visibility, and Back/Forward navigation.
export function useNetworkSync(hydratedWorkspaceId: string | null): void {
  const reloadingRef = useRef(false);
  const sync = useEffectEvent((expectedId = hydratedWorkspaceId) => {
    if (reloadingRef.current || typeof document === "undefined") return;
    const cookieId = readNetworkChoice(document.cookie)?.workspaceId ?? null;
    if (cookieId === expectedId) {
      if (syncReloadGuard() !== null) syncReloadGuard(null);
      return;
    }
    const mismatchKey = `${expectedId ?? ""}->${cookieId ?? ""}`;
    if (syncReloadGuard() === mismatchKey) return;
    reloadingRef.current = true;
    syncReloadGuard(mismatchKey);
    window.location.reload();
  });

  useEffect(() => {
    sync(hydratedWorkspaceId);
  }, [hydratedWorkspaceId]);

  useEventListener("window", "focus", () => sync());
  useEventListener("window", "pageshow", () => sync());
  useEventListener("window", "popstate", () => sync());
  useEventListener("document", "visibilitychange", () => {
    if (document.visibilityState === "visible") sync();
  });
}

// Synchronizes a stale browser Preprod cookie with the server action reset on mount.
export function useStalePreprodReset(noticeMessage: string | null): boolean {
  const startedRef = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!noticeMessage || startedRef.current) return;
    startedRef.current = true;
    const returnTo = `${window.location.pathname}${window.location.search}`;
    const finish = (ok: boolean) => {
      if (ok && readNetworkChoice(document.cookie) === null)
        toast.info(noticeMessage);
      else setFailed(true);
    };
    const opts = { network: MAINNET, returnTo, preserveDetail: true };
    void setNetworkAction(opts).then(
      (res) => finish(!res || res.ok),
      (err: unknown) =>
        finish(
          String((err as { digest?: unknown })?.digest).startsWith(
            "NEXT_REDIRECT",
          ),
        ),
    );
  }, [noticeMessage]);

  return failed;
}
