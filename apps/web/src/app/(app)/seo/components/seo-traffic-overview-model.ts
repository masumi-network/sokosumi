import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { seoMarketEvidence, seoMarketsShown } from "./seo-markets-model";
import { sortQueryRows, topPages } from "./seo-search-model";
import { seoAiAssistants } from "./seo-traffic-model";

/** Saved selections and page rankings only help when there are pages to compare. */
export const MIN_PAGES_FOR_SELECTIONS = 2;

/** The Traffic sub tabs, in the order of the tab bar. Overview is the default and stays out of the URL. */
export const SEO_TRAFFIC_VIEWS = [
  "overview",
  "queries",
  "pages",
  "markets",
  "ai",
] as const;
export type SeoTrafficView = (typeof SEO_TRAFFIC_VIEWS)[number];

/** Rows each Overview list shows before its "View all". */
export const SEO_OVERVIEW_ROWS = 5;

/** The Top pages rows, or null when the section shows nothing: one page's totals are on the Performance card. */
export function seoTopPagesRows(data: ProjectSeoWorkspace) {
  const source = data.searchQueries;
  const rows = source ? topPages(source.rows) : [];
  return source && rows.length >= MIN_PAGES_FOR_SELECTIONS ? rows : null;
}

/** The country and device split has a row to show. A Discover or Google News sync has one without query rows. */
export function seoBreakdownShown(data: ProjectSeoWorkspace) {
  const source = data.searchBreakdown;
  return Boolean(
    source && (source.countries?.rows.length || source.devices?.rows.length),
  );
}

/**
 * The sub tabs that have data, Overview first. A sub tab without rows would only say "nothing here".
 * Pages lists the live report's pages wherever Search Console can report live, else the saved top pages.
 * The saved top pages stay below the live ones for the whole site: only they hold key events and the export.
 */
export function seoTrafficViews(
  data: ProjectSeoWorkspace,
  {
    pageId,
    livePages = false,
  }: {
    pageId?: string | null;
    /** Search Console can report the pages live. */
    livePages?: boolean;
  },
): SeoTrafficView[] {
  const shown: Record<SeoTrafficView, boolean> = {
    overview: true,
    queries: Boolean(data.searchQueries?.rows.length),
    pages: livePages || seoTopPagesRows(data) !== null,
    markets:
      seoBreakdownShown(data) ||
      seoMarketsShown(seoMarketEvidence(data, pageId)),
    ai: Boolean(seoAiAssistants(data.aiAssistantPages)?.rows.length),
  };
  return SEO_TRAFFIC_VIEWS.filter((view) => shown[view]);
}

/** The few rows and figures the Overview sub tab shows of each section. */
export function seoTrafficOverview(data: ProjectSeoWorkspace) {
  const queries = data.searchQueries?.rows ?? [];
  const assistants = seoAiAssistants(data.aiAssistantPages);
  const sessions = [...Map.groupBy(assistants?.rows ?? [], (row) => row.source)]
    .map(([source, rows]) => ({
      source,
      sessions: rows.reduce((total, row) => total + row.sessions, 0),
    }))
    .sort(
      (a, b) => b.sessions - a.sessions || a.source.localeCompare(b.source),
    );
  const countries = data.searchBreakdown?.countries?.rows ?? [];
  const mostClicks = countries.reduce(
    (max, row) => Math.max(max, row.clicks),
    0,
  );
  // A tie or no clicks cannot identify a single leading country.
  const leaders = countries.filter((row) => row.clicks === mostClicks);
  const devices = data.searchBreakdown?.devices?.rows ?? [];
  // Shares of clicks; a split with no click yet still says where it was seen.
  const byClicks = devices.some((row) => row.clicks > 0);
  const deviceTotal = devices.reduce(
    (total, row) => total + (byClicks ? row.clicks : row.impressions),
    0,
  );
  return {
    queries: sortQueryRows(queries, { key: "clicks", ascending: false }).slice(
      0,
      SEO_OVERVIEW_ROWS,
    ),
    pages: seoTopPagesRows(data)?.slice(0, SEO_OVERVIEW_ROWS) ?? null,
    /** Null without an AI Assistant read; no sources when the read had no row. */
    assistants: assistants
      ? {
          sources: sessions.length,
          sessions: sessions.reduce((total, row) => total + row.sessions, 0),
          top: sessions[0]?.source ?? null,
        }
      : null,
    devices: {
      byClicks,
      total: deviceTotal,
      shares: deviceTotal
        ? devices.map((row) => ({
            key: row.key,
            count: byClicks ? row.clicks : row.impressions,
            share: (byClicks ? row.clicks : row.impressions) / deviceTotal,
          }))
        : [],
    },
    topCountry: mostClicks > 0 && leaders.length === 1 ? leaders[0].key : null,
  };
}
