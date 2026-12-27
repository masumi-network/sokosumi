import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { contentPlanningIdeas } from "./seo-content-planning-model";
import {
  orderKeywordIdeas,
  SEO_IDEA_SORT_OPTIONS,
  type SeoIdeaSort,
  type SeoIdeaSortKey,
} from "./seo-keyword-idea-sort";
import { seoClickGain } from "./seo-keyword-map-model";
import {
  MEDIUM_DIFFICULTY_FROM,
  seoIdeaRecommendation,
} from "./seo-keyword-recommendations";
import type { SeoKeywordGroup } from "./seo-keyword-rows-model";
import { SEO_LIST_PAGE_SIZE } from "./seo-list-model";
import { normalizeQuery } from "./seo-search-model";
import { seasonalIdeaTiming } from "./seo-seasonal-ideas-model";

/**
 * Extra clicks a month at position 3 an idea must bring to be recommended. An absolute floor, the same for
 * every audit: the market median it replaced was 0 on most audits (the AWR curve gives +0 at position 10
 * below about 62 searches), so it let every idea through.
 */
export const MIN_GAIN_AT_3 = 5;

type Reason =
  | "experiment"
  | "observe"
  | "priority"
  | "needsAssessment"
  | "medium"
  | "low"
  | "difficultyUnknown"
  | "competition"
  | "gainUnknown"
  | "rankUnknown"
  | "noGain"
  | "smallGain";
export type IdeaAssessment = {
  reason: Reason;
  /** Extra clicks a month at position 10, as the table shows them. */
  extra: number | null;
  /** Extra clicks a month at position 3: the rule's measure. */
  gain3: number | null;
  order: number;
};
/** Why no idea is recommended, from the most to the least telling cause. */
export type ShortlistCause =
  | "needsAssessment"
  | "fit"
  | "competition"
  | "demand";

export type ActiveSeasonalStatus = "now" | "upcoming";

/** Maps normalized active (non-passed) seasonal keywords to whether preparation starts now or is upcoming. */
export function activeSeasonalStatusByKeyword(
  seasonalIdeas: ProjectSeoWorkspace["seasonalIdeas"] | undefined,
  now: Date,
): ReadonlyMap<string, ActiveSeasonalStatus> {
  const byKeyword = new Map<string, ActiveSeasonalStatus>();
  if (!seasonalIdeas?.length) return byKeyword;
  for (const idea of seasonalIdeas) {
    const timing = seasonalIdeaTiming(idea, now);
    if (timing.passed) continue;
    const key = normalizeQuery(idea.keyword);
    const status: ActiveSeasonalStatus = timing.isNow ? "now" : "upcoming";
    if (byKeyword.get(key) !== "now") {
      byKeyword.set(key, status);
    }
  }
  return byKeyword;
}

/** The ideas (by lead id) with a content move in Actions. */
export function seoContentMoveLeadIds(
  ideas: SeoKeywordGroup[],
): ReadonlySet<string> {
  const rowIds = new Set(
    contentPlanningIdeas(ideas).map((plan) => plan.idea.id),
  );
  return new Set(
    ideas
      .filter((group) => group.rows.some((row) => rowIds.has(row.id)))
      .map((group) => group.lead.id),
  );
}

