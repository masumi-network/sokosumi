"use client";

import type {
  ProjectSeoWorkspace,
  SaveSeoAuditBriefRequest,
  SeoAuditBrief,
  SeoBriefSuggestion,
} from "@sokosumi/core-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  SeoWorkspaceLoadError,
  seoLoadErrorStatus,
  seoLoadRecovery,
} from "@/app/seo/seo-load-error-model";
import { saveSeoBriefAction } from "@/lib/actions/seo/save-brief";
import {
  type SeoOwner,
  seoOwnerApiPath,
  seoViewerHeaders,
} from "@/lib/seo/owner";
import { SEO_BRIEF_ACTIONS } from "./seo-brief-model";
import { savedSeoStatistics } from "./seo-statistics-model";

export function suggestionPages(
  data: ProjectSeoWorkspace,
  addedUrl: string | undefined,
  first: boolean,
) {
  const addedId = addedUrl
    ? data.pages.find(
        (page) => page.url === (URL.parse(addedUrl)?.href ?? addedUrl),
      )?.id
    : undefined;
  const setupGoalPageId = first
    ? addedId && data.scope.pageIds.includes(addedId)
      ? addedId
      : data.scope.pageIds[0]
    : undefined;
  return { addedId, setupGoalPageId, suggestionId: addedId ?? setupGoalPageId };
}

export function useGoalDisclosure(
  setupScopeKey: string,
  setupGoalPageId?: string,
) {
  const [advancedScope, setAdvancedScope] = useState<string | null>(null);
  const setupGoalAdvanced =
    Boolean(setupGoalPageId) && advancedScope === setupScopeKey;
  if (advancedScope !== null && !setupGoalAdvanced) setAdvancedScope(null);
  function setSetupGoalAdvanced(open: boolean) {
    setAdvancedScope(open && setupGoalPageId ? setupScopeKey : null);
  }
  return { setupGoalAdvanced, setSetupGoalAdvanced };
}

/** Core reads the page for up to 4 seconds and looks for its sitemap at the same time, for a little longer. */
const SUGGESTION_LIMIT_MS = 10_000;

export function useSeoGoalSuggestion(
  owner: SeoOwner,
  viewerId: string | undefined,
  organizationId: string | null,
  pageId: string | undefined,
  workspace: ProjectSeoWorkspace,
) {
  const snapshot = savedSeoStatistics(workspace.metrics, "ga4");
  const suggestion = useQuery<SeoBriefSuggestion | null>({
    queryKey: [
      "seo-goal-suggestion",
      viewerId,
      organizationId,
      owner.kind,
      owner.id,
      pageId,
      snapshot?.id,
      snapshot?.propertyId,
      snapshot?.observedAt,
    ],
    enabled: Boolean(viewerId && pageId),
    retry: false,
    retryOnMount: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      // A full audit waits for this answer, so it always comes: a page that takes longer gives none.
      const limit = AbortSignal.timeout(SUGGESTION_LIMIT_MS);
      try {
        const response = await fetch(
          `${seoOwnerApiPath(owner)}/brief/suggestion?pageId=${encodeURIComponent(pageId!)}`,
          {
            signal: AbortSignal.any([signal, limit]),
            cache: "no-store",
            credentials: "same-origin",
            headers: seoViewerHeaders(viewerId, organizationId),
          },
        );
        if (!response.ok) return null;
        const value: SeoBriefSuggestion = await response.json();
        return {
          ...value,
          action:
            SEO_BRIEF_ACTIONS.find((action) => action === value?.action) ??
            null,
        };
      } catch (error) {
        if (limit.aborted && !signal.aborted) return null;
        throw error;
      }
    },
  });
  return {
    setupGoalSuggestion:
      pageId && suggestion.data ? { ...suggestion.data, pageId } : null,
    inspectingPage: suggestion.isFetching,
    retryPageRead:
      pageId &&
      suggestion.isFetched &&
      !suggestion.data &&
      !suggestion.isFetching
        ? () => void suggestion.refetch()
        : undefined,
  };
}

export function useSeoBrief(
  owner: SeoOwner,
  viewerId: string | undefined,
  organizationId: string | null,
  enabled: boolean,
) {
  const client = useQueryClient();
  const key = ["seo-brief", viewerId, organizationId, owner.kind, owner.id];
  const query = useQuery<SeoAuditBrief>({
    queryKey: key,
    enabled: Boolean(viewerId) && enabled,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await fetch(`${seoOwnerApiPath(owner)}/brief`, {
        signal,
        cache: "no-store",
        credentials: "same-origin",
        headers: seoViewerHeaders(viewerId, organizationId),
      });
      if (!response.ok) throw new SeoWorkspaceLoadError(response.status);
      return response.json();
    },
  });
  const refreshSuggestions = async (
    refetchType: "active" | "none" = "active",
  ) => {
    const queryKey = [
      "seo-goal-suggestion",
      viewerId,
      organizationId,
      owner.kind,
      owner.id,
    ];
    // Invalidation alone would reuse an in-flight first read for the previous goals.
    await client.cancelQueries({ queryKey });
    await client.invalidateQueries({ queryKey, refetchType });
  };
  async function saveWithRevision(
    body: SaveSeoAuditBriefRequest,
  ): Promise<number | "conflict" | "error"> {
    if (!viewerId) return "error";
    try {
      const result = await saveSeoBriefAction({
        owner,
        viewerId,
        organizationId,
        body,
      });
      if (!result.ok) return result.error.status === 409 ? "conflict" : "error";
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(key, result.value);
      void refreshSuggestions();
      return result.value.revision;
    } catch {
      return "error";
    }
  }
  return {
    data: seoLoadRecovery({ status: seoLoadErrorStatus(query.error) })
      .contextual
      ? undefined
      : query.data,
    refreshSuggestions,
    invalidate: () => client.invalidateQueries({ queryKey: key, exact: true }),
    error: query.isError,
    retrying: query.isPending && query.errorUpdatedAt > 0,
    reload: query.refetch,
    saveWithRevision,
    save: async (body: SaveSeoAuditBriefRequest) => {
      const result = await saveWithRevision(body);
      return typeof result === "number" ? ("saved" as const) : result;
    },
  };
}
