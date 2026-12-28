import {
  SEO_FIRST_PAGE_RANK,
  type SeoKeywordGroup,
} from "./seo-keyword-rows-model";

export const SEO_KEYWORD_STATUS_FILTERS = [
  "ranked",
  "firstPage",
  "all",
  "notFound",
] as const;
export type SeoKeywordStatusFilter =
  (typeof SEO_KEYWORD_STATUS_FILTERS)[number];

/** Default to Ranked when a subset of tracked keywords rank in Google's top results. */
export function defaultKeywordStatusFilter(
  counts: Record<SeoKeywordStatusFilter, number>,
): SeoKeywordStatusFilter {
  return counts.ranked > 0 && counts.ranked < counts.all ? "ranked" : "all";
}

export type SeoKeywordSortKey =
  | "keyword"
  | "position"
  | "volume"
  | "difficulty"
  | "conversion";

export type SeoKeywordSort = {
  key: SeoKeywordSortKey;
  ascending: boolean;
};

export const SEO_KEYWORD_SORT_VALUES = [
  "keyword:asc",
  "keyword:desc",
  "position:asc",
  "position:desc",
  "volume:desc",
  "volume:asc",
  "difficulty:asc",
  "difficulty:desc",
  "conversion:asc",
  "conversion:desc",
] as const;
export type SeoKeywordSortValue = (typeof SEO_KEYWORD_SORT_VALUES)[number];

const CONVERSION_RANK: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
};

export function parseKeywordSort(
  value: SeoKeywordSortValue | null,
): SeoKeywordSort | null {
  if (!value) return null;
  const [key, dir] = value.split(":") as [SeoKeywordSortKey, "asc" | "desc"];
  return { key, ascending: dir === "asc" };
}

export function formatKeywordSort(
  sort: SeoKeywordSort | null,
): SeoKeywordSortValue | null {
  if (!sort) return null;
  return `${sort.key}:${sort.ascending ? "asc" : "desc"}` as SeoKeywordSortValue;
}

const DEFAULT_ASCENDING: Record<SeoKeywordSortKey, boolean> = {
  keyword: true,
  position: true,
  volume: false,
  difficulty: true,
  conversion: false,
};

export function nextKeywordSort(
  current: SeoKeywordSort | null,
  key: SeoKeywordSortKey,
): SeoKeywordSort | null {
  if (!current || current.key !== key) {
    return { key, ascending: DEFAULT_ASCENDING[key] };
  }
  if (current.ascending === DEFAULT_ASCENDING[key]) {
    return { key, ascending: !current.ascending };
  }
  return null;
}

export function keywordStatusCounts(groups: SeoKeywordGroup[]) {
  let ranked = 0;
  let firstPage = 0;
  let notFound = 0;
  for (const group of groups) {
    if (group.best !== null) {
      ranked += 1;
      if (group.best <= SEO_FIRST_PAGE_RANK) firstPage += 1;
    } else if (group.reads.length > 0) {
      notFound += 1;
    }
  }
  return {
    all: groups.length,
    ranked,
    firstPage,
    notFound,
  };
}

export function filterKeywordsByStatus(
  groups: SeoKeywordGroup[],
  status: SeoKeywordStatusFilter,
) {
  if (status === "all") return groups;
  if (status === "ranked") return groups.filter((group) => group.best !== null);
  if (status === "firstPage") {
    return groups.filter(
      (group) => group.best !== null && group.best <= SEO_FIRST_PAGE_RANK,
    );
  }
  return groups.filter(
    (group) => group.best === null && group.reads.length > 0,
  );
}

function compareNullableNumber(
  left: number | null,
  right: number | null,
  ascending: boolean,
) {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return ascending ? left - right : right - left;
}

export function orderKeywords(
  groups: SeoKeywordGroup[],
  sort: SeoKeywordSort | null,
) {
  if (!sort) return groups;
  return groups.toSorted((left, right) => {
    switch (sort.key) {
      case "keyword": {
        const cmp = left.lead.keyword.localeCompare(right.lead.keyword);
        return sort.ascending ? cmp : -cmp;
      }
      case "position":
        return (
          compareNullableNumber(left.best, right.best, sort.ascending) ||
          (right.volume ?? -1) - (left.volume ?? -1)
        );
      case "volume":
        return (
          compareNullableNumber(left.volume, right.volume, sort.ascending) ||
          compareNullableNumber(left.best, right.best, true)
        );
      case "difficulty":
        return (
          compareNullableNumber(
            left.difficulty,
            right.difficulty,
            sort.ascending,
          ) || (right.volume ?? -1) - (left.volume ?? -1)
        );
      case "conversion": {
        const leftRank =
          left.conversion !== null
            ? (CONVERSION_RANK[left.conversion] ?? 0)
            : null;
        const rightRank =
          right.conversion !== null
            ? (CONVERSION_RANK[right.conversion] ?? 0)
            : null;
        return (
          compareNullableNumber(leftRank, rightRank, sort.ascending) ||
          (right.volume ?? -1) - (left.volume ?? -1)
        );
      }
    }
  });
}
