"use client";

import { useSession } from "@/lib/auth/auth.client";
import { useSeoGoalSuggestion } from "./use-seo-brief";
import { useSeoConnectionStatus } from "./use-seo-connection";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * What the page of a full audit says about its language and sitemap. The setup card reads it for a first audit only;
 * a later audit and a schedule read it here. Both use one cached answer.
 */
export function useSeoSetupDetection(
  model: SeoWorkspaceModel,
  pageId: string | undefined,
) {
  const { data: session } = useSession();
  const { setupGoalSuggestion, inspectingPage } = useSeoGoalSuggestion(
    model.owner,
    session?.user.id,
    session?.session.activeOrganizationId ?? null,
    pageId,
    model.data,
  );
  return { detected: setupGoalSuggestion, detecting: inspectingPage };
}

/** Observe the connection controls' shared reads without starting new ones.
 * A background refresh of a known connection shouldn't block the next step. */
export function useSeoSetupCheck(model: SeoWorkspaceModel) {
  const search = useSeoConnectionStatus("search_console", false).status;
  const analytics = useSeoConnectionStatus("ga4", false).status;
  if (model.setup?.connection !== "next") return null;
  if (search.isPending || analytics.isPending) return "connections.checking";
  // A first page read starts only after the workspace refresh, even with server data.
  if (
    model.setupGoalPageId &&
    ((!model.result.isFetchedAfterMount && model.result.isFetching) ||
      model.inspectingPage)
  )
    return "analysis.checkingPage";
  return null;
}
