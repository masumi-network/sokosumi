import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { seoFoldCount } from "./seo-list-model";

type Competitor = ProjectSeoWorkspace["competitors"][number];

/**
 * Sites that hold a place in many search results and are no rival of a
 * business site: video, forums, encyclopedias, stores and vendor help pages.
 * An entry matches its own host and every subdomain of it.
 */
export const SEO_PLATFORM_HOSTS = [
  "youtube.com",
  "reddit.com",
  "wikipedia.org",
  "quora.com",
  "facebook.com",
  "instagram.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "pinterest.com",
  "tiktok.com",
  "medium.com",
  "github.com",
  "stackoverflow.com",
  "stackexchange.com",
  "superuser.com",
  "news.ycombinator.com",
  "amazon.com",
  "apps.apple.com",
  "support.apple.com",
  "discussions.apple.com",
  "play.google.com",
  "support.google.com",
  "support.microsoft.com",
  "answers.microsoft.com",
  // Software download portals and review directories: they rank for product keywords, but are not product rivals.
  "cnet.com",
  "informer.com",
  "apponic.com",
  "softonic.com",
  "softpedia.com",
  "macupdate.com",
  "filehippo.com",
  "alternativeto.net",
  "uptodown.com",
  "g2.com",
  "capterra.com",
  "trustpilot.com",
  "producthunt.com",
] as const;

/** A forum or a community of any vendor is no rival either: the first label of its host says so. */
const SEO_PLATFORM_LABELS = [
  "forum",
  "forums",
  "community",
  "discussions",
  "answers",
];

function isPlatform(host: string) {
  const labels = host.split(".");
  return (
    SEO_PLATFORM_HOSTS.some(
      (entry) => host === entry || host.endsWith(`.${entry}`),
    ) ||
    (labels.length > 2 && SEO_PLATFORM_LABELS.includes(labels[0]))
  );
}

/** The site of a URL: its host without "www.". A value that is no URL stays as written. */
export function seoHost(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** The root origin URL of a site (e.g. `https://download.cnet.com`), falling back to the original URL. */
export function seoSiteOrigin(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.origin && parsed.origin !== "null" ? parsed.origin : url;
  } catch {
    return url;
  }
}

export type SeoProductCompetitor = NonNullable<
  ProjectSeoWorkspace["productCompetitors"]
>[number];

export interface MatchedProductCompetitor {
  competitor: SeoProductCompetitor;
  host: string | null;
  /** True when the competitor's site is currently confirmed in the SEO workspace. */
  trackedInSeo: boolean;
  /** Existing persisted competitor row version for this exact URL, needed to avoid optimistic-lock 409s. */
  existingVersion: number | null;
  /** Lowest Google ranking position observed for this product competitor's site, if any. */
  bestRank: number | null;
  /** Latest-week estimated organic click share from Share of Voice, when measured. */
  searchClickShare: number | null;
}

export interface ProductComparisonRow {
  key: string;
  name: string;
  host: string | null;
  isSite: boolean;
  estimatedMonthlyVisits: number;
  trafficShare: number;
}

export interface ProductCompetitorComparison {
  siteHost: string | null;
  sitePriceModel:
    | NonNullable<
        NonNullable<ProjectSeoWorkspace["strategy"]>["business"]
      >["site"]["model"]
    | null;
  siteVisits: number | null;
  totalComparedVisits: number;
  rows: ProductComparisonRow[];
}

function normalizeBareHost(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(
      trimmed.includes("://") ? trimmed : `https://${trimmed}`,
    );
    return parsed.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return trimmed.toLowerCase().replace(/^www\./, "") || null;
  }
}

function canonicalCompetitorUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url.trim();
  }
}

/**
 * Computes a side-by-side organic traffic share comparison across the audited site and its verified/tracked
 * product competitors using stored `strategy.markets.hosts` estimates.
 */
