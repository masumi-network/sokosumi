import { SEO_RESULT_LOCALE } from "@/i18n/seo-result-messages";
import type { SeoKeywordGroup } from "./seo-keyword-rows-model";
import { type IdeaAssessment, priorityFirst } from "./seo-keyword-shortlist";

export type SeoIdeaSortKey = "keyword" | "volume" | "difficulty" | "gain";
export type SeoIdeaSort = { key: SeoIdeaSortKey; ascending: boolean };

/** A first click shows the best rows first: A to Z, most searched, easiest, most extra clicks. */
const FIRST_CLICK_ASCENDING: Record<SeoIdeaSortKey, boolean> = {
  keyword: true,
  volume: false,
  difficulty: true,
  gain: false,
};

/** One click orders by the column; a second click on the same column reverses it. */
export function nextIdeaSort(
  current: SeoIdeaSort | null,
  key: SeoIdeaSortKey,
): SeoIdeaSort {
  if (current?.key === key) return { key, ascending: !current.ascending };
  return { key, ascending: FIRST_CLICK_ASCENDING[key] };
}

/**
 * Keywords sort by the rules of their language when every idea shares one ("ñ" follows "n" in Spanish); regions do
 * not split it ("es-ES" and "es-MX" sort as Spanish). Mixed languages, or a code the runtime does not know, sort by
 * one fixed language, so the order stays consistent.
 */
function keywordCollator(ideas: SeoKeywordGroup[]) {
  const languages = new Set(
    ideas.map(({ lead }) => baseLanguage(lead.languageCode)),
  );
  const [only] = languages;
  return new Intl.Collator(
    languages.size === 1 && only ? only : SEO_RESULT_LOCALE,
    { numeric: true, sensitivity: "base" },
  );
}

/** A malformed tag throws a RangeError; it, like a language the runtime cannot sort by, has no base language. */
function baseLanguage(code: string | null) {
  try {
    const { language } = new Intl.Locale(code ?? "");
    return Intl.Collator.supportedLocalesOf(language).length > 0
      ? language
      : null;
  } catch {
    return null;
  }
}

/** A missing value is `null`, never zero: a genuine 0 is a value and sorts as one. */
function sortValues(
  key: SeoIdeaSortKey,
  group: SeoKeywordGroup,
  assessment: IdeaAssessment | undefined,
): (string | number | null)[] {
  switch (key) {
    case "keyword":
      return [group.lead.keyword, group.lead.pageUrl ?? null];
    case "volume":
      return [group.volume];
    case "difficulty":
      return [group.difficulty];
    case "gain":
      return [assessment?.extra ?? null];
  }
}

/**
 * The recommended order, or the order of one column. Missing values come last in both directions, and equal rows
 * keep their recommended order (`toSorted` is stable).
 */
export function orderKeywordIdeas(
  ideas: SeoKeywordGroup[],
  assessments: ReadonlyMap<string, IdeaAssessment>,
  sort: SeoIdeaSort | null,
) {
  const assessmentOf = (group: SeoKeywordGroup) =>
    assessments.get(group.lead.id);
  const recommended = ideas.toSorted((a, b) =>
    priorityFirst(assessmentOf(a), assessmentOf(b)),
  );
  if (!sort) return recommended;
  const collator = keywordCollator(ideas);
  const direction = sort.ascending ? 1 : -1;
  return recommended.toSorted((a, b) => {
    const left = sortValues(sort.key, a, assessmentOf(a));
    const right = sortValues(sort.key, b, assessmentOf(b));
    for (const [index, x] of left.entries()) {
      const y = right[index];
      if (x === y) continue;
      if (x === null || y === null)
        return Number(x === null) - Number(y === null);
      const order =
        typeof x === "string" && typeof y === "string"
          ? collator.compare(x, y)
          : Number(x) - Number(y);
      if (order) return direction * order;
    }
    return 0;
  });
}

/** The phone's sort menu, where the table header is hidden. `order` picks the label's wording. */
export const SEO_IDEA_SORT_OPTIONS: {
  value: string;
  sort: SeoIdeaSort;
  order: "az" | "za" | "highest" | "lowest" | "easiest" | "hardest";
}[] = [
  {
    value: "keyword:asc",
    sort: { key: "keyword", ascending: true },
    order: "az",
  },
  {
    value: "keyword:desc",
    sort: { key: "keyword", ascending: false },
    order: "za",
  },
  {
    value: "volume:desc",
    sort: { key: "volume", ascending: false },
    order: "highest",
  },
  {
    value: "volume:asc",
    sort: { key: "volume", ascending: true },
    order: "lowest",
  },
  {
    value: "difficulty:asc",
    sort: { key: "difficulty", ascending: true },
    order: "easiest",
  },
  {
    value: "difficulty:desc",
    sort: { key: "difficulty", ascending: false },
    order: "hardest",
  },
  {
    value: "gain:desc",
    sort: { key: "gain", ascending: false },
    order: "highest",
  },
  {
    value: "gain:asc",
    sort: { key: "gain", ascending: true },
    order: "lowest",
  },
];

export const SEO_IDEA_RECOMMENDED_VALUE = "recommended";
