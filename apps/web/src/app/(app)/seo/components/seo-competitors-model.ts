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

export type SeoCompetitorSite = {
  host: string;
  /** The page the row shows: a page the reader chose, else the best placed one. */
  lead: Competitor;
  /** Every page of the site, the lead first. */
  pages: Competitor[];
  /** The best place a page of the site holds; null where no page has one. */
  best: number | null;
};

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
      return {
        host,
        lead: pages[0],
        pages,
        best: ranks.length ? Math.min(...ranks) : null,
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
