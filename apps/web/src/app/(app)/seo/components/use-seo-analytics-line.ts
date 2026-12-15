"use client";

import {
  seoAnalyticsAction,
  seoAnalyticsHidden,
  seoAnalyticsState,
} from "./seo-agent-statistics-model";
import { useSeoConnectionStatus } from "./use-seo-connection";
import { useSeoStatisticsProperties } from "./use-seo-statistics-properties";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * Why the Agent tab has no Google Analytics data, and its fix. The tab reads it too: a hidden line with no
 * upkeep message leaves the tab to say that nothing is waiting.
 */
export function useSeoAnalyticsLine(
  model: SeoWorkspaceModel,
  /** The tab has an Analytics step: without one, nothing is read. */
  enabled: boolean,
) {
  const status = useSeoConnectionStatus("ga4", enabled).status.data?.status;
  const searchStatus = useSeoConnectionStatus("search_console", enabled).status
    .data?.status;
  const connected = status === "connected";
  const searchDisconnected =
    searchStatus !== undefined &&
    searchStatus !== "unavailable" &&
    searchStatus !== "connected";
  const analyticsDisconnected =
    status !== undefined && status !== "unavailable" && status !== "connected";
  const { properties, propertyId } = useSeoStatisticsProperties(
    model.data,
    "ga4",
    enabled && connected,
  );
  const listed =
    properties.data?.status === "available" ? properties.data.properties : null;
  const analytics = seoAnalyticsState({
    status,
    sync: model.statisticsSync.analytics,
    properties: listed?.length ?? null,
    picked: Boolean(propertyId),
  });
  const missingProviders: "both" | "analytics" | "search_console" | null =
    analyticsDisconnected && searchDisconnected
      ? "both"
      : analyticsDisconnected
        ? "analytics"
        : searchDisconnected
          ? "search_console"
          : null;
  const hidden =
    missingProviders === null && seoAnalyticsHidden(analytics, connected);
  return {
    analytics: missingProviders ? ("missing" as const) : analytics,
    missingProviders,
    count: listed?.length ?? 0,
    // The one property of an account is read even when its name is not the site's: the line names it.
    property: listed?.find((item) => item.id === propertyId)?.name ?? "",
    action: missingProviders
      ? ("connect" as const)
      : seoAnalyticsAction(analytics, connected, listed?.length ?? 0),
    hidden,
  };
}

export type SeoAnalyticsLine = ReturnType<typeof useSeoAnalyticsLine>;
