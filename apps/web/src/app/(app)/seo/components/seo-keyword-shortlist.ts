import { seoClickGain } from "./seo-keyword-map-model";
import { MEDIUM_DIFFICULTY_FROM } from "./seo-keyword-recommendations";
import type { SeoKeywordGroup } from "./seo-keyword-rows-model";

/**
 * Extra clicks a month at position 3 an idea must bring to be recommended. An absolute floor, the same for
 * every audit: the market median it replaced was 0 on most audits (the AWR curve gives +0 at position 10
 * below about 62 searches), so it let every idea through.
 */
export const MIN_GAIN_AT_3 = 5;

type Reason =
  | "priority"
  | "needsAssessment"
  | "medium"
  | "low"
  | "difficultyUnknown"
  | "competition"
  | "gainUnknown"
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

/** Recommended: a high chance to convert, low competition, and at least MIN_GAIN_AT_3 more clicks at #3. */
export function assessKeywordIdeas(ideas: SeoKeywordGroup[]) {
  const assessments = new Map<string, IdeaAssessment>();
  for (const [order, idea] of ideas.entries()) {
    const gain = seoClickGain(idea.clicks);
    const extra = gain?.top10 ?? null;
    const gain3 = gain?.top3 ?? null;
    let reason: Reason = "priority";
    if (!idea.conversion) reason = "needsAssessment";
    else if (idea.conversion !== "high") reason = idea.conversion;
    else if (idea.difficulty === null) reason = "difficultyUnknown";
    else if (idea.difficulty >= MEDIUM_DIFFICULTY_FROM) reason = "competition";
    else if (gain3 === null) reason = "gainUnknown";
    else if (gain3 === 0) reason = "noGain";
    else if (gain3 < MIN_GAIN_AT_3) reason = "smallGain";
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
    (r) => !["needsAssessment", "medium", "low"].includes(r),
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
  "all",
] as const;
export type SeoIdeaFilter = (typeof SEO_IDEA_FILTERS)[number];

export function ideaFilterCounts(
  ideas: SeoKeywordGroup[],
  assessments: ReadonlyMap<string, IdeaAssessment>,
): Record<SeoIdeaFilter, number> {
  let recommended = 0;
  let needsAssessment = 0;
  let other = 0;
  for (const group of ideas) {
    const reason = assessments.get(group.lead.id)?.reason;
    if (reason === "priority") recommended += 1;
    else if (reason === "needsAssessment") needsAssessment += 1;
    else other += 1;
  }
  return {
    recommended,
    needsAssessment,
    other,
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
) {
  if (filter === "all") return ideas;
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
