"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useState } from "react";
import {
  type SeoAuditAnalytics,
  type SeoAuditAnalyticsChoice,
  seoAuditAnalytics,
  seoAuditAnalyticsSettled,
  seoAuditSites,
} from "./seo-audit-analytics-model";
import { savedSeoStatistics } from "./seo-statistics-model";
import { useSeoConnectionStatus, useSeoKeySources } from "./use-seo-connection";
import { useSeoStatisticsProperties } from "./use-seo-statistics-properties";
import { useSeoWebAnalyticsChosen } from "./use-seo-web-analytics";

export type SeoAuditAnalyticsControl = ReturnType<typeof useSeoAuditAnalytics>;

/**
 * The Google Analytics property of one full audit form. It only reads the list of the connected account. The choice
 * stays in this form: the property that the statistics sync uses does not change with it.
 */
export function useSeoAuditAnalytics(
  workspace: ProjectSeoWorkspace,
  {
    enabled,
    pageIds,
    viewerKey,
  }: {
    enabled: boolean;
    /** The pages that get a full audit. */
    pageIds: readonly string[];
    viewerKey: string;
  },
) {
  const sites = enabled ? seoAuditSites(workspace.pages, pageIds) : [];
  const oneSite = sites.length === 1;
  const connection = useSeoConnectionStatus("ga4", oneSite).status;
  const connected = connection.data?.status === "connected";
  const googleMissing =
    connection.data?.status === "not_connected" ||
    connection.data?.status === "pending";
  const { connected: otherSource, version } = useSeoKeySources(
    oneSite && googleMissing,
  );
  // The audit reads the site saved for a key source on its own. Without one it reads nothing, so the form says so.
  const siteChosen = useSeoWebAnalyticsChosen(
    workspace,
    version,
    oneSite && googleMissing && otherSource === true,
  );
  const { properties } = useSeoStatisticsProperties(
    workspace,
    "ga4",
    oneSite && connected,
  );
  // Another account, viewer or site asks again: an id chosen for one of them says nothing about the next.
  const choiceKey = JSON.stringify([
    viewerKey,
    connection.data?.connectionVersion,
    sites,
  ]);
  const [decision, setDecision] = useState<{
    key: string;
    choice: SeoAuditAnalyticsChoice;
  } | null>(null);
  const decide = (choice: SeoAuditAnalyticsChoice | null) =>
    setDecision(choice && { key: choiceKey, choice });
  const google = seoAuditAnalytics({
    sites,
    connection: connection.data
      ? connection.data.status
      : connection.isError
        ? "failed"
        : "loading",
    list:
      properties.data ??
      (properties.isError && !properties.isFetching ? null : undefined),
    // Pages of several sites share their saved statistics, so those do not name the property of one site.
    savedId:
      seoAuditSites(workspace.pages, workspace.scope.pageIds).length === 1
        ? savedSeoStatistics(workspace.metrics, "ga4")?.propertyId
        : undefined,
    // Going without Google Analytics fits every account, so a new connection never puts it back.
    choice:
      decision?.choice.kind === "without" || decision?.key === choiceKey
        ? decision.choice
        : null,
  });
  const state: SeoAuditAnalytics =
    !googleMissing || !oneSite || otherSource === false
      ? google
      : siteChosen === false
        ? { status: "excluded", reason: "chooseSite" }
        : { status: "off" };
  return {
    state,
    settled: seoAuditAnalyticsSettled(state),
    propertyId:
      state.status === "ready" && state.propertyId
        ? state.propertyId
        : undefined,
    retrying: connection.isFetching || properties.isFetching,
    choose: (id: string) => decide({ kind: "property", id }),
    setWithout: (without: boolean) =>
      decide(without ? { kind: "without" } : null),
    /** Core could not read the property. The connection may have changed since this form read it. */
    refuse: () => {
      decide({ kind: "refused" });
      void connection.refetch();
    },
    retry: () => void (connected ? properties.refetch() : connection.refetch()),
  };
}