export function buildProductCompetitorComparison(
  workspace: Pick<
    ProjectSeoWorkspace,
    "pages" | "productCompetitors" | "strategy"
  >,
): ProductCompetitorComparison | null {
  const products = (workspace.productCompetitors ?? []).filter(
    (row) => row.auditStatus !== "not_product",
  );
  if (!products.length) return null;
  const siteMarketHost =
    workspace.strategy?.markets?.hosts.find((row) => row.role === "site") ??
    null;
  const siteHost =
    (siteMarketHost?.host ? normalizeBareHost(siteMarketHost.host) : null) ??
    (workspace.pages[0]?.url
      ? normalizeBareHost(workspace.pages[0].url)
      : null);
  const siteVisits =
    siteMarketHost &&
    typeof siteMarketHost.etv === "number" &&
    Number.isFinite(siteMarketHost.etv) &&
    siteMarketHost.etv >= 0
      ? siteMarketHost.etv
      : null;
  const measuredProducts = products.filter(
    (row) =>
      typeof row.estimatedMonthlyVisits === "number" &&
      Number.isFinite(row.estimatedMonthlyVisits) &&
      row.estimatedMonthlyVisits >= 0,
  );
  const totalComparedVisits =
    (siteVisits ?? 0) +
    measuredProducts.reduce(
      (sum, row) => sum + (row.estimatedMonthlyVisits ?? 0),
      0,
    );
  const comparedEntityCount =
    (siteVisits !== null ? 1 : 0) + measuredProducts.length;
  const rows: ProductComparisonRow[] = [];
  // Require at least one measured product rival and two compared entities before computing share percentages.
  if (
    measuredProducts.length > 0 &&
    comparedEntityCount >= 2 &&
    totalComparedVisits > 0
  ) {
    if (siteVisits !== null) {
      rows.push({
        key: "site",
        name: siteHost ?? "",
        host: siteHost,
        isSite: true,
        estimatedMonthlyVisits: siteVisits,
        trafficShare: siteVisits / totalComparedVisits,
      });
    }
    const sortedProducts = [...measuredProducts].sort(
      (a, b) =>
        (b.estimatedMonthlyVisits ?? 0) - (a.estimatedMonthlyVisits ?? 0) ||
        a.name.localeCompare(b.name),
    );
    for (const item of sortedProducts) {
      const visits = item.estimatedMonthlyVisits ?? 0;
      const host = item.host
        ? normalizeBareHost(item.host)
        : item.websiteUrl
          ? normalizeBareHost(item.websiteUrl)
          : null;
      rows.push({
        key: item.id,
        name: item.name,
        host,
        isSite: false,
        estimatedMonthlyVisits: visits,
        trafficShare: visits / totalComparedVisits,
      });
    }
  }
  const sitePriceModel = workspace.strategy?.business?.site.model ?? null;
  if (!rows.length && (!sitePriceModel || sitePriceModel === "unknown")) {
    return null;
  }
  return {
    siteHost,
    sitePriceModel,
    siteVisits,
    totalComparedVisits,
    rows,
  };
}

/**
 * Matches a project's tracked Product Competitors against the SEO workspace's search competitors by host
 * so each product rival shows whether it is already tracked in SEO, its best observed search rank,
 * and its share of organic search clicks when measured.
 */
export function matchProductCompetitors(
  productCompetitors: readonly SeoProductCompetitor[],
  seoCompetitors: readonly Competitor[],
  shareOfVoice?: ProjectSeoWorkspace["shareOfVoice"],
): MatchedProductCompetitor[] {
  const byHost = Map.groupBy(
    seoCompetitors.filter((row) => row.role !== "page"),
    (row) => normalizeBareHost(row.url) ?? seoHost(row.url),
  );
  const latestWeek = shareOfVoice?.weeks.at(-1) ?? null;
  return productCompetitors.map((competitor) => {
    const host = competitor.host
      ? normalizeBareHost(competitor.host)
      : competitor.websiteUrl
        ? normalizeBareHost(competitor.websiteUrl)
        : null;
    const matches = host ? (byHost.get(host) ?? []) : [];
    const trackedInSeo = matches.some((row) => row.confirmed);
    const canonicalWebsite = competitor.websiteUrl
      ? canonicalCompetitorUrl(competitor.websiteUrl)
      : null;
    const existingRow = canonicalWebsite
      ? matches.find(
          (row) =>
            canonicalCompetitorUrl(row.url) === canonicalWebsite &&
            row.version > 0,
        )
      : undefined;
    const ranks = matches.flatMap((row) =>
      row.rank === null ? [] : [row.rank],
    );
    const shareEntry =
      host && latestWeek
        ? latestWeek.competitors.find(
            (row) => normalizeBareHost(row.domain) === host,
          )
        : undefined;
    return {
      competitor,
      host,
      trackedInSeo,
      existingVersion: existingRow ? existingRow.version : null,
      bestRank: ranks.length ? Math.min(...ranks) : null,
      searchClickShare: shareEntry ? shareEntry.share : null,
    };
  });
}

