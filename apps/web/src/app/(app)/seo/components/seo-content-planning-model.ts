import type { SeoKeywordGroup } from "./seo-keyword-rows-model";

type Keyword = SeoKeywordGroup["rows"][number];
const MAX_SUPPORTING_QUERIES = 2;
/** `related` is the SEO bot's list for a judged check; null for a check from before it. */
type Candidate = { idea: Keyword; gap: boolean; related: string[] | null };

/**
 * Keep the offer, market and competitor evidence together in a single audit. Input is in editorial priority order.
 * A check the SEO bot judged (an opportunity row with `recommendation`) leads each side with the idea it marks with
 * `contentPlan`, and no idea when it marks none.
 */
export function contentPlanningIdeas(groups: SeoKeywordGroup[]) {
  const judged = new Set(
    groups.flatMap((group) =>
      group.rows.flatMap((row) =>
        row.source === "opportunity" && row.recommendation && row.observationId
          ? [row.observationId]
          : [],
      ),
    ),
  );
  const candidates = groups.flatMap((group): Candidate[] => {
    const latest = group.rows.find((row) => row.observationId);
    if (!latest) return [];
    const rows = group.rows.filter(
      (row) => row.observationId === latest.observationId,
    );
    if (latest.observationId && judged.has(latest.observationId)) {
      const idea = rows.find(
        (row) => row.source === "opportunity" && row.contentPlan,
      );
      return idea?.contentPlan
        ? [
            {
              idea,
              gap: idea.contentPlan.gap,
              related: idea.contentPlan.related,
            },
          ]
        : [];
    }
    // Legacy: reports from before seo-bot contentPlan (masumi-network/seo-bot#677). Remove when no shown report predates it.
    const idea = rows.find(
      (row) =>
        row.source === "opportunity" &&
        row.pageUrl &&
        row.volume !== null &&
        row.volume > 0 &&
        (row.editorial?.angle ||
          (row.feature &&
            (row.conversion === "medium" || row.conversion === "high"))),
    );
    return idea
      ? [
          {
            idea,
            gap: rows.some((row) => row.source === "gap"),
            related: null,
          },
        ]
      : [];
  });
  const plans: { idea: Keyword; gap: boolean; related: string[] }[] = [];
  for (const gap of [true, false]) {
    const lead = candidates.find((c) => c.gap === gap);
    if (!lead) continue;
    const row = lead.idea;
    const related =
      lead.related ??
      candidates
        .filter(
          (c) =>
            c !== lead &&
            !c.related &&
            c.gap === gap &&
            row.feature &&
            row.intent &&
            c.idea.intent === row.intent &&
            c.idea.feature === row.feature &&
            c.idea.pageUrl === row.pageUrl &&
            c.idea.observationId === row.observationId &&
            c.idea.countryCode === row.countryCode &&
            c.idea.languageCode === row.languageCode,
        )
        .slice(0, MAX_SUPPORTING_QUERIES)
        .map((c) => c.idea.keyword);
    plans.push({ idea: row, gap: lead.gap, related });
  }
  return plans;
}
