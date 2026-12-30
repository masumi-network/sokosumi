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
  async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        ...seoViewerHeaders(
          session?.user.id,
          session?.session.activeOrganizationId,
        ),
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    if (!response.ok)
      throw new WebAnalyticsRequestError(response.status === 422);
    return response.json();
  }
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
