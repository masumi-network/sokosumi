import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { parseAsStringLiteral } from "nuqs";
import { seoArticleHistory } from "./seo-article-dates-model";
import { currentDiscoveryResult } from "./seo-audit-discovery";
import { seoIndexStatusView } from "./seo-index-triage-model";
import { actionablePageDetails, seoOverviewModel } from "./seo-overview-model";
import { seoRunAction } from "./seo-setup-model";
import { seoSiteCrawlView } from "./seo-site-crawl-model";
import { seoSpeedOutsideTable } from "./seo-speed-model";
import { lastAuditResearch, seoSummary } from "./seo-summary-model";

/** The Advanced sub tabs, in the order of the tab bar. The first one with data is the default and stays out of the URL. */
export const SEO_ADVANCED_VIEWS = [
  "crawl",
  "speed",
  "indexing",
  "pages",
  "content",
  "compare",
  "checks",
] as const;
export type SeoAdvancedView = (typeof SEO_ADVANCED_VIEWS)[number];

/** The URL state of the Advanced sub tab. */
export const seoAdvancedViewParam = parseAsStringLiteral(
  SEO_ADVANCED_VIEWS,
).withOptions({ history: "push" });

type SeoDiscovery = NonNullable<
  ProjectSeoWorkspace["auditSearchConsole"]
>[number]["discovery"];

/** The rows of the audit research, each shown on the sub tab of its subject. */
export type SeoResearchRow = "checks" | "speed" | "site" | "console";

/** The rows of the audit research that have data. */
export function seoResearchRows(
  workspace: ProjectSeoWorkspace,
  discovery?: SeoDiscovery,
): Set<SeoResearchRow> {
  const audit = lastAuditResearch(workspace);
  const full = workspace.observations.find((row) => row.kind === "audit_full");
  // The site speed table shows its pages; the row keeps each measurement of the audit that the table lacks.
  const speed = seoSpeedOutsideTable(
    full?.pageSpeed,
    workspace.siteSpeed?.observationId === full?.id
      ? workspace.siteSpeed
      : null,
  );
  const shown: Record<SeoResearchRow, boolean> = {
    checks: Boolean(audit?.checklistBreakdown?.research?.length),
    speed: Boolean(full && speed?.length),
    site: Boolean(workspace.siteEvidence),
    console: Boolean(
      discovery && discovery.actions.length + discovery.changes.length > 0,
    ),
  };
  return new Set(
    (Object.keys(shown) as SeoResearchRow[]).filter((row) => shown[row]),
  );
}

/** The sub tabs of Advanced that have data, and what their sections read. A sub tab without data is left out. */
export function seoAdvanced(
  data: ProjectSeoWorkspace,
  hasBriefPriorities = false,
) {
  const overview = seoOverviewModel(data);
  const discovery = currentDiscoveryResult(data)?.discovery;
  const research = seoResearchRows(data, discovery);
  const index = seoIndexStatusView(data);
  const articles = seoArticleHistory(data);
  const onTimeline = new Set(data.timeline.map((event) => event.observationId));
  const comparisons = seoComparisons(data);
  const run = seoRunAction(data);
  const shown: Record<SeoAdvancedView, boolean> = {
    compare: comparisons.length > 0,
    checks: Boolean(run?.kinds.length),
    // The section reads the newest full audit only, so the sub tab does too.
    crawl:
      Boolean(
        seoSiteCrawlView(
          data.observations.find((row) => row.kind === "audit_full")?.siteCrawl,
        ),
      ) || research.has("site"),
    speed:
      Boolean(
        data.siteSpeed &&
          (data.siteSpeed.rows.length > 0 || data.siteSpeed.notChecked?.count),
      ) || research.has("speed"),
    indexing:
      index.pages.length > 0 ||
      index.alone.length > 0 ||
      Boolean(data.siteSearchConsole?.indexCoverage?.action) ||
      research.has("console"),
    pages:
      hasBriefPriorities ||
      actionablePageDetails(overview.diagnostics).length > 0 ||
      data.observations.some((row) => !onTimeline.has(row.id)) ||
      Boolean(seoSummary(data).tests) ||
      research.has("checks"),
    content:
      articles.groups.size > 0 ||
      articles.singles.length > 0 ||
      Boolean(
        data.siteSearchConsole?.refreshQueue?.rows.length ||
          data.siteSearchConsole?.refreshQueue?.coverage.length ||
          data.siteSearchConsole?.cannibalization?.queries.length ||
          data.siteSearchConsole?.cannibalization?.coverage.length,
      ),
  };
  return {
    views: SEO_ADVANCED_VIEWS.filter((view) => shown[view]),
    overview,
    discovery,
    comparisons,
    run,
  };
}

/** Only the checks in this selection. A missing comparison never borrows the previous run's numbers. */
export function seoComparisons(
  data: Pick<ProjectSeoWorkspace, "runs" | "scope">,
) {
  const { from, to } = data.scope;
  return (data.runs ?? [])
    .filter((run) => {
      // Timeline rows include dates outside the loaded report period.
      const day = new Date(run.observedAt).toISOString().slice(0, 10);
      if ((from && day < from) || (to && day > to)) return false;
      const check = run.recheck;
      return (
        run.runDiff ||
        (check &&
          [check.actions, check.findings].some((group) =>
            Object.values(group).some((count) => count > 0),
          ))
      );
    })
    .toSorted((a, b) => +new Date(b.observedAt) - +new Date(a.observedAt));
}
