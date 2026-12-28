import { searchQueryIntent } from "@sokosumi/utils";
import type { SeoKeywordGroup } from "./seo-keyword-rows-model";

export const MEDIUM_DIFFICULTY_FROM = 30;

/** Keep the same brief in the Ideas table, map and content actions. */
export function keywordPromptKeys(
  keyword: string,
  guidance?: SeoKeywordGroup["guidance"],
) {
  const intent = searchQueryIntent(keyword);
  if (guidance === "observe" || intent === "navigate")
    return {
      brief: null,
      question: "keywords.guidance.observeQuestion",
    } as const;
  if (guidance === "experiment")
    return {
      brief: "keywords.guidance.testBrief",
      question: "keywords.guidance.testQuestion",
    } as const;
  if (intent !== "general")
    return {
      brief: "keywords.guidance.comparisonBrief",
      question: "keywords.guidance.comparisonQuestion",
    } as const;
  return {
    brief: "keywords.map.brief",
    question: "keywords.map.question",
  } as const;
}

interface KeywordSignals {
  guidance?: SeoKeywordGroup["guidance"];
  conversion?: "high" | "medium" | "low" | null;
  difficulty: number | null;
  rows?: SeoKeywordGroup["rows"];
}

/**
 * The SEO bot's decision on an idea, from the idea's rows in its newest check: the opportunity row's, else the gap
 * row's (the SEO bot makes them agree). Null when that check is from before the SEO bot sent one.
 */
export function seoIdeaRecommendation(group: Pick<SeoKeywordGroup, "rows">) {
  const latest = group.rows.find((row) => row.observationId);
  if (!latest) return null;
  const rows = group.rows.filter(
    (row) => row.observationId === latest.observationId && row.recommendation,
  );
  return (
    (rows.find((row) => row.source === "opportunity") ?? rows[0])
      ?.recommendation ?? null
  );
}

export function recommendation(row: KeywordSignals) {
  if (row.guidance) return null;
  const decided = row.rows && seoIdeaRecommendation({ rows: row.rows });
  if (decided) return decided.recommended ? "both" : null;
  // Legacy: reports from before seo-bot recommendation (masumi-network/seo-bot#677). Remove when no shown report predates it.
  if (!row.conversion) return null;
  const easy =
    row.difficulty !== null && row.difficulty < MEDIUM_DIFFICULTY_FROM;
  if (row.conversion === "high") return easy ? "both" : "goal";
  return easy ? "competition" : null;
}

/** Input order breaks ties and orders the remaining ideas. Never infer difficulty from missing data. */
export function recommendedOrder<T extends KeywordSignals>(
  rows: readonly T[],
): T[] {
  const groups: Record<"both" | "competition" | "goal" | "other", T[]> = {
    both: [],
    competition: [],
    goal: [],
    other: [],
  };
  for (const row of rows) groups[recommendation(row) ?? "other"].push(row);
  // Among strong goal matches, prefer the lower known difficulty, then input order.
  const difficulty = (row: T) => row.difficulty ?? Number.POSITIVE_INFINITY;
  const easiest = (a: T, b: T) => difficulty(a) - difficulty(b);
  groups.both.sort(easiest);
  groups.goal.sort(easiest);
  const mixed = [...groups.both];
  for (
    let i = 0;
    i < Math.max(groups.competition.length, groups.goal.length);
    i++
  ) {
    const lowerCompetition = groups.competition[i];
    const goalMatch = groups.goal[i];
    if (lowerCompetition) mixed.push(lowerCompetition);
    if (goalMatch) mixed.push(goalMatch);
  }
  return mixed.concat(groups.other);
}
