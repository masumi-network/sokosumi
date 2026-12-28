import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { seoAuditName } from "./seo-audit-name";
import {
  SEO_DIFFICULTY_HARD_FROM,
  SEO_DIFFICULTY_MEDIUM_FROM,
  type SeoKeywordGroup,
  seoDifficultyBand,
} from "./seo-keyword-rows-model";
import {
  activeSeasonalStatusByKeyword,
  assessKeywordIdeas,
  type IdeaAssessment,
  priorityFirst,
  seoContentMoveLeadIds,
} from "./seo-keyword-shortlist";
import { normalizeQuery } from "./seo-search-model";

/** Below this many keywords with both numbers, a map shows no pattern: the list says it all. */
const MIN_POINTS = 2;
/** The lines between two decades of searches on a zoomed map. */
const SEO_MAP_MINOR_STEPS = [2, 5];
/** Dot radius in px: one size for every keyword. The map asks one question, searches against difficulty. */
export const SEO_MAP_RADIUS = 5;
/** Available map comparison modes when both recommended and non-recommended ideas exist. */
export const SEO_MAP_MODES = ["compare", "recommended", "all"] as const;
export type SeoMapMode = (typeof SEO_MAP_MODES)[number];
/** Default cap on non-recommended comparison dots so Medium and Hard bands stay readable without visual clutter. */
export const SEO_MAP_COMPARE_MAX_OTHER = 25;

export interface SeoKeywordPoint {
  group: SeoKeywordGroup;
  /** A keyword the check read or the reader tracks; false for an idea. */
  checked: boolean;
  volume: number;
  difficulty: number;
  /** Extra monthly clicks at place 10 and at place 3 over now; 0 where the keyword is there already. */
  gain: { top10: number; top3: number } | null;
  /** Left edge to right edge, 0 to 100: the difficulty. */
  x: number;
  /** Top to bottom, 0 to 100: more searches higher, on a log scale. */
  y: number;
}

export function seoClickGain(clicks: SeoKeywordGroup["clicks"]) {
  return (
    clicks && {
      top10: Math.max(clicks.top10 - clicks.now, 0),
      top3: Math.max(clicks.top3 - clicks.now, 0),
    }
  );
}

/**
 * Searches a month against keyword difficulty, one dot per keyword with both numbers. Searches use a log
 * scale: 50 and 50,000 searches both stay readable. The extra clicks a better place brings are in the card
 * and the table, not in the dot size: a third measure on the dots made the map hard to read.
 */
export function seoKeywordMap(
  groups: {
    checked: SeoKeywordGroup[];
    ideas: SeoKeywordGroup[];
  },
  options?: { minPoints?: number },
) {
  const checkedIds = new Set(groups.checked.map((group) => group.lead.id));
  const rows = [
    ...groups.checked.map((group) => ({ group, checked: true })),
    ...groups.ideas
      .filter((group) => !checkedIds.has(group.lead.id))
      .map((group) => ({ group, checked: false })),
  ].flatMap(({ group, checked }) =>
    group.volume !== null && group.volume > 0 && group.difficulty !== null
      ? [{ group, checked, volume: group.volume, difficulty: group.difficulty }]
      : [],
  );
  if (rows.length < (options?.minPoints ?? MIN_POINTS)) return null;
  const decades = rows.map((row) => Math.log10(row.volume));
  const low = Math.floor(Math.min(...decades));
  // One decade at least: equal volumes still get an axis.
  const high = Math.max(Math.ceil(Math.max(...decades)), low + 1);
  const points: SeoKeywordPoint[] = rows.map((row) => ({
    ...row,
    gain: seoClickGain(row.group.clicks),
    x: row.difficulty,
    y: 100 - ((Math.log10(row.volume) - low) / (high - low)) * 100,
  }));
  return {
    // Left to right, so the arrow keys walk the map as the eye reads it.
    points: points.toSorted(
      (left, right) => left.x - right.x || left.y - right.y,
    ),
    ticks: Array.from({ length: high - low + 1 }, (_, index) => ({
      value: 10 ** (low + index),
      y: 100 - (index / (high - low)) * 100,
    })),
    // 2 and 5 times each decade: lines for a zoomed map, where a decade fills more than the frame.
    minorTicks: Array.from({ length: high - low }, (_, index) =>
      SEO_MAP_MINOR_STEPS.map((step) => {
        const value = step * 10 ** (low + index);
        return {
          value,
          y: 100 - ((Math.log10(value) - low) / (high - low)) * 100,
        };
      }),
    ).flat(),
  };
}

