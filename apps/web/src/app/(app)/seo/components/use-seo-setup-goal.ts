import { useState } from "react";
import { type BriefPage, briefPage, canSetBriefPage } from "./seo-brief-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type Action = BriefPage["action"];

/** Setup keeps an edit local. Only the final launch can write the brief or start the check. */
export function useSeoSetupGoal(
  model: SeoWorkspaceModel,
  pageId: string,
  full: boolean,
) {
  const data = model.brief?.data;
  const scope = JSON.stringify([model.setupScopeKey, full]);
  const atPageLimit = Boolean(
    data &&
      Number.isInteger(data.revision) &&
      !canSetBriefPage(data.pages, pageId),
  );
  const brief =
    data && Number.isInteger(data.revision) && !atPageLimit ? data : undefined;
  const saved = briefPage(brief?.pages ?? [], pageId);
  const [choice, setChoice] = useState<{
    scope: string;
    pageId: string;
    revision: number;
    action: Action;
  } | null>(null);
  // A local edit belongs to one viewer, selection, check type and brief revision.
  const current =
    choice?.scope === scope &&
    choice.pageId === pageId &&
    choice.revision === brief?.revision
      ? choice
      : null;
  if (choice && !current) setChoice(null);
  const detected =
    brief &&
    model.setupGoalSuggestion?.pageId === pageId &&
    !brief.pages.some((p) => p.pageId === pageId) &&
    (!brief.revision || model.addedId === pageId)
      ? model.setupGoalSuggestion.action
      : null;
  const action = current ? current.action : (saved.action ?? detected);
  const changed = Boolean(brief) && action !== saved.action;

  function choose(action: Action) {
    if (brief) setChoice({ scope, pageId, revision: brief.revision, action });
  }

  function review() {
    if (!model.data.availableActions.canRequestAnalysis) return;
    model.openAnalysis(
      full ? "audit_full" : "page_check",
      brief && (changed || (full && action))
        ? { pageId, revision: brief.revision, action, changed }
        : undefined,
    );
  }

  return {
    canEdit: Boolean(brief),
    atPageLimit,
    suggested: !current && !saved.action && Boolean(detected),
    action,
    role: saved.role,
    changed,
    choose,
    review,
  };
}
