import { seoKeywordGuidance } from "@sokosumi/utils";
import type { SeoKeywordGroup } from "./seo-keyword-rows-model";
import { normalizeQuery } from "./seo-search-model";

type Keyword = SeoKeywordGroup["rows"][number];
const MAX_SUPPORTING_QUERIES = 2;
/** `related` is the SEO bot's list for a judged check; null for a check from before it. */
type Candidate = { idea: Keyword; gap: boolean; related: string[] | null };

/**
 * Keep the offer, market and competitor evidence together in a single audit. Input is in editorial priority order.
 * A check the SEO bot judged (an opportunity row with `recommendation`) leads each side with the idea it marks with
 * `contentPlan`, and no idea when it marks none. `all` is the list before broad cross-page dedupe, so a marked idea
 * whose keyword another page also lists keeps its plan; legacy candidates come from `groups` only.
 */
export function contentPlanningIdeas(
  groups: SeoKeywordGroup[],
  all: SeoKeywordGroup[] = groups,
) {
  const judged = new Set(
    all.flatMap((group) =>
      group.rows.flatMap((row) =>
        row.source === "opportunity" && row.recommendation && row.observationId
          ? [row.observationId]
          : [],
      ),
    ),
  );
  const newest = (group: SeoKeywordGroup) => {
    const latest = group.rows.find((row) => row.observationId);
    return latest
      ? {
          judged: Boolean(
            latest.observationId && judged.has(latest.observationId),
          ),
          rows: group.rows.filter(
            (row) => row.observationId === latest.observationId,
          ),
        }
      : null;
  };
  const marked = all.flatMap((group): Candidate[] => {
    if (group.guidance) return [];
    const latest = newest(group);
    if (!latest?.judged) return [];
    const idea = latest.rows.find(
      (row) => row.source === "opportunity" && row.contentPlan,
    );
    return idea?.contentPlan
      ? [{ idea, gap: idea.contentPlan.gap, related: idea.contentPlan.related }]
      : [];
  });
  const inferred = groups.flatMap((group): Candidate[] => {
    if (group.guidance) return [];
    const latest = newest(group);
    if (!latest || latest.judged) return [];
    const { rows } = latest;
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
  // The SEO bot's lead wins its side over one inferred from an older check.
  const candidates = [...marked, ...inferred];
  const plans: { idea: Keyword; gap: boolean; related: string[] }[] = [];
  for (const gap of [true, false]) {
    const lead = candidates.find((c) => c.gap === gap);
    if (!lead) continue;
    const row = lead.idea;
    const related =
      lead.related?.filter(
        (keyword) =>
          !seoKeywordGuidance({ keyword }) &&
          !all.some(
            (group) =>
              group.guidance &&
              group.lead.languageCode === row.languageCode &&
              group.lead.countryCode === row.countryCode &&
              (group.guidance === "observe" ||
                group.lead.pageUrl === row.pageUrl) &&
              normalizeQuery(group.lead.keyword) === normalizeQuery(keyword),
          ),
      ) ??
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