/** The point nearest to a spot on the map, in px, when it is within reach of the pointer. */
export function seoNearestPoint(
  points: SeoKeywordPoint[],
  at: { x: number; y: number },
  size: { width: number; height: number },
  reach: number,
) {
  let nearest: { index: number; distance: number } | null = null;
  points.forEach((point, index) => {
    const distance = Math.hypot(
      ((point.x - at.x) / 100) * size.width,
      ((point.y - at.y) / 100) * size.height,
    );
    if (
      distance <= Math.max(reach, SEO_MAP_RADIUS) &&
      // A tie picks the later dot, the one drawn on top.
      (!nearest || distance <= nearest.distance)
    )
      nearest = { index, distance };
  });
  return (nearest as { index: number } | null)?.index ?? null;
}

/**
 * The site a content brief names: the keyword's own page, else the first page in view. "none" where the
 * workspace has no page, so the brief leaves the site out.
 */
export function seoKeywordBriefSite(
  pageUrl: string | null,
  workspace: Pick<ProjectSeoWorkspace, "pages" | "scope">,
): string {
  const own = pageUrl ? seoAuditName("", pageUrl) : "";
  const inView = workspace.pages.find((page) =>
    workspace.scope.pageIds.includes(page.id),
  )?.url;
  return own || (inView && seoAuditName("", inView)) || "none";
}

function isPlottableIdea(group: SeoKeywordGroup) {
  return group.volume !== null && group.volume > 0 && group.difficulty !== null;
}

function isFeaturedIdea(
  group: SeoKeywordGroup,
  assessments: ReadonlyMap<string, IdeaAssessment>,
  seasonalKeywords: ReadonlySet<string>,
  contentMoves?: ReadonlySet<string>,
) {
  if (group.guidance) return false;
  return (
    seasonalKeywords.has(normalizeQuery(group.lead.keyword)) ||
    Boolean(contentMoves?.has(group.lead.id)) ||
    assessments.get(group.lead.id)?.reason === "priority"
  );
}

/**
 * Selects which ideas to plot for the chosen map comparison mode.
 * In "compare" mode, keeps all recommended + active seasonal ideas and adds up to `maxOther` non-recommended
 * ideas evenly round-robin sampled across Easy, Medium, and Hard difficulty bands (highest volume first).
 */
export function selectMapComparisonIdeas(
  ideas: SeoKeywordGroup[],
  assessments: ReadonlyMap<string, IdeaAssessment>,
  seasonalKeywords: ReadonlySet<string>,
  mode: SeoMapMode,
  maxOther = SEO_MAP_COMPARE_MAX_OTHER,
  contentMoves?: ReadonlySet<string>,
): SeoKeywordGroup[] {
  if (mode === "all") return ideas;
  const featured: SeoKeywordGroup[] = [];
  const others: SeoKeywordGroup[] = [];
  for (const idea of ideas) {
    if (isFeaturedIdea(idea, assessments, seasonalKeywords, contentMoves)) {
      featured.push(idea);
    } else if (isPlottableIdea(idea)) {
      others.push(idea);
    }
  }
  if (mode === "recommended" || maxOther <= 0 || !others.length) {
    return featured;
  }
  const byVolumeDesc = (left: SeoKeywordGroup, right: SeoKeywordGroup) =>
    (right.volume ?? 0) - (left.volume ?? 0) ||
    (left.difficulty ?? 0) - (right.difficulty ?? 0);
  const easy: SeoKeywordGroup[] = [];
  const medium: SeoKeywordGroup[] = [];
  const hard: SeoKeywordGroup[] = [];
  for (const idea of others) {
    const band = seoDifficultyBand(idea.difficulty);
    if (band === "easy") easy.push(idea);
    else if (band === "medium") medium.push(idea);
    else hard.push(idea);
  }
  easy.sort(byVolumeDesc);
  medium.sort(byVolumeDesc);
  hard.sort(byVolumeDesc);
  // Round-robin Medium and Hard first so the upper difficulty bands always receive meaningful comparison dots.
  const buckets = [medium, hard, easy];
  const sampled: SeoKeywordGroup[] = [];
  let cursor = 0;
  while (sampled.length < maxOther) {
    let pickedInRound = false;
    for (const bucket of buckets) {
      if (sampled.length >= maxOther) break;
      const item = bucket[cursor];
      if (item) {
        sampled.push(item);
        pickedInRound = true;
      }
    }
    if (!pickedInRound) break;
    cursor += 1;
  }
  return [...featured, ...sampled];
}

