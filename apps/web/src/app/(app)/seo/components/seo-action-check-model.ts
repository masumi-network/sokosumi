import type {
  ProjectSeoAction,
  ProjectSeoPage,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { SEO_COUNTRIES } from "./seo-form-model";
import { seoPageKey } from "./seo-serp-features-model";

/**
 * The rules the free page check reads from a page's raw HTML, as the SEO worker declares them (`RAW_ROWS` in
 * seo-bot `agent/lib/analysis-run.ts`). A fix of any other rule needs a rendered or a paid check, so a free check of
 * its page says nothing about it. Core answers a fix only from the rules its findings name.
 */
export const SEO_HTML_CHECK_ROWS: ReadonlySet<string> = new Set([
  "AC-01",
  "AC-05",
  "AC-07",
  "AC-08",
  "AC-09",
  "AC-10",
  "AC-11",
  "AC-12",
  "O-02",
  "O-06",
  "O-07",
  "O-09",
  "O-10",
  "O-15",
  "SD-01",
]);

const CLOSED_STATUSES: ReadonlySet<ProjectSeoAction["status"]> = new Set([
  "canceled",
  "failed",
]);

/** The page a free check reads, in the market of the check that found the fix. */
export interface SeoFixCheckTarget {
  page: ProjectSeoPage;
  countryCode: string;
  languageCode: string;
}

export type SeoFixCheck =
  | ({ ok: true } & SeoFixCheckTarget)
  | { ok: false; reason: "kind" | "closed" | "page" | "rules" | "market" };

/**
 * What a free check of a fix needs, when that check can answer the fix: a fix that is still open, on a page of the
 * workspace, whose findings all name rules the free check reads on that page, in the market of its own check. Core
 * keys an issue by page, rule, device and market, so without that check's market no later check can match it.
 */
export function seoFixCheckTarget(
  action: ProjectSeoAction,
  workspace: Pick<ProjectSeoWorkspace, "pages" | "findings" | "observations">,
): SeoFixCheck {
  if (action.kind !== "fix") return { ok: false, reason: "kind" };
  if (CLOSED_STATUSES.has(action.status))
    return { ok: false, reason: "closed" };
  const pageKey = seoPageKey(action.pageUrl);
  const page = workspace.pages.find((item) => seoPageKey(item.url) === pageKey);
  if (!page) return { ok: false, reason: "page" };
  const findings = workspace.findings.filter(
    (finding) =>
      finding.observationId === action.observationId &&
      action.findingIds.includes(finding.id),
  );
  if (
    !findings.length ||
    action.findingIds.some(
      (id) => !findings.some((finding) => finding.id === id),
    ) ||
    findings.some(
      (finding) =>
        seoPageKey(finding.pageUrl) !== pageKey ||
        !SEO_HTML_CHECK_ROWS.has(finding.rowId),
    )
  )
    return { ok: false, reason: "rules" };
  const source = workspace.observations.find(
    (row) => row.id === action.observationId,
  );
  if (
    !source?.countryCode ||
    !source.languageCode ||
    !/^[a-z]{2}$/.test(source.languageCode) ||
    !SEO_COUNTRIES.some((country) => country === source.countryCode)
  )
    return { ok: false, reason: "market" };
  return {
    ok: true,
    page,
    countryCode: source.countryCode,
    languageCode: source.languageCode,
  };
}
