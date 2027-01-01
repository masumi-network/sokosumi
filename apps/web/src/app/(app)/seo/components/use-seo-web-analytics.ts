"use client";

import type {
  ProjectSeoWorkspace,
  SeoWebAnalyticsReport,
  SeoWebAnalyticsSites,
} from "@sokosumi/core-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/auth/auth.client";
import type { SeoKeyProvider } from "@/lib/seo/connection-provider";
import {
  seoOwnerApiPath,
  seoViewerHeaders,
  seoWorkspaceOwner,
} from "@/lib/seo/owner";
import {
  SEO_DEFAULT_STATISTICS_DAYS,
  seoStatisticsPeriod,
} from "./seo-statistics-model";

const SITES_STALE_MS = 60_000;

type SavedReport = { report: SeoWebAnalyticsReport; readAt: string };

/** Core answers 422 when the provider refuses the key: another key helps, a retry does not. */
class WebAnalyticsRequestError extends Error {
  constructor(readonly refused: boolean) {
    super("Web analytics unavailable");
  }
}

async function requestWebAnalytics<T>(
  viewer: { userId?: string; organizationId?: string | null },
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...seoViewerHeaders(viewer.userId, viewer.organizationId),
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (!response.ok) throw new WebAnalyticsRequestError(response.status === 422);
  return response.json();
}

/** This audit's saved site choices, whatever their source. A connected key alone gives an audit nothing to read. */
function seoWebAnalyticsChoicesKey(
  data: ProjectSeoWorkspace,
  viewer: { userId?: string; organizationId?: string | null },
) {
  const owner = seoWorkspaceOwner(data);
  return [
    "seo-web-analytics-choices",
    viewer.organizationId,
    viewer.userId,
    owner.kind,
    owner.id,
  ];
}

/** Whether a new audit reads a key source: true or false, undefined while that is not known. */
export function useSeoWebAnalyticsChosen(
  data: ProjectSeoWorkspace,
  /** Core drops the choice of a source that is gone or has another key. */
  connectionVersion: string,
  enabled: boolean,
) {
  const { data: session } = useSession();
  const viewer = {
    userId: session?.user.id,
    organizationId: session?.session.activeOrganizationId,
  };
  const choices = useQuery({
    queryKey: [...seoWebAnalyticsChoicesKey(data, viewer), connectionVersion],
    queryFn: async ({ signal }) => {
      const { reports } = await requestWebAnalytics<{ reports: SavedReport[] }>(
        viewer,
        `${seoOwnerApiPath(seoWorkspaceOwner(data))}/web-analytics`,
        { signal },
      );
      return reports.length > 0;
    },
    enabled: enabled && Boolean(viewer.userId),
  });
  return choices.data;
}

/** The sites one connected key can read, and the report of the site this viewer chose. */
export function useSeoWebAnalytics(
  data: ProjectSeoWorkspace,
  provider: SeoKeyProvider,
  connection: { connected: boolean; version: string | undefined },
) {
  const { data: session } = useSession();
  const client = useQueryClient();
  const owner = seoWorkspaceOwner(data);
  const path = `${seoOwnerApiPath(owner)}/web-analytics`;
  const enabled = connection.connected && Boolean(session?.user.id);
  // Another key can read other sites, so its version is part of the key.
  const queryKey = [
    "seo-web-analytics",
    session?.session.activeOrganizationId,
    session?.user.id,
    owner.kind,
    owner.id,
    provider,
    connection.version,
  ];
  const viewer = {
    userId: session?.user.id,
    organizationId: session?.session.activeOrganizationId,
  };
  const request = <T>(url: string, init?: RequestInit) =>
    requestWebAnalytics<T>(viewer, url, init);
  const sites = useQuery({
    queryKey: [...queryKey, "sites"],
    queryFn: ({ signal }) =>
      request<SeoWebAnalyticsSites>(`${path}/${provider}/sites`, { signal }),
    enabled,
    staleTime: SITES_STALE_MS,
    retry: false,
  });
  const saved = useQuery({
    queryKey,
    queryFn: async ({ signal }): Promise<SavedReport | null> => {
      const { reports } = await request<{ reports: SavedReport[] }>(path, {
        signal,
      });
      return reports.find((item) => item.report.provider === provider) ?? null;
    },
    enabled,
  });
  const read = useMutation({
    // Another key starts clean: the error of the last key says nothing about it.
    mutationKey: queryKey,
    mutationFn: (siteId: string) =>
      request<SeoWebAnalyticsReport>(`${path}/${provider}`, {
        method: "POST",
        body: JSON.stringify({
          siteId,
          ...seoStatisticsPeriod(SEO_DEFAULT_STATISTICS_DAYS),
        }),
      }),
    onSuccess: async (report) => {
      // An older read of the saved report must not replace this one.
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData<SavedReport>(queryKey, {
        report,
        readAt: new Date().toISOString(),
      });
      void client.invalidateQueries({
        queryKey: seoWebAnalyticsChoicesKey(data, viewer),
      });
    },
  });
  const failure = read.error ?? sites.error;
  return {
    sites,
    saved,
    read,
    /** The site in the field: the one being read, else the saved one. */
    siteId: (read.isPending ? read.variables : saved.data?.report.siteId) ?? "",
    failure: failure
      ? failure instanceof WebAnalyticsRequestError && failure.refused
        ? ("refused" as const)
        : ("failed" as const)
      : null,
  };
}
