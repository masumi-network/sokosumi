import { seoBareDomain } from "@/lib/seo/share-of-voice";
import type { ProjectSeoWorkspace } from "@/schemas/project-seo.schema";
import type { SeoStrategyPayload } from "@/schemas/project-seo-strategy.schema";

const MAX_COMPETITOR_KEYWORDS = 50;
const UNRANKED = Number.POSITIVE_INFINITY;

export interface CompetitorKeywordEntry {
  keyword: string;
  position: number | null;
}

export interface CompetitorSerpRead {
  keyword: string;
  suspect: boolean;
  top: Array<{ rank: number; domain: string | null }>;
}

function normalizedHost(url: string): string | null {
  try {
    return seoBareDomain(new URL(url).hostname);
  } catch {
    return null;
  }
}

/** Merges keyword/position pairs case-insensitively, keeping the best organic position per keyword. */
export function mergeCompetitorKeywords(
  existing: readonly CompetitorKeywordEntry[] | undefined,
  incoming: readonly CompetitorKeywordEntry[] | undefined,
): CompetitorKeywordEntry[] | undefined {
  if (!existing?.length && !incoming?.length) return undefined;
  const byKey = new Map<string, CompetitorKeywordEntry>();
  for (const list of [existing ?? [], incoming ?? []]) {
    for (const entry of list) {
      const label = entry.keyword.trim();
      if (!label) continue;
      const key = label.normalize("NFKC").toLowerCase();
      const current = byKey.get(key);
      if (
        !current ||
        (entry.position ?? UNRANKED) < (current.position ?? UNRANKED)
      ) {
        byKey.set(key, {
          keyword: current?.keyword ?? label,
          position: entry.position,
        });
      }
    }
  }
  if (!byKey.size) return undefined;
  return [...byKey.values()]
    .sort(
      (a, b) =>
        (a.position ?? UNRANKED) - (b.position ?? UNRANKED) ||
        a.keyword.localeCompare(b.keyword),
    )
    .slice(0, MAX_COMPETITOR_KEYWORDS);
}

/** Merges normalized audited page URLs without duplicates, capped to the workspace page limit. */
export function mergeCompetitorScopePages(
  existing: readonly string[] | undefined,
  incoming: readonly string[] | undefined,
  limit = 10,
): string[] | undefined {
  if (!existing?.length && !incoming?.length) return undefined;
  const merged = [...new Set([...(existing ?? []), ...(incoming ?? [])])].slice(
    0,
    limit,
  );
  return merged.length ? merged : undefined;
}

/** Merges repeated competitor observations by keeping the first row's core metrics while accumulating keywords and scope pages. */
export function mergeProjectedCompetitor(
  existing: ProjectSeoWorkspace["competitors"][number],
  incoming: {
    observationId: string;
    relevance?: ProjectSeoWorkspace["competitors"][number]["relevance"];
    keywords?: readonly CompetitorKeywordEntry[];
    scopePageUrls?: readonly string[];
  },
): void {
  // An older report can contribute keywords but cannot change the latest assessment.
  if (incoming.observationId === existing.observationId) {
    if (existing.source === "search" && incoming.relevance === "same_site")
      existing.relevance = "same_site";
    else if (
      existing.relevance === "weak_match" &&
      incoming.relevance !== "weak_match"
    )
      delete existing.relevance;
  }
  const keywords = mergeCompetitorKeywords(
    existing.keywords,
    incoming.keywords,
  );
  if (keywords) existing.keywords = keywords;
  const scopePageUrls = mergeCompetitorScopePages(
    existing.scopePageUrls,
    incoming.scopePageUrls,
  );
  if (scopePageUrls) existing.scopePageUrls = scopePageUrls;
}

/**
 * Enriches Search competitors with verified keyword rankings from paid SERP reads and
 * strategy rival keyword reads, preserving any exact per-URL keywords already emitted by seo-bot.
 */
export function enrichCompetitorKeywords(
  competitors: ProjectSeoWorkspace["competitors"],
  serps: readonly CompetitorSerpRead[],
  rivalKeywords: SeoStrategyPayload["rivalKeywords"] | undefined,
): ProjectSeoWorkspace["competitors"] {
  if (!serps.length && !rivalKeywords?.length) return competitors;

  const byHost = new Map<string, CompetitorKeywordEntry[]>();
  const addForHost = (host: string, entry: CompetitorKeywordEntry) => {
    const list = byHost.get(host) ?? [];
    list.push(entry);
    byHost.set(host, list);
  };

  for (const read of serps) {
    if (read.suspect) continue;
    for (const item of read.top) {
      if (!item.domain) continue;
      addForHost(seoBareDomain(item.domain), {
        keyword: read.keyword,
        position: item.rank,
      });
    }
  }

  for (const rival of rivalKeywords ?? []) {
    const host = seoBareDomain(rival.host);
    for (const row of rival.rows) {
      addForHost(host, {
        keyword: row.keyword,
        position: row.position,
      });
    }
  }

  if (!byHost.size) return competitors;

  return competitors.map((competitor) => {
    if (competitor.role !== "competitor") return competitor;
    const host = normalizedHost(competitor.url);
    const extra = host ? byHost.get(host) : undefined;
    if (!extra?.length) return competitor;
    const keywords = mergeCompetitorKeywords(competitor.keywords, extra);
    return keywords ? { ...competitor, keywords } : competitor;
  });
}
