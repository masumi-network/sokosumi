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
  planStep: (stepIndex: number) => String(stepIndex),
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
  const keys = new Set(
    (workspace.reviewDismissals ?? []).map((target) => seoReviewKey(target)),
  );
  return {
    has: (target: SeoReviewTarget) => keys.has(seoReviewKey(target)),
    count: keys.size,
  };
}

export type SeoReviewDismissals = ReturnType<typeof seoReviewDismissals>;
