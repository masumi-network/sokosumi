"use client";

import { useStaleDeploymentRefresh } from "@/hooks/effects/use-stale-deployment-refresh";

export function DeploymentRefreshHandler() {
  useStaleDeploymentRefresh();
  return null;
}
