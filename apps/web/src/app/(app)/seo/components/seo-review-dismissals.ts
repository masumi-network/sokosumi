import type {
  ProjectSeoFinding,
  ProjectSeoReviewTarget,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";

export type SeoReviewTarget = Pick<
  ProjectSeoReviewTarget,
  "kind" | "observationId" | "targetId"
>;

/**
 * The target id of each kind of review item, as Core stores it. One id per thing a reader can dismiss, so a
 * dismissal written from one surface hides the same thing on every other.
 */
export const seoReviewTargetId = {
  finding: (finding: Pick<ProjectSeoFinding, "id">) => finding.id,
  planStep: (stepIndex: number, audience?: "task") =>
    audience === "task" ? `task-plan:${stepIndex}` : String(stepIndex),
  pageSpeed: (pageUrl: string, device: "mobile" | "desktop") =>
    JSON.stringify([pageUrl, device]),
  discoveryAction: (url: string, action: string) =>
    JSON.stringify([url, action]),
  propertySuggestion: (pageUrl: string) => pageUrl,
  siteTarget: (targetUrl: string) => targetUrl,
  /** A listing action is dismissed one place at a time; every other strategy action as a whole. */
  strategyAction: (index: number, placeUrl?: string | null) =>
    placeUrl ? JSON.stringify([index, placeUrl]) : String(index),
};

/** Named audit scopes take precedence over a page filter when Core reconstructs the reviewed list. */
export function seoReviewView(
  scope: Pick<ProjectSeoWorkspace["scope"], "id" | "from" | "to">,
  pageId?: string | null,
) {
  return {
    scopeId: scope.id ?? undefined,
    pageId: scope.id || !pageId ? undefined : pageId,
    from: scope.from ?? undefined,
    to: scope.to ?? undefined,
  };
}

export function seoReviewKey(target: SeoReviewTarget) {
  return JSON.stringify([target.kind, target.observationId, target.targetId]);
}

/**
 * The review items this reader dismissed, by kind, check and target. A dismissal names its check, so a row of a
 * later check is never hidden by it.
 */
export function seoReviewDismissals(
  workspace: Pick<ProjectSeoWorkspace, "reviewDismissals">,
) {
  const reasons = new Map(
    (workspace.reviewDismissals ?? []).map((target) => [
      seoReviewKey(target),
      target.reason,
    ]),
  );
  return {
    has: (target: SeoReviewTarget) => reasons.has(seoReviewKey(target)),
    /** The owner's note on a dismissed item, when they gave one. */
    reason: (target: SeoReviewTarget) => reasons.get(seoReviewKey(target)),
    count: reasons.size,
  };
}

export type SeoReviewDismissals = ReturnType<typeof seoReviewDismissals>;

/** A waiting action is settled only when every finding that supports it was dismissed on its report. */
export function seoActionFindingsDismissed(
  action: ProjectSeoWorkspace["actions"][number],
  reviews: SeoReviewDismissals,
) {
  return (
    (action.status === "recommended" || action.status === "needs_review") &&
    action.findingIds.length > 0 &&
    action.findingIds.every((targetId) =>
      reviews.has({
        kind: "finding",
        observationId: action.observationId,
        targetId,
      }),
    )
  );
}

/** One reason per finding row: a row of two devices is dismissed together, and the first note given stands for it. */
export function seoFindingDismissalReason(
  dismissals: SeoReviewDismissals,
  finding: { observationId: string; findingIds: string[] },
) {
  return finding.findingIds
    .map((targetId) =>
      dismissals.reason({
        kind: "finding",
        observationId: finding.observationId,
        targetId,
      }),
    )
    .find(Boolean);
}
