import type { ProjectSeoWorkspace } from "@sokosumi/core-client";

const RANK = { high: 0, medium: 1, low: 2 } as const;

/**
 * The findings of the latest full audit, the most severe and then the surest first. Observations come newest
 * first. An earlier audit never stands in for the latest one: a finding that was fixed must not come back.
 */
export function seoIntentMismatches(workspace: ProjectSeoWorkspace) {
  const audit = workspace.observations.find((row) => row.kind === "audit_full");
  if (!audit?.intentMismatches?.length) return null;
  return {
    observedAt: audit.observedAt,
    findings: [...audit.intentMismatches].sort(
      (a, b) =>
        RANK[a.severity] - RANK[b.severity] ||
        RANK[a.confidence] - RANK[b.confidence],
    ),
  };
}
