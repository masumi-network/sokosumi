"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { setNetworkAction } from "@/lib/actions/network/set-network-action";
import { MAINNET, readNetworkChoice } from "@/lib/network/network-choice";

// Synchronizes the rendered Network document with the cookie choice received by the server on mount, focus, visibility, and Back/Forward navigation.
export function useNetworkSync(receivedWorkspaceId: string | null): void {
  const attemptedChoice = useRef<string | null | undefined>(undefined);
  const sync = useEffectEvent((expectedId = receivedWorkspaceId) => {
    const cookieId = readNetworkChoice(document.cookie)?.workspaceId ?? null;
    if (cookieId === expectedId) {
      attemptedChoice.current = undefined;
      return;
    }
    if (attemptedChoice.current === cookieId) return;
    attemptedChoice.current = cookieId;
    window.location.reload();
    // A surviving document retries after the next tab departure, not prompt focus.
    attemptedChoice.current = cookieId;
  });

  useEffect(() => {
    sync(receivedWorkspaceId);
  }, [receivedWorkspaceId]);

  useEventListener("window", "blur", () => {
    attemptedChoice.current = undefined;
  });
  useEventListener("window", "focus", () => sync());
  useEventListener("window", "pageshow", () => sync());
  useEventListener("window", "popstate", () => sync());
  useEventListener("document", "visibilitychange", () => {
    if (document.visibilityState === "visible") sync();
    else attemptedChoice.current = undefined;
  });
}

const AUTO_RESET_ATTR = "data-preprod-reset-attempted";

// Synchronizes a stale or billing Preprod cookie with the server action reset on mount.
export function useStalePreprodReset(noticeMessage: string | null) {
  const startedRef = useRef(false);
  const [failed, setFailed] = useState(false);

  const retry = useCallback(async () => {
    if (!noticeMessage) return;
    const returnTo = `${window.location.pathname}${window.location.search}`;
    const finish = (ok: boolean) => {
      if (ok && readNetworkChoice(document.cookie) === null) {
        document.documentElement.removeAttribute(AUTO_RESET_ATTR);
        toast.info(noticeMessage);
      } else setFailed(true);
    };
    const opts = { network: MAINNET, returnTo, preserveDetail: true };
    await setNetworkAction(opts).then(
      (res) => finish(!res || res.ok),
      (err: unknown) =>
        finish(
          String((err as { digest?: unknown })?.digest).startsWith(
            "NEXT_REDIRECT",
          ),
        ),
    );
  }, [noticeMessage]);

  useEffect(() => {
    if (!noticeMessage || startedRef.current) return;
    if (readNetworkChoice(document.cookie) === null) return;
    startedRef.current = true;
    if (document.documentElement.hasAttribute(AUTO_RESET_ATTR)) {
      setFailed(true);
      return;
    }
    document.documentElement.setAttribute(AUTO_RESET_ATTR, "1");
    void retry();
  }, [noticeMessage, retry]);

  return { failed, retry };
}
