import type { z } from "@hono/zod-openapi";
import type { seoRecheckSummarySchema } from "@/schemas/seo-recheck.schema";
import {
  checksByIssue,
  type RecheckAudit,
  recheckOutcome,
} from "./project-seo-audit-recheck";
import {
  issueIdentity,
  SEO_ISSUE_SEVERITIES,
} from "./project-seo-check-identity";
import { normalizeSeoUrl } from "./project-seo-store";
import { seoHistorySiteKey } from "./seo-task-plan-history-projection";

type Summary = z.infer<typeof seoRecheckSummarySchema>;
type FindingResult = keyof Summary["findings"];
type ActionResult = keyof Summary["actions"];

function baselineFor(next: RecheckAudit, earlier: RecheckAudit[]) {
  const current = next.payload;
  const site = seoHistorySiteKey(current.pageUrls[0]);
  const pages = new Set(current.pageUrls.map(normalizeSeoUrl));
  return earlier.find(
    ({ payload, observedAt }) =>
      observedAt < next.observedAt &&
      payload.countryCode === current.countryCode &&
      payload.languageCode === current.languageCode &&
      site &&
      seoHistorySiteKey(payload.pageUrls[0]) === site &&
      (current.kind === "audit_full"
        ? payload.kind === "audit_full"
        : payload.pageUrls.some((page) => pages.has(normalizeSeoUrl(page)))),
  );
}

function actionResult(
  ids: string[],
  results: Map<string, FindingResult>,
): ActionResult {
  const outcomes = ids.map((id) => results.get(id) ?? "unverified");
  if (outcomes.includes("passed"))
    return outcomes.every((item) => item === "passed") ? "passed" : "partial";
  return outcomes.includes("stillOpen") ? "stillOpen" : "unverified";
}

/**
 * Compare the two reports as captured, independent of any previous action status.
 * The indices refer to the baseline payload's arrays, so even a 5,000-finding
 * report can retain every outcome without duplicating URLs, text or evidence.
 * Earlier reports arrive in SEO_EVIDENCE_ORDER.
 */
export function seoRecheckRecord(next: RecheckAudit, earlier: RecheckAudit[]) {
  const baseline = baselineFor(next, earlier);
  if (!baseline)
    return { baselineId: null, baselineAt: null, reason: "no_baseline" };

  const before = checksByIssue(baseline.payload);
  const after = checksByIssue(next.payload);
  const results = new Map<string, FindingResult>();
  const findingIndices: Record<FindingResult, number[]> = {
    passed: [],
    stillOpen: [],
    unverified: [],
  };
  const actionIndices: Record<ActionResult, number[]> = {
    passed: [],
    partial: [],
    stillOpen: [],
    unverified: [],
  };

  for (const [index, finding] of baseline.payload.findings.entries()) {
    const key = issueIdentity(baseline.payload, finding);
    const previous = before.get(key);
    const current = after.get(key);
    let result: FindingResult = "unverified";
    if (
      finding.device &&
      previous?.result === "fired" &&
      current &&
      previous.finalUrl === current.finalUrl &&
      previous.pageOnly === current.pageOnly
    ) {
      const outcome = recheckOutcome(
        { audit: baseline, check: previous },
        { audit: next, check: current },
      );
      if (outcome === "closed") result = "passed";
      if (outcome === "still_fired") result = "stillOpen";
    }
    if (SEO_ISSUE_SEVERITIES.has(finding.severity))
      findingIndices[result].push(index);
    results.set(finding.id, results.has(finding.id) ? "unverified" : result);
  }

  for (const [index, action] of baseline.payload.actions.entries())
    actionIndices[actionResult(action.findingIds, results)].push(index);

  const summary: Summary = {
    baselineId: baseline.id,
    baselineAt: baseline.observedAt.toISOString(),
    findings: {
      passed: findingIndices.passed.length,
      stillOpen: findingIndices.stillOpen.length,
      unverified: findingIndices.unverified.length,
    },
    actions: {
      passed: actionIndices.passed.length,
      partial: actionIndices.partial.length,
      stillOpen: actionIndices.stillOpen.length,
      unverified: actionIndices.unverified.length,
    },
  };
  return { ...summary, findingIndices, actionIndices };
}
