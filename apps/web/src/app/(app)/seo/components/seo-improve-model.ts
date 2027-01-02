import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { isSeoStatisticsGapNote } from "@sokosumi/utils";
import { seoIndexAssessments } from "./seo-index-triage-model";
import { latestSeoMeasurements } from "./seo-statistics-model";

/** The step that fills a gap, where the reader may take it. */
export type SeoAuditGapFix =
  | "connect_search_console"
  | "connect_ga4"
  | "sync"
  | "run_check";

type SeoCustomerAuditGap = {
  /** A message key under "App.Seo.improve.gaps". */
  message:
    | "noSearchConsole"
    | "noSearchTraffic"
    | "noAnalytics"
    | "noEvents"
    | "statisticsIncomplete"
    | "checksIncomplete"
    | "noCheck"
    | "paidOff"
    | "historyLimited";
  count?: number;
  fix: SeoAuditGapFix | null;
};

/**
 * Whether a filter narrows the statistics Core returns: a sync counts only for its exact page group,
 * channel and search type, and Search Console stores "organic" only. A narrowed view can lack a connected
 * source's data. Web search is the default search type, so it does not narrow.
 */
export function seoViewNarrowed(filters: {
  channel?: string | null;
  pageId?: string | null;
  scopeId?: string | null;
  searchType?: string | null;
}) {
  return Boolean(
    filters.channel ||
      filters.pageId ||
      filters.scopeId ||
      (filters.searchType && filters.searchType !== "web"),
  );
}

/** Which Google sources the saved statistics of these pages come from. */
function connectedSources(data: ProjectSeoWorkspace) {
  const latest = latestSeoMeasurements(data.metrics);
  const selectedIds = new Set(data.scope.pageIds);
  const selectedUrls = new Set(
    data.pages
      .filter((page) => selectedIds.has(page.id))
      .map((page) => page.url),
  );
  const auditTraffic = data.auditSearchConsole?.some(
    (audit) =>
      audit.pageUrls.length > 0 &&
      audit.pageUrls.every((url) => selectedUrls.has(url)) &&
      (audit.clicks !== null ||
        audit.impressions !== null ||
        audit.queries != null),
  );
  return {
    search_console:
      auditTraffic ||
      data.searchQueries !== null ||
      latest.some((metric) => metric.source === "search_console"),
    ga4: latest.some((metric) => metric.source === "ga4"),
  };
}

function latestSeoCheck(data: ProjectSeoWorkspace) {
  return data.observations.find(
    ({ coverage }) =>
      coverage.checked + coverage.skipped + coverage.failed > 0 ||
      coverage.modules !== undefined,
  );
}

export function seoHelpContext(
  data: ProjectSeoWorkspace,
  narrowed: boolean,
  running: boolean,
  /** Whether a source beside Google gives the visits. Undefined while that is not known. */
  otherAnalytics: boolean | undefined,
) {
  const coverage = latestSeoCheck(data)?.coverage;
  const gaps = seoCustomerAuditGaps(data, narrowed).flatMap((gap) => {
    if (running && gap.message === "noCheck") return [];
    if (gap.message !== "noAnalytics" || otherAnalytics === false) return [gap];
    // The other sources count visits only: signups and purchases stay unmeasured.
    return otherAnalytics ? [{ ...gap, message: "noEvents" as const }] : [];
  });
  return { coverage, gaps, running };
}

/**
 * What the data of these pages leaves out, from what the workspace already holds: the Google sources with no
 * sync, a last sync with missing data or cut search rows, a newest check with tests or optional checks that
 * gave no result, paid data that is off and history that is cut. Each gap shows once and never carries a
 * stored provider error or module name. A fix shows only where the reader may take it.
 */
export function seoCustomerAuditGaps(
  data: ProjectSeoWorkspace,
  narrowed = false,
): SeoCustomerAuditGap[] {
  const { canSyncMetrics, canRequestAnalysis, canUsePaidSearchData } =
    data.availableActions;
  const check = canRequestAnalysis ? "run_check" : null;
  const connected = connectedSources(data);
  const gaps: SeoCustomerAuditGap[] = [];
  // A narrowed view says nothing about a source it does not show.
  if (!connected.search_console && !narrowed) {
    const inspected = seoIndexAssessments(data).some(
      (assessment) => assessment.status !== "unavailable",
    );
    gaps.push({
      message: inspected ? "noSearchTraffic" : "noSearchConsole",
      fix: !inspected && canSyncMetrics ? "connect_search_console" : null,
    });
  }
  if (!connected.ga4 && !narrowed)
    gaps.push({
      message: "noAnalytics",
      fix: canSyncMetrics ? "connect_ga4" : null,
    });
  // Core says "unavailable" whenever there are no statistics; only a sync that read nothing is this gap.
  const syncGap = latestSeoMeasurements(data.metrics).some(
    (metric) =>
      metric.coverage === "unavailable" ||
      metric.notes.some(isSeoStatisticsGapNote),
  );
  // A new sync can fill a sync's gap, but Google cuts the query rows again.
  if (syncGap || data.searchQueries?.truncated)
    gaps.push({
      message: "statisticsIncomplete",
      fix: syncGap && canSyncMetrics ? "sync" : null,
    });
  // Observations come newest first; a statistics sync has no tests.
  const newest = latestSeoCheck(data);
  // A date filter or a cut of the checks can hide a check: no check in view is then no proof of none.
  const partView = Boolean(
    data.scope.from || data.scope.to || data.history.evidenceLimited,
  );
  if (!newest) {
    if (!partView && !data.runs?.length)
      gaps.push({ message: "noCheck", fix: check });
  } else {
    const { skipped, failed, modules } = newest.coverage;
    if (
      skipped > 0 ||
      failed > 0 ||
      modules?.notRequestedNames?.length ||
      modules?.failedNames?.length
    )
      gaps.push({ message: "checksIncomplete", fix: check });
  }
  if (canUsePaidSearchData === false)
    gaps.push({ message: "paidOff", fix: null });
  if (data.history.limited)
    gaps.push({
      message: "historyLimited",
      count: data.history.limit,
      fix: null,
    });
  return gaps;
}