const UNRANKED = Number.POSITIVE_INFINITY;

export const SEO_COMPETITOR_SCOPE_FILTERS = ["all", "confirmed"] as const;
export type SeoCompetitorScopeFilter =
  (typeof SEO_COMPETITOR_SCOPE_FILTERS)[number];

export const SEO_COMPETITOR_RANK_FILTERS = [
  "all",
  "top3",
  "top10",
  "beyond10",
] as const;
export type SeoCompetitorRankFilter =
  (typeof SEO_COMPETITOR_RANK_FILTERS)[number];

export const SEO_COMPETITOR_LINK_FILTERS = ["all", "linked"] as const;
export type SeoCompetitorLinkFilter =
  (typeof SEO_COMPETITOR_LINK_FILTERS)[number];

export const SEO_COMPETITOR_SORTS = [
  "rank",
  "site",
  "pages",
  "backlinks",
  "domains",
] as const;
export type SeoCompetitorSort = (typeof SEO_COMPETITOR_SORTS)[number];

/** The direction a column sorts in on its first click: best position and A to Z go up, counts go down. */
export const SEO_COMPETITOR_SORT_ASCENDING: Record<SeoCompetitorSort, boolean> =
  { rank: true, site: true, pages: false, backlinks: false, domains: false };

/** A click on a column header: the sorted column flips its direction, another column starts in its own. */
export function nextCompetitorSort(
  current: Pick<SeoCompetitorFacetFilters, "sortBy" | "sortReversed">,
  sortBy: SeoCompetitorSort,
): Pick<SeoCompetitorFacetFilters, "sortBy" | "sortReversed"> {
  return {
    sortBy,
    sortReversed: current.sortBy === sortBy ? !current.sortReversed : false,
  };
}

export interface SeoCompetitorKeyword {
  keyword: string;
  position: number | null;
}

export interface SeoCompetitorFacetFilters {
  keyword: string;
  pageUrl: string;
  rankBucket: SeoCompetitorRankFilter;
  linkFilter: SeoCompetitorLinkFilter;
  sortBy: SeoCompetitorSort;
  /** True when the column sorts against its first-click direction. */
  sortReversed?: boolean;
}

export const DEFAULT_SEO_COMPETITOR_FACETS: SeoCompetitorFacetFilters = {
  keyword: "all",
  pageUrl: "all",
  rankBucket: "all",
  linkFilter: "all",
  sortBy: "rank",
};

export type SeoCompetitorSite = {
  host: string;
  /** The page the row shows: a page the reader chose, else the best placed one. */
  lead: Competitor;
  /** Every page of the site, the lead first. */
  pages: Competitor[];
  /** The best place a page of the site holds; null where no page has one. */
  best: number | null;
  /** Distinct keywords this site ranks for across its observed pages, best position first. */
  keywords: SeoCompetitorKeyword[];
  /** Distinct audited site page URLs where this competitor surfaced. */
  scopePageUrls: string[];
};

export type FilteredSeoCompetitorSite = SeoCompetitorSite & {
  /** Rank shown in the Best position pill: keyword-specific when filtered by keyword, else site best. */
  displayRank: number | null;
};

/** Matches a search query against a competitor's URL or any of its ranked keywords. */
export function competitorMatchesSearch(
  row: Competitor,
  query: string,
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  if (row.url.toLocaleLowerCase().includes(needle)) return true;
  return (row.keywords ?? []).some((entry) =>
    entry.keyword.toLocaleLowerCase().includes(needle),
  );
}

function mergeSiteKeywords(
  pages: readonly Competitor[],
): SeoCompetitorKeyword[] {
  const byKey = new Map<string, SeoCompetitorKeyword>();
  for (const page of pages) {
    for (const entry of page.keywords ?? []) {
      const label = entry.keyword.trim();
      if (!label) continue;
      const key = label.normalize("NFKC").toLowerCase();
      const existing = byKey.get(key);
      if (
        !existing ||
        (entry.position ?? UNRANKED) < (existing.position ?? UNRANKED)
      ) {
        byKey.set(key, {
          keyword: existing?.keyword ?? label,
          position: entry.position,
        });
      }
    }
  }
  return [...byKey.values()].sort(
    (left, right) =>
      (left.position ?? UNRANKED) - (right.position ?? UNRANKED) ||
      left.keyword.localeCompare(right.keyword),
  );
}

