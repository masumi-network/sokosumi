"use client";

import { useCallback, useRef } from "react";

import {
  type ActiveComposioPopupFlow,
  useComposioOAuthPopupCleanup,
} from "@/hooks/effects/use-composio-oauth-popup-cleanup";
import {
  COMPOSIO_HANDOFF_STORAGE_KEY,
  COMPOSIO_OAUTH_ACK_TYPE,
  COMPOSIO_OAUTH_NONCE_STORAGE_KEY,
  type ComposioOAuthCallbackPayload,
  getComposioOAuthBroadcastChannelName,
  getComposioOAuthPopupName,
  isComposioOAuthCallbackPayload,
} from "@/lib/composio/oauth-popup-protocol";

const POPUP_FEATURES = "popup=yes,width=560,height=720,noopener=no";
const POPUP_TIMEOUT_MS = 5 * 60 * 1000;

export type ComposioOAuthPopupWaitResult =
  | { kind: "callback"; payload: ComposioOAuthCallbackPayload }
  | { kind: "timeout" }
  | { kind: "cancelled" };

export interface ComposioOAuthPopupFlow {
  navigate: (redirectUrl: string) => void;
  nonce: string;
  waitForCallback: () => Promise<ComposioOAuthPopupWaitResult>;
}

export type ComposioOAuthPopupRunResult<T> =
  | { kind: "completed"; value: T }
  | { kind: "in_flight" }
  | { kind: "popup_blocked" };

function sendCallbackAck(
  target: Window | MessageEventSource | null,
  nonce: string,
): void {
  if (!target || !("postMessage" in target)) return;
  try {
    (target as Window).postMessage(
      { type: COMPOSIO_OAUTH_ACK_TYPE, nonce },
      window.location.origin,
    );
  } catch {
    // The callback popup closes quickly, so acknowledgement is best effort.
  }
}

function waitForOAuthCallback(
  flow: ActiveComposioPopupFlow,
): Promise<ComposioOAuthPopupWaitResult> {
  if (flow.waitPromise) return flow.waitPromise;
  if (flow.cancelled) return Promise.resolve({ kind: "cancelled" });

  flow.waitPromise = new Promise((resolve) => {
    let settled = false;
    let channel: BroadcastChannel | null = null;
    let timeout: number | null = null;

    function cleanup(): void {
      window.removeEventListener("message", onMessage);
      channel?.close();
      if (timeout !== null) {
        window.clearTimeout(timeout);
        timeout = null;
      }
      if (flow.cancelWait === cancel) {
        flow.cancelWait = null;
      }
    }

    function settle(result: ComposioOAuthPopupWaitResult): void {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    }

    function cancel(): void {
      settle({ kind: "cancelled" });
    }

    function handlePayload(
      payload: unknown,
      target: Window | MessageEventSource | null,
    ): void {
      if (
        !isComposioOAuthCallbackPayload(payload) ||
        payload.nonce !== flow.nonce
      ) {
        return;
      }
      sendCallbackAck(target, flow.nonce);
      settle({ kind: "callback", payload });
    }

    function onMessage(event: MessageEvent): void {
      if (event.origin !== window.location.origin) return;
      handlePayload(event.data, event.source);
    }

    window.addEventListener("message", onMessage);
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel(
          getComposioOAuthBroadcastChannelName(flow.nonce),
        );
        channel.onmessage = (event: MessageEvent) => {
          handlePayload(event.data, flow.popup);
        };
      }
    } catch {
      channel?.close();
      channel = null;
    }
    // COOP can report popup.closed while the authorization window is still open.
    // Keep listening until a callback, unmount, or the bounded timeout.
    timeout = window.setTimeout(() => {
      settle({ kind: "timeout" });
    }, POPUP_TIMEOUT_MS);
    flow.cancelWait = cancel;
  });

  return flow.waitPromise;
}

/** Owns the browser-only lifecycle shared by Composio OAuth popup flows. */
export function useComposioOAuthPopup() {
  const activeFlowRef = useRef<ActiveComposioPopupFlow | null>(null);
  const inFlightRef = useRef(false);
  const cleanupFlow = useComposioOAuthPopupCleanup(activeFlowRef, inFlightRef);

  const runPopupOAuth = useCallback(
    async <T>(
      action: (flow: ComposioOAuthPopupFlow) => Promise<T>,
      options?: {
        /**
         * Close the window that waits and start again. The opener cannot tell whether
         * that window is still open (see the COOP note above), so the user decides.
         */
        replace?: boolean;
      },
    ): Promise<ComposioOAuthPopupRunResult<T>> => {
      if (inFlightRef.current) {
        if (!options?.replace) return { kind: "in_flight" };
        cleanupFlow(activeFlowRef.current);
      }

      const nonce = crypto.randomUUID();
      const popup = window.open(
        "about:blank",
        getComposioOAuthPopupName(nonce),
        POPUP_FEATURES,
      );
      if (!popup) return { kind: "popup_blocked" };

      const activeFlow: ActiveComposioPopupFlow = {
        cancelled: false,
        cancelWait: null,
        nonce,
        popup,
        waitPromise: null,
      };
      activeFlowRef.current = activeFlow;
      inFlightRef.current = true;

      try {
        // Store in the same-origin blank popup before the provider can sever its opener.
        popup.sessionStorage.setItem(COMPOSIO_OAUTH_NONCE_STORAGE_KEY, nonce);
        // Clear any abandoned cross-app mobile handoff so a popup callback that
        // returns in a fresh tab cannot be routed to another first-party app.
        try {
          window.localStorage?.removeItem(COMPOSIO_HANDOFF_STORAGE_KEY);
        } catch {
          // Ignore storage access errors in restricted contexts.
        }
        const value = await action({
          nonce,
          navigate: (redirectUrl) => {
            if (activeFlowRef.current !== activeFlow || activeFlow.cancelled) {
              return;
            }
            try {
              popup.location.href = redirectUrl;
            } catch {
              popup.location.replace(redirectUrl);
            }
            popup.focus();
          },
          waitForCallback: () => waitForOAuthCallback(activeFlow),
        });
        return { kind: "completed", value };
      } finally {
        cleanupFlow(activeFlow);
      }
    },
    [cleanupFlow],
  );

  return { runPopupOAuth };
}