/** Computes content move and active seasonal matches for the Ideas table and its Actions handoff strip. */
export function seoIdeaMovesSummary(
  ideas: SeoKeywordGroup[],
  seasonalIdeas: ProjectSeoWorkspace["seasonalIdeas"] | undefined,
  now: Date,
) {
  const seasonalByKeyword = activeSeasonalStatusByKeyword(seasonalIdeas, now);
  const seasonalKeywords = new Set(seasonalByKeyword.keys());
  const contentPlans = contentPlanningIdeas(ideas);
  const contentMoveIds = new Set(contentPlans.map((plan) => plan.idea.id));
  const activeSeasonalCount = (seasonalIdeas ?? []).filter(
    (item) => !seasonalIdeaTiming(item, now).passed,
  ).length;
  const activeSeasonalIdeaCount = ideas.filter(
    (group) =>
      !group.guidance &&
      seasonalByKeyword.has(normalizeQuery(group.lead.keyword)),
  ).length;
  // The ideas Actions already holds as a move: a content move, or a keyword in season.
  const actionLeadIds = new Set(seoContentMoveLeadIds(ideas));
  for (const group of ideas) {
    if (
      !group.guidance &&
      seasonalByKeyword.has(normalizeQuery(group.lead.keyword))
    )
      actionLeadIds.add(group.lead.id);
  }
  // A seasonal move whose keyword is no idea has no row in the table: the strip names it.
  const ideaKeywords = new Set(
    ideas.map((group) => normalizeQuery(group.lead.keyword)),
  );
  const named = new Set<string>();
  const seasonalOnly: { keyword: string; status: ActiveSeasonalStatus }[] = [];
  for (const item of seasonalIdeas ?? []) {
    const key = normalizeQuery(item.keyword);
    const status = seasonalByKeyword.get(key);
    if (!status || ideaKeywords.has(key) || named.has(key)) continue;
    named.add(key);
    seasonalOnly.push({ keyword: item.keyword, status });
  }
  return {
    seasonalByKeyword,
    seasonalKeywords,
    seasonalOnly,
    actionLeadIds,
    contentMoveIds,
    row(group: SeoKeywordGroup) {
      return {
        hasContentMove: group.rows.some((row) => contentMoveIds.has(row.id)),
        seasonalStatus: group.guidance
          ? null
          : (seasonalByKeyword.get(normalizeQuery(group.lead.keyword)) ?? null),
      };
    },
    target(group: SeoKeywordGroup, kind: "seasonal" | "content") {
      if (kind === "seasonal")
        return { kind, keyword: normalizeQuery(group.lead.keyword) } as const;
      const idea = group.rows.find((row) => contentMoveIds.has(row.id));
      return idea ? ({ kind, id: idea.id } as const) : null;
    },
    contentMovesCount: contentPlans.length,
    activeSeasonalCount,
    activeSeasonalIdeaCount,
    totalMovesCount: contentPlans.length + activeSeasonalCount,
  };
}

/** Export filename prefix matching the active Ideas bucket filter. */
export function seoIdeaExportName(filter: SeoIdeaFilter) {
  if (filter === "all") return "keyword-ideas";
  if (filter === "recommended") return "keyword-ideas-recommended";
  if (filter === "needsAssessment") return "keyword-ideas-needs-assessment";
  if (filter === "inActions") return "keyword-ideas-in-actions";
  return "keyword-ideas-other";
}

/** Evaluates empty-shortlist cause, difficult-topic status, and missing click estimates for the Ideas header. */
export function seoIdeaShortlistState(
  assessments: ReadonlyMap<string, IdeaAssessment>,
  comparisonIdeas: SeoKeywordGroup[],
  seasonalKeywords: ReadonlySet<string>,
  priorityCount: number,
) {
  const cause = priorityCount ? null : shortlistCause(assessments);
  const audit = priorityCount
    ? null
    : shortlistCause(assessKeywordIdeas(comparisonIdeas, seasonalKeywords));
  const difficult = Boolean(
    cause &&
      cause !== "needsAssessment" &&
      audit &&
      audit !== "needsAssessment",
  );
  const unmeasured =
    cause === "demand" &&
    ![...assessments.values()].some(
      ({ reason }) => reason === "noGain" || reason === "smallGain",
    );
  return { cause, difficult, unmeasured };
}

/** Builds the clickable content/seasonal move pill descriptors for one Ideas table row. */
export function seoIdeaRowMovePills(
  hasContentMove: boolean,
  seasonalStatus: ActiveSeasonalStatus | null,
) {
  return [
    ...(hasContentMove
      ? [
          {
            key: "content" as const,
            tooltipKey: "actions.contentMovesDescription" as const,
            labelKey: "keywords.ideas.contentMoveTag" as const,
            className: "bg-secondary text-secondary-foreground",
            dot: false,
          },
        ]
      : []),
    ...(seasonalStatus
      ? [
          {
            key: "seasonal" as const,
            tooltipKey:
              seasonalStatus === "now"
                ? ("tooltips.seasonalPrepare" as const)
                : ("tooltips.seasonalUpcoming" as const),
            labelKey:
              seasonalStatus === "now"
                ? ("keywords.ideas.seasonalNowTag" as const)
                : ("keywords.ideas.seasonalUpcomingTag" as const),
            className:
              "border-chart-2 bg-card-background text-foreground border",
            dot: true,
          },
        ]
      : []),
  ];
}

