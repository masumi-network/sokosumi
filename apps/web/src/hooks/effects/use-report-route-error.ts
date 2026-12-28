"use client";

import { useEffect, useState } from "react";
import { reportRouteError } from "@/lib/sentry/report-route-error";
import {
  hasDeploymentRefreshGuard,
  isStaleDeploymentError,
  performDeploymentRefresh,
} from "@/lib/utils/deployment-refresh";

function refreshIfStale(error: Error): boolean {
  if (!isStaleDeploymentError(error?.message ?? "")) return false;
  if (hasDeploymentRefreshGuard()) return false;
  performDeploymentRefresh();
  return true;
}

/**
 * Handles a route error boundary failure whenever `error` changes: refreshes
 * once on a stale-deployment error, otherwise reports to Sentry. React hands a
 * caught error to no window listener, so the boundary has to do both.
 */
export function useReportRouteError(error: Error & { digest?: string }): void {
  useEffect(() => {
    if (!refreshIfStale(error)) reportRouteError(error);
  }, [error]);
}

/**
 * Handles a root error boundary failure: refreshes once on a stale-deployment
 * error, otherwise reports to Sentry and returns `true` once the fallback UI
 * should render.
 */
export function useGlobalRouteError(
  error: Error & { digest?: string },
): boolean {
  const [shouldReload, setShouldReload] = useState(false);

  useEffect(() => {
    if (refreshIfStale(error)) return;
    reportRouteError(error);
    const id = setTimeout(() => setShouldReload(true), 0);
    return () => clearTimeout(id);
  }, [error]);

  return shouldReload;
}
