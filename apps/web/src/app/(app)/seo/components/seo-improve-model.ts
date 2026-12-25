import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  readSeoStatisticsNote,
  SEO_CAPABILITIES,
  SEO_CAPABILITY_GROUPS,
  type SeoCapability,
  type SeoStatisticsNoteGap,
} from "@sokosumi/utils";
import { seoIndexAssessments } from "./seo-index-triage-model";
import { latestSeoMeasurements } from "./seo-statistics-model";

/** The items not built yet, in the doc's groups and order; a group with no open item is left out. */
export function seoCapabilityGroups(
  catalog: readonly SeoCapability[] = SEO_CAPABILITIES,
) {
  const open = catalog.filter((item) => item.status !== "built");
  return SEO_CAPABILITY_GROUPS.map((group) => ({
    group,
    items: open.filter((item) => item.group === group),
  })).filter((group) => group.items.length > 0);
}

/** Related roadmap entries become one customer-facing limit, rather than a feature backlog. */
const CUSTOMER_LIMITATIONS = [
  { message: "site", groups: ["technical"] },
  { message: "content", groups: ["content"] },
  { message: "research", groups: ["keywords", "links"] },
  { message: "measurement", groups: ["local", "measurement", "ai"] },
  { message: "publishing", groups: ["workflow"] },
] as const;

export function seoCustomerLimitations(
  catalog: readonly SeoCapability[] = SEO_CAPABILITIES,
) {
  const openGroups = new Set(
    seoCapabilityGroups(catalog).map(({ group }) => group),
  );
  return CUSTOMER_LIMITATIONS.filter((limit) =>
    limit.groups.some((group) => openGroups.has(group)),
  ).map((limit) => limit.message);
}

/** The step that fills a gap, where the reader may take it. */
export type SeoAuditGapFix =
  | "connect_search_console"
  | "connect_ga4"
  | "sync"
  | "run_check";

export type SeoAuditGap = {
  /** A message key under "App.Seo.improve.gaps". */
  message:
    | "noSearchConsole"
    | "noSearchTraffic"
    | "noAnalytics"
    | "statisticsUnavailable"
    | SeoStatisticsNoteGap
    | "note"
    | "queriesTruncated"
    | "noCheck"
    | "notChecked"
    | "failed"
    | "modulesNotRequested"
    | "modulesFailed"
    | "paidOff"
    | "historyLimited";
  /** A stored note Core wrote in English, for a note the note catalog does not know. */
  note?: string;
  count?: number;
  /** Module or keyword names, for the reader's list format. */
  names?: string[];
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
) {
  const coverage = latestSeoCheck(data)?.coverage;
  const gaps = seoCustomerAuditGaps(data, narrowed).filter(
    (gap) => !running || gap.message !== "noCheck",
  );
  return { coverage, gaps, running };
}

/**
 * What the data of these pages leaves out, from what the workspace already holds: the Google sources with no
 * sync, the notes of the last sync, the search rows Google cut, the tests of the newest check without a result,
 * the optional checks it did not run, paid data that is off and history that is cut. A fix shows only where the
 * reader may take it.
 */
export function seoAuditGaps(
  data: ProjectSeoWorkspace,
  narrowed = false,
): SeoAuditGap[] {
  const { canSyncMetrics, canRequestAnalysis, canUsePaidSearchData } =
    data.availableActions;
  const sync = canSyncMetrics ? "sync" : null;
  const check = canRequestAnalysis ? "run_check" : null;
  const connected = connectedSources(data);
  const gaps: SeoAuditGap[] = [];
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
  const latest = latestSeoMeasurements(data.metrics);
  if (latest.some((metric) => metric.coverage === "unavailable"))
    gaps.push({ message: "statisticsUnavailable", fix: sync });
  const notes = new Set(latest.flatMap((metric) => metric.notes));
  // A routine note comes with every sync, and a flag note repeats a field read below (the cut query rows).
  for (const note of notes) {
    const reading = readSeoStatisticsNote(note);
    if (!reading) gaps.push({ message: "note", note, fix: sync });
    else if (reading.kind === "gap") {
      const { gap: message, count, names } = reading;
      gaps.push({
        message,
        ...(count === undefined ? {} : { count }),
        ...(names ? { names } : {}),
        fix: sync,
      });
    }
  }
  if (data.searchQueries?.truncated)
    gaps.push({
      message: "queriesTruncated",
      count: data.searchQueries.rowLimit,
      fix: null,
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
    if (skipped > 0)
      gaps.push({ message: "notChecked", count: skipped, fix: check });
    if (failed > 0) gaps.push({ message: "failed", count: failed, fix: check });
    if (modules?.notRequestedNames?.length)
      gaps.push({
        message: "modulesNotRequested",
        names: modules.notRequestedNames,
        fix: check,
      });
    if (modules?.failedNames?.length)
      gaps.push({
        message: "modulesFailed",
        names: modules.failedNames,
        fix: check,
      });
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

type CustomerAuditGap = {
  message:
    | "noSearchConsole"
    | "noSearchTraffic"
    | "noAnalytics"
    | "statisticsIncomplete"
    | "checksIncomplete"
    | "noCheck"
    | "paidOff"
    | "historyLimited";
  count?: number;
  fix: SeoAuditGapFix | null;
};

/** Deduplicate technical collection details and never display stored provider errors or module names. */
export function seoCustomerAuditGaps(
  data: ProjectSeoWorkspace,
  narrowed = false,
): CustomerAuditGap[] {
  const summarized = new Map<CustomerAuditGap["message"], CustomerAuditGap>();
  for (const gap of seoAuditGaps(data, narrowed)) {
    switch (gap.message) {
      case "noSearchConsole":
      case "noSearchTraffic":
      case "noAnalytics":
      case "noCheck":
      case "paidOff":
      case "historyLimited":
        summarized.set(gap.message, {
          message: gap.message,
          fix: gap.fix,
          ...(gap.count === undefined ? {} : { count: gap.count }),
        });
        break;
      case "notChecked":
      case "failed":
      case "modulesNotRequested":
      case "modulesFailed":
        summarized.set("checksIncomplete", {
          message: "checksIncomplete",
          fix: gap.fix,
        });
        break;
      default:
        summarized.set("statisticsIncomplete", {
          message: "statisticsIncomplete",
          fix: gap.fix ?? summarized.get("statisticsIncomplete")?.fix ?? null,
        });
    }
  }
  return [...summarized.values()];
}