/** Reports whether the map has both recommended/seasonal and non-recommended plottable ideas to compare. */
export function seoMapComparisonMeta(
  ideas: SeoKeywordGroup[],
  assessments: ReadonlyMap<string, IdeaAssessment>,
  seasonalKeywords: ReadonlySet<string>,
  contentMoves?: ReadonlySet<string>,
) {
  let featuredCount = 0;
  let otherCount = 0;
  for (const idea of ideas) {
    if (!isPlottableIdea(idea)) continue;
    if (isFeaturedIdea(idea, assessments, seasonalKeywords, contentMoves)) {
      featuredCount += 1;
    } else {
      otherCount += 1;
    }
  }
  return {
    canCompare: featuredCount > 0 && otherCount > 0,
    totalPlottableIdeas: featuredCount + otherCount,
  };
}

/** Counts distinct idea categories currently plotted on the map for the 1-line axis legend. */
export function seoMapLegendCounts(
  points: SeoKeywordPoint[],
  assessments: ReadonlyMap<string, IdeaAssessment>,
  seasonalKeywords: ReadonlySet<string>,
  contentMoves?: ReadonlySet<string>,
) {
  let recommended = 0;
  let seasonal = 0;
  let contentMove = 0;
  let otherShown = 0;
  for (const point of points) {
    if (point.checked) continue;
    if (point.group.guidance) {
      otherShown += 1;
    } else if (seasonalKeywords.has(normalizeQuery(point.group.lead.keyword))) {
      seasonal += 1;
    } else if (contentMoves?.has(point.group.lead.id)) {
      contentMove += 1;
    } else if (assessments.get(point.group.lead.id)?.reason === "priority") {
      recommended += 1;
    } else {
      otherShown += 1;
    }
  }
  return { recommended, seasonal, contentMove, otherShown };
}

/** Builds the active map view (filtered dots, legend counts, comparison toggle metadata, and lead idea). */
export function seoMapViewModel(
  groups: { checked: SeoKeywordGroup[]; ideas: SeoKeywordGroup[] },
  seasonalIdeas: ProjectSeoWorkspace["seasonalIdeas"] | undefined,
  now: Date,
  mode: SeoMapMode,
) {
  const seasonalKeywords = new Set(
    activeSeasonalStatusByKeyword(seasonalIdeas, now).keys(),
  );
  const assessments = assessKeywordIdeas(groups.ideas, seasonalKeywords);
  // The ideas with a content move in Actions: marked on the map as in the table.
  const contentMoves = seoContentMoveLeadIds(groups.ideas);
  const { canCompare, totalPlottableIdeas } = seoMapComparisonMeta(
    groups.ideas,
    assessments,
    seasonalKeywords,
    contentMoves,
  );
  const effectiveMode: SeoMapMode = canCompare ? mode : "all";
  const displayedGroups = {
    checked: groups.checked,
    ideas: selectMapComparisonIdeas(
      groups.ideas,
      assessments,
      seasonalKeywords,
      effectiveMode,
      undefined,
      contentMoves,
    ),
  };
  const map = seoKeywordMap(displayedGroups, {
    minPoints: canCompare && effectiveMode === "recommended" ? 1 : undefined,
  });
  if (!map) return null;
  const legend = seoMapLegendCounts(
    map.points,
    assessments,
    seasonalKeywords,
    contentMoves,
  );
  const hasChecked = map.points.some((point) => point.checked);
  const leadIdea = map.points
    .filter(
      (point) =>
        !point.checked &&
        assessments.get(point.group.lead.id)?.reason === "priority",
    )
    .toSorted((a, b) =>
      priorityFirst(
        assessments.get(a.group.lead.id),
        assessments.get(b.group.lead.id),
      ),
    )[0];
  return {
    map,
    assessments,
    seasonalKeywords,
    contentMoves,
    canCompare,
    totalPlottableIdeas,
    effectiveMode,
    legend,
    hasChecked,
    leadIdea,
  };
}

/** Midpoint of the plotted dots in px, clamped inside the frame so zoom buttons keep dots in view. */
export function seoMapZoomCenter(
  points: SeoKeywordPoint[],
  toX: (value: number) => number,
  toY: (value: number) => number,
  size: { width: number; height: number },
): [number, number] {
  const middleOf = (
    values: number[],
    to: (value: number) => number,
    max: number,
  ) =>
    Math.min(
      Math.max(to((Math.min(...values) + Math.max(...values)) / 2), 0),
      max,
    );
  return [
    middleOf(
      points.map((point) => point.x),
      toX,
      size.width,
    ),
    middleOf(
      points.map((point) => point.y),
      toY,
      size.height,
    ),
  ];
}

