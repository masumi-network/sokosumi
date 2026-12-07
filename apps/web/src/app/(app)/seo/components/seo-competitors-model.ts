import type { ProjectSeoWorkspace } from "@sokosumi/core-client";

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
 * Matches a project's tracked Product Competitors against the SEO workspace's search competitors by host
 * so each product rival shows whether it is already tracked in SEO and its best observed search rank.
 */
export function matchProductCompetitors(
  productCompetitors: readonly SeoProductCompetitor[],
  seoCompetitors: readonly Competitor[],
): MatchedProductCompetitor[] {
  const byHost = Map.groupBy(
    seoCompetitors.filter((row) => row.role !== "page"),
    (row) => seoHost(row.url),
  );
  return productCompetitors.map((competitor) => {
    const host =
      competitor.host ??
      (competitor.websiteUrl ? seoHost(competitor.websiteUrl) : null);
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
    return {
      competitor,
      host,
      trackedInSeo,
      existingVersion: existingRow ? existingRow.version : null,
      bestRank: ranks.length ? Math.min(...ranks) : null,
    };
  });
}

const UNRANKED = Number.POSITIVE_INFINITY;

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

export const SEO_COMPETITOR_SORTS = ["rank", "pages", "domains"] as const;
export type SeoCompetitorSort = (typeof SEO_COMPETITOR_SORTS)[number];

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

  return matched.toSorted((left, right) => {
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