/**
 * Competitor pages as one row per site. A check lists several pages of one
 * site; a site is one rival. The sites the reader chose come first, then the
 * best placed; sites without a place keep the order of the check. Platforms are
 * apart: a site the reader chose is never one.
 */
export function competitorSites(rows: Competitor[]) {
  const chosen = (row: Competitor) => row.confirmed || row.source === "saved";
  const all = [...Map.groupBy(rows, (row) => seoHost(row.url))].map(
    ([host, group]): SeoCompetitorSite & { platform: boolean } => {
      const pages = group.toSorted(
        (left, right) =>
          Number(chosen(right)) - Number(chosen(left)) ||
          (left.rank ?? UNRANKED) - (right.rank ?? UNRANKED),
      );
      const ranks = pages.flatMap((row) =>
        row.rank === null ? [] : [row.rank],
      );
      const scopePageUrls = [
        ...new Set(pages.flatMap((row) => row.scopePageUrls ?? [])),
      ];
      return {
        host,
        lead: pages[0],
        pages,
        best: ranks.length ? Math.min(...ranks) : null,
        keywords: mergeSiteKeywords(pages),
        scopePageUrls,
        platform: !pages.some(chosen) && isPlatform(host),
      };
    },
  );
  const ordered = all.toSorted(
    (left, right) =>
      Number(chosen(right.lead)) - Number(chosen(left.lead)) ||
      (left.best ?? UNRANKED) - (right.best ?? UNRANKED) ||
      right.pages.length - left.pages.length ||
      (right.lead.referringDomains ?? -1) - (left.lead.referringDomains ?? -1),
  );
  return {
    sites: ordered.filter((site) => !site.platform),
    platforms: ordered.filter((site) => site.platform),
  };
}

/** Rival sites in search results, the count the Competitors tab and the Agent plan both show. */
export function seoRankingSiteCount(rows: readonly Competitor[]) {
  return competitorSites(rows.filter((row) => row.role !== "page")).sites
    .length;
}

/** Distinct ranked keywords across Search competitor sites, most frequent first. */
export function competitorKeywordOptions(
  sites: readonly SeoCompetitorSite[],
): Array<{ keyword: string; count: number }> {
  const counts = new Map<string, { keyword: string; count: number }>();
  for (const site of sites) {
    const seenOnSite = new Set<string>();
    for (const entry of site.keywords) {
      const key = entry.keyword.normalize("NFKC").toLowerCase();
      if (seenOnSite.has(key)) continue;
      seenOnSite.add(key);
      const current = counts.get(key);
      counts.set(key, {
        keyword: current?.keyword ?? entry.keyword,
        count: (current?.count ?? 0) + 1,
      });
    }
  }
  return [...counts.values()].sort(
    (left, right) =>
      right.count - left.count || left.keyword.localeCompare(right.keyword),
  );
}

