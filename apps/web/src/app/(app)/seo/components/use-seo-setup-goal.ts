import { useState } from "react";
import {
  type BriefPage,
  briefPage,
  canSetBriefPage,
  compatibleSecondary,
} from "./seo-brief-model";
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
    secondaryAction?: BriefPage["secondaryAction"];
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
  const secondaryAction = current
    ? current.secondaryAction
    : saved.secondaryAction;
  const changed =
    Boolean(brief) &&
    (action !== saved.action || secondaryAction !== saved.secondaryAction);

  function update(action: Action, secondary: BriefPage["secondaryAction"]) {
    if (brief)
      setChoice({
        scope,
        pageId,
        revision: brief.revision,
        action,
        secondaryAction: compatibleSecondary(action, secondary),
      });
  }

  const draft =
    brief && (changed || (full && action))
      ? { pageId, revision: brief.revision, action, secondaryAction, changed }
      : undefined;

  function review() {
    if (!model.data.availableActions.canRequestAnalysis) return;
    model.openAnalysis(full ? "audit_full" : "page_check", draft);
  }

  return {
    canEdit: Boolean(brief),
    atPageLimit,
    suggested: !current && !saved.action && Boolean(detected),
    action,
    role: saved.role,
    changed,
    secondaryAction,
    choose: (next: Action) => update(next, secondaryAction),
    chooseSecondary: full
      ? (next: BriefPage["secondaryAction"]) => update(action, next)
      : undefined,
    editBrief: () => model.setDialog("brief", draft),
    review,
  };
}