/** Non-empty legend entries under the difficulty axis, with their dot marker class and i18n key. */
export function seoMapLegendItems(legend: {
  recommended: number;
  seasonal: number;
  contentMove: number;
  otherShown: number;
}) {
  return (
    [
      {
        key: "recommended" as const,
        count: legend.recommended,
        markerClass: "bg-foreground size-2 rotate-45 rounded-xs",
      },
      {
        key: "seasonal" as const,
        count: legend.seasonal,
        markerClass: "bg-chart-2 size-2 rotate-45 rounded-xs",
      },
      {
        key: "contentMove" as const,
        count: legend.contentMove,
        markerClass: "bg-chart-3 size-2 rotate-45 rounded-xs",
      },
      {
        key: "otherShown" as const,
        count: legend.otherShown,
        markerClass: "bg-muted-foreground size-1.5 rounded-full",
      },
    ] as const
  ).filter((item) => item.count > 0);
}

/** The three bands of the Difficulty column, with the place of their word on the axis. */
export const SEO_MAP_BANDS = [
  { band: "easy", middle: SEO_DIFFICULTY_MEDIUM_FROM / 2 },
  {
    band: "medium",
    middle: (SEO_DIFFICULTY_MEDIUM_FROM + SEO_DIFFICULTY_HARD_FROM) / 2,
  },
  { band: "hard", middle: (SEO_DIFFICULTY_HARD_FROM + 100) / 2 },
] as const;

/** Color fill token for one plotted dot, separating seasonal, recommended, tracked, and comparison dots. */
export function seoMapDotFillClass(options: {
  seasonal: boolean;
  contentMove?: boolean;
  recommended: boolean;
  checked: boolean;
  highlighted: boolean;
}) {
  if (options.seasonal) return "bg-chart-2";
  if (options.contentMove) return "bg-chart-3";
  if (options.recommended) return "bg-foreground";
  if (options.checked) {
    return options.highlighted ? "bg-foreground" : "bg-chart-5";
  }
  return options.highlighted ? "bg-foreground" : "bg-muted-foreground";
}

/** Maps a keyboard event on the map group to its navigation or zoom command. */
export function seoMapKeyAction(
  event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
  active: number | null,
  pointCount: number,
):
  | { kind: "clear" }
  | { kind: "open" }
  | { kind: "zoom"; factor: number | null }
  | { kind: "step"; next: number }
  | null {
  if (event.key === "Escape") return { kind: "clear" };
  if ((event.key === "Enter" || event.key === " ") && active !== null) {
    return { kind: "open" };
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const factor = { "+": 2, "=": 2, "-": 0.5, "0": null }[event.key];
  if (factor !== undefined) return { kind: "zoom", factor };
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (step === undefined) return null;
  return {
    kind: "step",
    next: Math.min(
      Math.max((active ?? (step > 0 ? -1 : pointCount)) + step, 0),
      pointCount - 1,
    ),
  };
}

/** Horizontal grid lines currently in frame, adding 2x/5x minor lines once zoomed past `minorFrom`. */
export function seoMapVisibleLines(
  ticks: readonly { value: number; y: number }[],
  minorTicks: readonly { value: number; y: number }[],
  k: number,
  minorFrom: number,
  measured: boolean,
  toY: (value: number) => number,
  height: number,
) {
  return [
    ...ticks.map((tick) => ({ ...tick, minor: false })),
    ...(k >= minorFrom
      ? minorTicks.map((tick) => ({ ...tick, minor: true }))
      : []),
  ].filter((tick) => {
    if (!measured) return true;
    const py = toY(tick.y);
    return py >= 0 && py <= height;
  });
}

/** Places the hover card in the opposite quadrant from the focused dot so it never covers the dot. */
export function seoMapCardPosition(
  focus: { x: number; y: number },
  measured: boolean,
  toX: (value: number) => number,
  toY: (value: number) => number,
  size: { width: number; height: number },
) {
  return {
    ...((measured ? toX(focus.x) / size.width : focus.x / 100) > 0.5
      ? { left: 8 }
      : { right: 8 }),
    ...((measured ? toY(focus.y) / size.height : focus.y / 100) < 0.5
      ? { bottom: 8 }
      : { top: 8 }),
  };
}