/** Distinct audited site pages that surfaced Search competitors, most frequent first. */
export function competitorPageOptions(
  sites: readonly SeoCompetitorSite[],
): Array<{ pageUrl: string; count: number }> {
  const counts = new Map<string, number>();
  for (const site of sites) {
    for (const pageUrl of site.scopePageUrls) {
      counts.set(pageUrl, (counts.get(pageUrl) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([pageUrl, count]) => ({ pageUrl, count }))
    .sort(
      (left, right) =>
        right.count - left.count || left.pageUrl.localeCompare(right.pageUrl),
    );
}

export function competitorKeywordKey(keyword: string): string {
  return keyword.normalize("NFKC").toLowerCase();
}

export function resolveEffectiveCompetitorFacets(
  facets: SeoCompetitorFacetFilters,
  keywordOptions: ReadonlyArray<{ keyword: string }>,
  pageOptions: ReadonlyArray<{ pageUrl: string }>,
): SeoCompetitorFacetFilters {
  const keywordKey =
    facets.keyword === "all" ? null : competitorKeywordKey(facets.keyword);
  return {
    ...facets,
    keyword:
      keywordKey !== null &&
      keywordOptions.some(
        (option) => competitorKeywordKey(option.keyword) === keywordKey,
      )
        ? facets.keyword
        : "all",
    pageUrl:
      facets.pageUrl !== "all" &&
      pageOptions.some((option) => option.pageUrl === facets.pageUrl)
        ? facets.pageUrl
        : "all",
  };
}

export function orderCompetitorKeywords(
  keywords: readonly SeoCompetitorKeyword[],
  activeKeyword: string,
): SeoCompetitorKeyword[] {
  if (activeKeyword === "all") return [...keywords];
  const activeKey = competitorKeywordKey(activeKeyword);
  return [
    ...keywords.filter(
      (entry) => competitorKeywordKey(entry.keyword) === activeKey,
    ),
    ...keywords.filter(
      (entry) => competitorKeywordKey(entry.keyword) !== activeKey,
    ),
  ];
}

export function isChosenCompetitor(row: Competitor): boolean {
  return row.confirmed || row.source === "saved";
}

export function competitorColumnsShown(rows: readonly Competitor[]) {
  return {
    rank: rows.some((row) => row.rank !== null),
    backlinks: rows.some((row) => row.backlinks !== null),
    domains: rows.some((row) => row.referringDomains !== null),
  };
}

export function ownPageLead(own: readonly Competitor[]): Competitor | null {
  return own.reduce<Competitor | null>((best, row) => {
    if (!best) return row;
    return (row.referringDomains ?? -1) > (best.referringDomains ?? -1)
      ? row
      : best;
  }, null);
}

export function competitorDateRange(competitors: readonly Competitor[]): {
  newest: Competitor | undefined;
  oldestAt: Competitor["observedAt"];
} {
  const time = (value: string | Date | null) =>
    value ? new Date(value).getTime() : 0;
  const dated = competitors
    .filter((row) => row.role !== "page" && row.observationId && row.observedAt)
    .toSorted((a, b) => time(b.observedAt) - time(a.observedAt));
  return {
    newest: dated.at(0),
    oldestAt: dated.at(-1)?.observedAt ?? null,
  };
}

export function deriveCompetitorView(input: {
  filteredCompetitors: readonly Competitor[];
  allCompetitors: readonly Competitor[];
  search: string;
  expanded: boolean;
  siteFilter: SeoCompetitorScopeFilter;
  facets: SeoCompetitorFacetFilters;
}) {
  const own = input.filteredCompetitors.filter((row) => row.role === "page");
  const all = input.filteredCompetitors.filter((row) => row.role !== "page");
  const { sites, platforms } = competitorSites(all);
  const confirmedSites = sites.filter((site) => isChosenCompetitor(site.lead));
  const filterable =
    confirmedSites.length > 0 && confirmedSites.length < sites.length;
  const activeFilter: SeoCompetitorScopeFilter = filterable
    ? input.siteFilter
    : "all";
  const scopeSites = activeFilter === "confirmed" ? confirmedSites : sites;
  const keywordOptions = competitorKeywordOptions(scopeSites);
  const pageOptions = competitorPageOptions(scopeSites);
  const effectiveFacets = resolveEffectiveCompetitorFacets(
    input.facets,
    keywordOptions,
    pageOptions,
  );
  const listedSites = filterAndSortCompetitorSites(scopeSites, effectiveFacets);
  const facetsActive =
    hasActiveCompetitorFacets(effectiveFacets) || activeFilter !== "all";
  const hasLinkedSites = scopeSites.some(
    (site) => (site.lead.referringDomains ?? 0) > 0,
  );
  const visible = seoFoldCount(listedSites.length);
  const rows =
    input.expanded || input.search || facetsActive
      ? listedSites
      : listedSites.slice(0, visible);
  const { newest, oldestAt: oldest } = competitorDateRange(
    input.allCompetitors,
  );
  const shown = competitorColumnsShown(all);
  const mixed =
    activeFilter === "all" &&
    all.some(isChosenCompetitor) &&
    !all.every(isChosenCompetitor);
  const hasExportSites = seoRankingSiteCount(input.allCompetitors) > 0;
  return {
    own,
    sites,
    platforms,
    confirmedSites,
    filterable,
    activeFilter,
    keywordOptions,
    pageOptions,
    effectiveFacets,
    listedSites,
    facetsActive,
    hasLinkedSites,
    visible,
    rows,
    newest,
    oldest,
    shown,
    mixed,
    hasExportSites,
    ownLead: ownPageLead(own),
  };
}

export function hasActiveCompetitorFacets(
  filters: SeoCompetitorFacetFilters,
): boolean {
  return (
    filters.keyword !== "all" ||
    filters.pageUrl !== "all" ||
    filters.rankBucket !== "all" ||
    filters.linkFilter !== "all"
  );
}

function matchesRankBucket(
  rank: number | null,
  bucket: SeoCompetitorRankFilter,
): boolean {
  if (bucket === "all") return true;
  if (rank === null) return false;
  if (bucket === "top3") return rank <= 3;
  if (bucket === "top10") return rank <= 10;
  return rank > 10;
}

/** Filters and sorts Search competitor sites by keyword, audited page, rank bucket, linking sites, and sort order. */
export function filterAndSortCompetitorSites(
  sites: readonly SeoCompetitorSite[],
  filters: SeoCompetitorFacetFilters,
): FilteredSeoCompetitorSite[] {
  const keywordKey =
    filters.keyword === "all"
      ? null
      : filters.keyword.normalize("NFKC").toLowerCase();
  const chosen = (row: Competitor) => row.confirmed || row.source === "saved";

  const matched: FilteredSeoCompetitorSite[] = [];
  for (const site of sites) {
    if (
      filters.pageUrl !== "all" &&
      !site.scopePageUrls.includes(filters.pageUrl)
    ) {
      continue;
    }
    let displayRank = site.best;
    if (keywordKey !== null) {
      const kwMatch = site.keywords.find(
        (entry) => entry.keyword.normalize("NFKC").toLowerCase() === keywordKey,
      );
      if (!kwMatch) continue;
      displayRank = kwMatch.position ?? site.best;
    }
    if (!matchesRankBucket(displayRank, filters.rankBucket)) continue;
    if (
      filters.linkFilter === "linked" &&
      (site.lead.referringDomains ?? 0) <= 0
    ) {
      continue;
    }
    matched.push({ ...site, displayRank });
  }

  // A column sorted on its own value: a site with no value stays last in both directions.
  const own: Partial<
    Record<
      SeoCompetitorSort,
      (site: FilteredSeoCompetitorSite) => number | null
    >
  > = {
    backlinks: (site) => site.lead.backlinks,
    ...(filters.sortReversed
      ? {
          rank: (site) => site.displayRank,
          pages: (site) => site.pages.length,
          domains: (site) => site.lead.referringDomains,
        }
      : {}),
  };
  const value = own[filters.sortBy];
  const ascending =
    SEO_COMPETITOR_SORT_ASCENDING[filters.sortBy] !==
    Boolean(filters.sortReversed);

  return matched.toSorted((left, right) => {
    if (filters.sortBy === "site") {
      return ascending
        ? left.host.localeCompare(right.host)
        : right.host.localeCompare(left.host);
    }
    if (value) {
      const a = value(left);
      const b = value(right);
      return (
        Number(a === null) - Number(b === null) ||
        (ascending ? (a ?? 0) - (b ?? 0) : (b ?? 0) - (a ?? 0)) ||
        (left.displayRank ?? UNRANKED) - (right.displayRank ?? UNRANKED) ||
        left.host.localeCompare(right.host)
      );
    }
    if (filters.sortBy === "pages") {
      return (
        right.pages.length - left.pages.length ||
        (left.displayRank ?? UNRANKED) - (right.displayRank ?? UNRANKED) ||
        left.host.localeCompare(right.host)
      );
    }
    if (filters.sortBy === "domains") {
      return (
        (right.lead.referringDomains ?? -1) -
          (left.lead.referringDomains ?? -1) ||
        (left.displayRank ?? UNRANKED) - (right.displayRank ?? UNRANKED) ||
        left.host.localeCompare(right.host)
      );
    }
    // When filtered to one keyword, rank strictly by that keyword's position first.
    if (keywordKey !== null) {
      return (
        (left.displayRank ?? UNRANKED) - (right.displayRank ?? UNRANKED) ||
        Number(chosen(right.lead)) - Number(chosen(left.lead)) ||
        right.pages.length - left.pages.length ||
        left.host.localeCompare(right.host)
      );
    }
    return (
      Number(chosen(right.lead)) - Number(chosen(left.lead)) ||
      (left.displayRank ?? UNRANKED) - (right.displayRank ?? UNRANKED) ||
      right.pages.length - left.pages.length ||
      (right.lead.referringDomains ?? -1) - (left.lead.referringDomains ?? -1)
    );
  });
}
