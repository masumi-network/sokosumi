import type {
  ProjectSeoSiteSpeed,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import type { SeoActionBucket } from "./seo-overview-model";
import { seasonalIdeaTiming } from "./seo-seasonal-ideas-model";
import { seoPageKey } from "./seo-serp-features-model";
import { seoPageName, seoSiteUrl } from "./seo-shared";
import { type SeoCrawlCheck, seoSiteCrawlView } from "./seo-site-crawl-model";
import { seoSiteSpeedRows } from "./seo-speed-model";

// One selection at a time. Priority plan and earlier audits can include work from several topics.
export const SEO_UNIFIED_QUEUE_CATEGORIES = [
  "all",
  "plan",
  "content",
  "site",
  "earlier",
  "other",
  "foundations",
  "internal_links",
  "authority",
  "measurement",
] as const;

export type SeoUnifiedQueueCategory =
  (typeof SEO_UNIFIED_QUEUE_CATEGORIES)[number];

/** The Advanced sub tab a row of Actions opens. */
export type SeoSiteHealthJumpTarget = "crawl" | "speed" | "indexing" | "pages";

export interface SeoSiteSpeedIssueSummary {
  hasIssues: boolean;
  issueCount: number;
  passingCount: number;
  totalMeasured: number;
}

/**
 * Checks whether the latest Site speed report has any page failing or needing improvement on Core Web Vitals.
 * Fixes & actions shows one line with the count, failing or passing; the speed table is on the Speed sub tab of
 * Advanced.
 */
export function seoSiteSpeedIssues(
  siteSpeed: ProjectSeoSiteSpeed | null | undefined,
): SeoSiteSpeedIssueSummary {
  if (!siteSpeed?.rows.length) {
    return {
      hasIssues: false,
      issueCount: 0,
      passingCount: 0,
      totalMeasured: 0,
    };
  }
  const rows = seoSiteSpeedRows(siteSpeed);
  let issueCount = 0;
  let passingCount = 0;
  for (const { verdict } of rows) {
    if (verdict.worst === "poor" || verdict.worst === "needs_improvement") {
      issueCount += 1;
    } else if (verdict.worst === "good") {
      passingCount += 1;
    }
  }
  return {
    hasIssues: issueCount > 0,
    issueCount,
    passingCount,
    totalMeasured: issueCount + passingCount,
  };
}

type SeasonalIdea = NonNullable<ProjectSeoWorkspace["seasonalIdeas"]>[number];

/** Where a seasonal idea stands today: its window passed, its preparation is due now, or it comes later. */
export function seoSeasonalStatus(
  timing: ReturnType<typeof seasonalIdeaTiming>,
): "passed" | "now" | "upcoming" | null {
  if (timing.passed) return "passed";
  if (timing.isNow) return "now";
  return timing.upcoming.length > 0 ? "upcoming" : null;
}

/**
 * The impact group of each row that is not a saved action, on the worklist's scale, so one list sorts every
 * row by impact: a competitor gap, a seasonal page due now and a major crawl problem lead with the high fixes.
 */
export const seoQueueRowBucket = {
  contentPlan: (gap: boolean): SeoActionBucket => (gap ? "high" : "low"),
  seasonal: (idea: SeasonalIdea, now: Date): SeoActionBucket => {
    const status = seoSeasonalStatus(seasonalIdeaTiming(idea, now));
    return status === "now"
      ? "high"
      : status === "upcoming"
        ? "low"
        : "suggestions";
  },
  crawl: (item: SeoCrawlActionItem): SeoActionBucket =>
    item.severity === "major" ? "high" : "low",
  research: (): SeoActionBucket => "low",
};

export interface SeoCrawlActionItem {
  id: string;
  check: SeoCrawlCheck;
  severity: "major" | "minor";
  total: number;
  /** Affected page paths/URLs (first few for inline display, all for page filtering). */
  urls: string[];
  sampleLabels: string[];
  target: "crawl";
}

/**
 * Extracts actionable site-crawl findings (`state === "found"`) so problems like "Noindex pages in the sitemap"
 * surface directly inside Fixes & actions with a jump link to Advanced -> Crawl.
 */
export function seoCrawlActionItems(
  workspace: Pick<ProjectSeoWorkspace, "observations" | "pages">,
): SeoCrawlActionItem[] {
  const full = workspace.observations.find((row) => row.kind === "audit_full");
  const view = seoSiteCrawlView(full?.siteCrawl);
  if (!view || view.state !== "crawled") return [];
  const items: SeoCrawlActionItem[] = [];
  for (const row of view.rows) {
    if (row.state !== "found") continue;
    const urls: string[] = [];
    const sampleLabels: string[] = [];
    for (const entry of row.items) {
      if (entry.url && entry.label) urls.push(entry.label);
      if (entry.urls?.length) urls.push(...entry.urls);
      if (sampleLabels.length < 3 && entry.label) {
        sampleLabels.push(entry.label);
      }
    }
    items.push({
      id: `crawl:${row.check}`,
      check: row.check,
      severity: row.severity,
      total: row.total,
      urls,
      sampleLabels,
      target: "crawl",
    });
  }
  return items;
}

export interface SeoResearchActionItem {
  id: string;
  kind: "search_console_actions" | "partial_research";
  count: number;
  title?: string;
  stageName?: string;
  urls: string[];
  /** Search Console actions open Indexing; a partial research stage opens Pages, where the research checks are. */
  target: "indexing" | "pages";
}

/**
 * Extracts actionable items from internal Audit research (e.g. Search Console discovery actions or partial
 * research stages) so relevant issues surface in Fixes & actions with a jump link to their Advanced sub tab.
 */
export function seoResearchActionItems(
  workspace: Pick<ProjectSeoWorkspace, "observations">,
  discovery?: NonNullable<
    ProjectSeoWorkspace["auditSearchConsole"]
  >[number]["discovery"],
): SeoResearchActionItem[] {
  const items: SeoResearchActionItem[] = [];
  if (discovery?.actions.length) {
    const urls = discovery.actions.flatMap((item) =>
      item.url ? [item.url] : [],
    );
    items.push({
      id: "research:search_console_actions",
      kind: "search_console_actions",
      count: discovery.actions.length,
      title: discovery.actions[0]?.action || discovery.actions[0]?.evidence,
      urls,
      target: "indexing",
    });
  }
  const latestResearch = workspace.observations.find(
    (row) => row.checklistBreakdown?.research?.length,
  )?.checklistBreakdown?.research;
  const partial = latestResearch
    ?.flatMap((entry) => entry.stages)
    .find((stage) => stage.status === "partial");
  if (partial) {
    items.push({
      id: `research:partial:${partial.name}`,
      kind: "partial_research",
      count: 1,
      stageName: partial.name,
      urls: [],
      target: "pages",
    });
  }
  return items;
}

/** Normalizes a page URL for consistent per-page matching across actions, findings, and crawl items. */
function pageMatchKey(url: string): string {
  const key = seoPageKey(url);
  return key.length > 1 && key.endsWith("/") ? key.slice(0, -1) : key;
}

/** True when an item's associated page URL(s) match the selected page filter URL. */
export function seoMatchesPageFilter(
  itemUrls: readonly (string | null | undefined)[],
  selectedPageUrl: string | null,
): boolean {
  if (!selectedPageUrl) return true;
  const targetKey = pageMatchKey(selectedPageUrl);
  return itemUrls.some((url) => {
    if (!url || !URL.canParse(url)) return false;
    return pageMatchKey(url) === targetKey;
  });
}

export interface SeoPageFilterOption {
  id: string;
  url: string;
  label: string;
  count: number;
}

/**
 * Builds the compact per-page filter pills above the unified Actions queue.
 * Only lists pages that have at least one item in the queue, sorted by count descending.
 */
export function seoActionPageFilters(
  workspace: ProjectSeoWorkspace,
  itemUrlGroups: readonly (readonly (string | null | undefined)[])[],
  homeLabel: string,
  selectedGroups?: typeof itemUrlGroups,
): SeoPageFilterOption[] {
  if (workspace.pages.length <= 1) return [];
  const site = seoSiteUrl(workspace);
  // Keep the other pages selectable when a category has no matches there.
  const available = new Set(
    itemUrlGroups.flatMap((group) =>
      group.flatMap((url) =>
        url && URL.canParse(url) ? [pageMatchKey(url)] : [],
      ),
    ),
  );
  const counts = Object.create(null) as Record<string, number>;
  for (const page of workspace.pages) {
    counts[pageMatchKey(page.url)] = 0;
  }
  for (const group of selectedGroups ?? itemUrlGroups) {
    const matchedKeys = new Set<string>();
    for (const url of group) {
      if (!url || !URL.canParse(url)) continue;
      const key = pageMatchKey(url);
      if (key in counts) matchedKeys.add(key);
    }
    for (const key of matchedKeys) {
      counts[key] += 1;
    }
  }
  return workspace.pages
    .map((page) => ({
      id: page.id,
      url: page.url,
      label: seoPageName(page.url, site, homeLabel),
      count: counts[pageMatchKey(page.url)] ?? 0,
    }))
    .filter((option) => available.has(pageMatchKey(option.url)))
    .sort((a, b) => b.count - a.count);
}
