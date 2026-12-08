"use client";

import {
  createParser,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs";
import { type SeoTab, seoTab } from "@/app/seo/seo-query";
import { SEO_KEYWORD_STATUS_FILTERS } from "./seo-keyword-sort";
import { SEO_PLAN_LEVERS } from "./seo-plan-message-model";
import {
  SEO_ACTION_SECTIONS,
  SEO_COMPETITOR_SECTIONS,
  SEO_KEYWORD_SECTIONS,
  SEO_RANKINGS_SECTIONS,
  type SeoActionSection,
} from "./seo-shared";
import { SEO_SEARCH_TYPES, SEO_TRAFFIC_CHANNELS } from "./seo-traffic-model";
import { seoFilterDayValid } from "./seo-workspace-selection";

// Old tab names in saved links open the tab that now holds their content.
const parseAsSeoTab = createParser<SeoTab>({
  parse: seoTab,
  serialize: (tab) => tab,
});

// Keep legacy `?actions=content` (pre-filtered Content queue) and `?actions=health` (top-level Site health tab) working.
const parseAsSeoActionSection = createParser<
  SeoActionSection | "content" | "health"
>({
  parse: (value) =>
    value === "content" || value === "health"
      ? value
      : (SEO_ACTION_SECTIONS as readonly string[]).includes(value)
        ? (value as SeoActionSection)
        : null,
  serialize: (section) => section,
});

/** Clears workspace filters back to the default Agent setup screen without adding a history trap. */
export const SEO_SETUP_RESET_FILTERS = {
  tab: "agent" as const,
  from: null,
  to: null,
  pageId: null,
  scopeId: null,
  channel: null,
};

/**
 * The filters of the SEO workspace, kept in the URL: the tab, the page selection, the dates and
 * the Traffic controls. `query` is the search string of the workspace read.
 */
export function useSeoFilters(onLeaveActions: () => void) {
  const [urlFilters, setUrlFilters] = useQueryStates(
    {
      tab: parseAsSeoTab.withDefault("agent"),
      pageId: parseAsString,
      scopeId: parseAsString,
      from: parseAsString,
      to: parseAsString,
      channel: parseAsStringLiteral(SEO_TRAFFIC_CHANNELS),
      searchType: parseAsStringLiteral(SEO_SEARCH_TYPES),
      focus: parseAsStringLiteral(SEO_PLAN_LEVERS),
      actions: parseAsSeoActionSection,
      rankings: parseAsStringLiteral(SEO_RANKINGS_SECTIONS),
      keywords: parseAsStringLiteral(SEO_KEYWORD_SECTIONS),
      competitors: parseAsStringLiteral(SEO_COMPETITOR_SECTIONS),
      keywordStatus: parseAsStringLiteral(SEO_KEYWORD_STATUS_FILTERS),
    },
    { history: "push" },
  );
  // Support legacy `?tab=rankings&rankings=competitors|serp|ideas|keywords` and `?tab=actions&actions=health` links seamlessly.
  const legacyHealthAction =
    urlFilters.tab === "actions" && urlFilters.actions === "health";
  const legacyCompetitorTab =
    urlFilters.tab === "keywords" &&
    (urlFilters.rankings === "competitors" || urlFilters.rankings === "serp");
  const resolvedTab: SeoTab = legacyHealthAction
    ? "health"
    : legacyCompetitorTab
      ? "competitors"
      : urlFilters.tab;
  const legacyContentActions = urlFilters.actions === "content";
  const resolvedActions: SeoActionSection | null =
    urlFilters.actions === "content"
      ? "fixes"
      : urlFilters.actions === "health"
        ? null
        : urlFilters.actions;
  const resolvedKeywords =
    urlFilters.keywords ??
    (urlFilters.rankings === "ideas"
      ? "ideas"
      : urlFilters.rankings === "keywords"
        ? "tracked"
        : null);
  const resolvedCompetitors =
    urlFilters.competitors ??
    (urlFilters.rankings === "serp"
      ? "serp"
      : urlFilters.rankings === "competitors"
        ? "product"
        : null);
  // Traffic controls live only on Traffic; focus lives only on Actions. Section params clear on tab leave below.
  const filters = {
    ...urlFilters,
    tab: resolvedTab,
    keywords: resolvedTab === "keywords" ? resolvedKeywords : null,
    competitors: resolvedTab === "competitors" ? resolvedCompetitors : null,
    searchType: resolvedTab === "traffic" ? urlFilters.searchType : null,
    channel: resolvedTab === "traffic" ? urlFilters.channel : null,
    focus: resolvedTab === "actions" ? urlFilters.focus : null,
    actions: resolvedTab === "actions" ? resolvedActions : null,
    actionsCategory:
      resolvedTab === "actions" && legacyContentActions
        ? ("content" as const)
        : null,
  };
  const setFilters: typeof setUrlFilters = (values, options) => {
    if (
      typeof values !== "function" &&
      values?.tab &&
      values.tab !== "actions"
    ) {
      onLeaveActions();
    }
    const nextValues =
      typeof values !== "function" && values?.tab
        ? {
            ...values,
            ...(values.tab !== "traffic"
              ? { searchType: null, channel: null }
              : {}),
            ...(values.tab !== "actions"
              ? { focus: null, actions: null }
              : values.actions === undefined && urlFilters.actions === "health"
                ? { actions: null }
                : {}),
            ...(values.tab !== "keywords"
              ? { keywords: null, keywordStatus: null }
              : {}),
            ...(values.tab !== "competitors" ? { competitors: null } : {}),
            ...(values.rankings === undefined ? { rankings: null } : {}),
          }
        : values;
    return setUrlFilters(nextValues, options);
  };
  const query = new URLSearchParams();
  for (const key of [
    "pageId",
    "scopeId",
    "from",
    "to",
    "channel",
    "searchType",
  ] as const) {
    if (filters[key]) query.set(key, filters[key]);
  }
  // A day in another form, or an end before the start: Core refuses both, so the page reads nothing and says why.
  const invalidDates =
    [filters.from, filters.to].some((day) => day && !seoFilterDayValid(day)) ||
    Boolean(filters.from && filters.to && filters.from > filters.to);
  return { filters, setFilters, query, invalidDates };
}