/** Determines which metric columns appear in the Ideas table from the full comparison set and active sort. */
export function seoIdeaShownColumns(
  comparisonIdeas: SeoKeywordGroup[],
  sortKey: string | undefined,
) {
  return {
    volume:
      sortKey === "volume" ||
      comparisonIdeas.some((group) => group.volume !== null),
    difficulty:
      sortKey === "difficulty" ||
      comparisonIdeas.some((group) => group.difficulty !== null),
    gain:
      sortKey === "gain" ||
      comparisonIdeas.some((group) => group.clicks != null),
  };
}

/** Builds the mobile sort dropdown items from the currently shown Ideas columns. */
export function seoIdeaSortEntries(
  sortColumns: Record<SeoIdeaSortKey, string | null>,
) {
  return SEO_IDEA_SORT_OPTIONS.flatMap(({ value, sort: option, order }) => {
    const column = sortColumns[option.key];
    if (column === null) return [];
    const key =
      order === "highest"
        ? ("queries.sortHighest" as const)
        : order === "lowest"
          ? ("queries.sortLowest" as const)
          : (`keywords.sort.${order}` as const);
    return [{ value, key, column }];
  });
}

/** Computes the derived Ideas table state (ordered/filtered/folded rows, shortlist status, columns, and scales). */
export function seoIdeaTableView(options: {
  ideas: SeoKeywordGroup[];
  comparisonIdeas: SeoKeywordGroup[];
  seasonalKeywords: ReadonlySet<string>;
  /** The ideas (by lead id) Actions holds as a move: its own filter, across the other buckets. */
  actionLeadIds?: ReadonlySet<string>;
  sort: SeoIdeaSort | null;
  requestedFilter: SeoIdeaFilter;
  expanded: boolean;
  keywordSearch: string;
}) {
  const {
    ideas,
    comparisonIdeas,
    seasonalKeywords,
    actionLeadIds,
    sort,
    requestedFilter,
    expanded,
    keywordSearch,
  } = options;
  const assessments = assessKeywordIdeas(ideas, seasonalKeywords);
  const ordered = orderKeywordIdeas(ideas, assessments, sort);
  const counts = ideaFilterCounts(ordered, assessments, actionLeadIds);
  const priorityCount = counts.recommended;
  const offered = offeredIdeaFilters(counts);
  const filter: SeoIdeaFilter = offered.includes(requestedFilter)
    ? requestedFilter
    : "all";
  const listed = filterIdeasByBucket(
    ordered,
    assessments,
    filter,
    actionLeadIds,
  );
  const visible =
    filter === "all" && priorityCount > 0
      ? Math.min(priorityCount, SEO_LIST_PAGE_SIZE)
      : SEO_LIST_PAGE_SIZE;
  const rows = expanded || keywordSearch ? listed : listed.slice(0, visible);
  const shortlist = seoIdeaShortlistState(
    assessments,
    comparisonIdeas,
    seasonalKeywords,
    priorityCount,
  );
  const shown = seoIdeaShownColumns(comparisonIdeas, sort?.key);
  const mostSearched = Math.max(0, ...rows.map((group) => group.volume ?? 0));
  const manyMarkets =
    new Set(ideas.map(({ lead }) => `${lead.countryCode}:${lead.languageCode}`))
      .size > 1;
  return {
    assessments,
    ordered,
    counts,
    priorityCount,
    offered,
    filterable: offered.length > 1,
    filter,
    listed,
    visible,
    rows,
    ...shortlist,
    shown,
    mostSearched,
    manyMarkets,
  };
}

// Legacy: reports from before seo-bot recommendation (masumi-network/seo-bot#677). Remove when no shown report predates it.
function legacyIdeaReason(idea: SeoKeywordGroup, gain3: number | null): Reason {
  if (!idea.conversion) return "needsAssessment";
  if (idea.conversion !== "high") return idea.conversion;
  if (idea.difficulty === null) return "difficultyUnknown";
  if (idea.difficulty >= MEDIUM_DIFFICULTY_FROM) return "competition";
  if (gain3 === null) return "gainUnknown";
  if (gain3 === 0) return "noGain";
  if (gain3 < MIN_GAIN_AT_3) return "smallGain";
  return "priority";
}

/**
 * The SEO bot's decision on each idea ("recommended" shows as "priority"), or active seasonal. Recommended: a high
 * chance to convert, low competition, and at least MIN_GAIN_AT_3 more clicks at #3.
 */
