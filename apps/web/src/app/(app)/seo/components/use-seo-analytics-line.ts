"use client";

import {
  seoAnalyticsAction,
  seoAnalyticsHidden,
  seoAnalyticsState,
} from "./seo-agent-statistics-model";
import { useSeoConnectionStatus, useSeoKeySources } from "./use-seo-connection";
import { useSeoStatisticsProperties } from "./use-seo-statistics-properties";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * Why the Agent tab has no analytics data, and its fix. The tab reads it too: a hidden line with no
 * upkeep message leaves the tab to say that nothing is waiting.
 */
export function useSeoAnalyticsLine(
  model: SeoWorkspaceModel,
  /** Only the owner who can sync statistics sees connection prompts. */
  enabled: boolean,
) {
  const ga = useSeoConnectionStatus("ga4", enabled).status;
  const search = useSeoConnectionStatus("search_console", enabled).status;
  const status = ga.isSuccess ? ga.data.status : undefined;
  const searchStatus = search.isSuccess ? search.data.status : undefined;
  const connected = status === "connected";
  const searchDisconnected =
    searchStatus !== undefined &&
    searchStatus !== "unavailable" &&
    searchStatus !== "connected";
  // An expired account is a fault of its own: another source does not hide it.
  const reconnect = status === "needs_reconnect";
  const googleMissing = status === "not_connected" || status === "pending";
  // Any one source is analytics: Google Analytics is not missing beside another one.
  const { connected: keySource } = useSeoKeySources(enabled && googleMissing);
  const analyticsDisconnected =
    reconnect || (googleMissing && keySource === false);
  const { properties, propertyId } = useSeoStatisticsProperties(
    model.data,
    "ga4",
    enabled && connected,
  );
  const listed =
    properties.data?.status === "available" ? properties.data.properties : null;
  const analytics = seoAnalyticsState({
    status: googleMissing && keySource ? "unavailable" : status,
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
    // Wait for the initial reads so the direct OAuth trigger isn't replaced mid-approval.
    ga.isPending ||
    search.isPending ||
    (googleMissing && keySource === undefined) ||
    (missingProviders === null && seoAnalyticsHidden(analytics, connected));
  return {
    analytics: missingProviders ? ("missing" as const) : analytics,
    missingProviders,
    /** Google Analytics was connected and has to be connected again. */
    reconnect,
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
