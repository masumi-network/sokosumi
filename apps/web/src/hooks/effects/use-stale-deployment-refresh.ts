"use client";

import { useEffect } from "react";

import {
  hasDeploymentRefreshGuard,
  isStaleDeploymentError,
  performDeploymentRefresh,
} from "@/lib/utils/deployment-refresh";

function refreshOnStaleDeployment(message: string, event: Event): void {
  if (!isStaleDeploymentError(message)) return;
  if (hasDeploymentRefreshGuard()) return;
  event.preventDefault();
  performDeploymentRefresh();
}

// Plain module functions, not `useEventListener`/`useEffectEvent`: Firefox can
// fire window `error` while React renders, and an Effect Event throws when
// called during rendering (Sentry SOKOSUMI-VD).
function onError(event: ErrorEvent): void {
  refreshOnStaleDeployment(event.message ?? String(event), event);
}

function onUnhandledRejection(event: PromiseRejectionEvent): void {
  refreshOnStaleDeployment(
    event.reason?.message ??
      event.reason?.error?.message ??
      String(event.reason),
    event,
  );
}

/** Syncs with window `error` and `unhandledrejection`: reloads once on a stale-deployment error. */
export function useStaleDeploymentRefresh(): void {
  useEffect(() => {
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, []);
}