export function assessKeywordIdeas(
  ideas: SeoKeywordGroup[],
  seasonalKeywords?: ReadonlySet<string>,
) {
  const assessments = new Map<string, IdeaAssessment>();
  for (const [order, idea] of ideas.entries()) {
    const gain = seoClickGain(idea.clicks);
    const extra = gain?.top10 ?? null;
    const gain3 = gain?.top3 ?? null;
    const isSeasonal = Boolean(
      seasonalKeywords?.has(normalizeQuery(idea.lead.keyword)),
    );
    const decided = seoIdeaRecommendation(idea);
    // Active seasonal stays "priority" until the SEO bot sends the seasonal decision.
    const reason: Reason =
      idea.guidance ??
      (isSeasonal
        ? "priority"
        : decided
          ? decided.reason === "recommended"
            ? "priority"
            : decided.reason
          : legacyIdeaReason(idea, gain3));
    assessments.set(idea.lead.id, { reason, extra, gain3, order });
  }
  return assessments;
}

/**
 * The cause when no idea is recommended; null when one is, or with no ideas. Most ideas unassessed comes
 * first: the other causes would rest on a few labels. Then no high chance to convert, then competition on
 * every high one, else too few clicks.
 */
export function shortlistCause(
  assessments: ReadonlyMap<string, IdeaAssessment>,
): ShortlistCause | null {
  const reasons = [...assessments.values()].map(({ reason }) => reason);
  if (!reasons.length || reasons.includes("priority")) return null;
  const unassessed = reasons.filter((r) => r === "needsAssessment").length;
  if (unassessed * 2 > reasons.length) return "needsAssessment";
  const high = reasons.filter(
    (r) =>
      !["experiment", "observe", "needsAssessment", "medium", "low"].includes(
        r,
      ),
  );
  if (!high.length) return "fit";
  if (high.every((r) => r === "competition" || r === "difficultyUnknown"))
    return "competition";
  return "demand";
}

export const SEO_IDEA_FILTERS = [
  "recommended",
  "needsAssessment",
  "other",
  "inActions",
  "all",
] as const;
export type SeoIdeaFilter = (typeof SEO_IDEA_FILTERS)[number];

export function ideaFilterCounts(
  ideas: SeoKeywordGroup[],
  assessments: ReadonlyMap<string, IdeaAssessment>,
  actionLeadIds?: ReadonlySet<string>,
): Record<SeoIdeaFilter, number> {
  let recommended = 0;
  let needsAssessment = 0;
  let other = 0;
  let inActions = 0;
  for (const group of ideas) {
    if (actionLeadIds?.has(group.lead.id)) inActions += 1;
    const reason = assessments.get(group.lead.id)?.reason;
    if (reason === "priority") recommended += 1;
    else if (reason === "needsAssessment") needsAssessment += 1;
    else other += 1;
  }
  return {
    recommended,
    needsAssessment,
    other,
    inActions,
    all: ideas.length,
  };
}

export function offeredIdeaFilters(
  counts: Record<SeoIdeaFilter, number>,
): SeoIdeaFilter[] {
  return SEO_IDEA_FILTERS.filter(
    (key) => key === "all" || (counts[key] > 0 && counts[key] < counts.all),
  );
}

export function defaultIdeaFilter(
  counts: Record<SeoIdeaFilter, number>,
): SeoIdeaFilter {
  return counts.recommended > 0 && counts.recommended < counts.all
    ? "recommended"
    : "all";
}

export function filterIdeasByBucket(
  ideas: SeoKeywordGroup[],
  assessments: ReadonlyMap<string, IdeaAssessment>,
  filter: SeoIdeaFilter,
  actionLeadIds?: ReadonlySet<string>,
) {
  if (filter === "all") return ideas;
  if (filter === "inActions") {
    return ideas.filter((group) => actionLeadIds?.has(group.lead.id));
  }
  if (filter === "recommended") {
    return ideas.filter(
      (group) => assessments.get(group.lead.id)?.reason === "priority",
    );
  }
  if (filter === "needsAssessment") {
    return ideas.filter(
      (group) => assessments.get(group.lead.id)?.reason === "needsAssessment",
    );
  }
  return ideas.filter((group) => {
    const reason = assessments.get(group.lead.id)?.reason;
    return reason !== "priority" && reason !== "needsAssessment";
  });
}

export function priorityFirst(a?: IdeaAssessment, b?: IdeaAssessment) {
  const priority =
    Number(b?.reason === "priority") - Number(a?.reason === "priority");
  if (priority || !a || !b) return priority;
  return (
    (b.gain3 ?? -1) - (a.gain3 ?? -1) ||
    (b.extra ?? -1) - (a.extra ?? -1) ||
    a.order - b.order
  );
}
