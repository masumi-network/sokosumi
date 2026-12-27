"use client";

import {
  createParser,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs";
import { type SeoTab, seoTab } from "@/app/seo/seo-query";
import { SEO_UNIFIED_QUEUE_CATEGORIES } from "./seo-actions-queue-model";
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

export const SEO_FILTER_RESETS = {
  /** Clears workspace filters back to the default Agent setup screen without adding a history trap. */
  setup: {
    tab: "agent" as const,
    from: null,
    to: null,
    pageId: null,
    scopeId: null,
    channel: null,
  },
  /** Opens Actions on its whole queue: a deep link shows its row, so no focus, category or page may hide it. */
  actions: {
    tab: "actions" as const,
    focus: null,
    category: null,
    actionsPage: null,
  },
};

/**
 * The filters of the SEO workspace, kept in the URL: the tab, the page selection, the dates and
 * the Traffic controls. `query` is the search string of the workspace read.
 */
export function useSeoFilters(onLeaveActions: () => void) {
  const [
    {
      trafficFrom,
      trafficTo,
      trafficScope,
      trafficView: _trafficView,
      advancedView: _advancedView,
      ...urlFilters
    },
    setUrlFilters,
  ] = useQueryStates(
    {
      // Deliberate jumps can reset a subview in the same history entry as its tab.
      advancedView: parseAsString,
      trafficView: parseAsString,
      trafficScope: parseAsString,
      trafficFrom: parseAsString,
      trafficTo: parseAsString,
      tab: parseAsSeoTab.withDefault("agent"),
      pageId: parseAsString,
      scopeId: parseAsString,
      from: parseAsString,
      to: parseAsString,
      channel: parseAsStringLiteral(SEO_TRAFFIC_CHANNELS),
      searchType: parseAsStringLiteral(SEO_SEARCH_TYPES),
      focus: parseAsStringLiteral(SEO_PLAN_LEVERS),
      actions: parseAsSeoActionSection,
      // The Fixes & actions queue's Category chip and page Select. The queue reads them only on Actions.
      category: parseAsStringLiteral(SEO_UNIFIED_QUEUE_CATEGORIES),
      actionsPage: parseAsString,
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
  const resolvedCategory =
    urlFilters.category ?? (legacyContentActions ? "content" : null);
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
  // Traffic controls live only on Traffic; focus lives only on Actions. Traffic params clear on tab leave below.
  // The Actions, Keywords and Competitors sub-tabs, category, page and keyword status stay in the URL on another tab,
  // so a trip back finds them again.
  // A figure opens its own measurement window without moving the report timeline.
  const figurePeriod =
    resolvedTab === "traffic" && trafficFrom && trafficTo
      ? { from: trafficFrom, to: trafficTo }
      : null;
  const filters = {
    ...urlFilters,
    ...figurePeriod,
    tab: resolvedTab,
    keywords: resolvedTab === "keywords" ? resolvedKeywords : null,
    keywordStatus: resolvedTab === "keywords" ? urlFilters.keywordStatus : null,
    competitors: resolvedTab === "competitors" ? resolvedCompetitors : null,
    searchType: resolvedTab === "traffic" ? urlFilters.searchType : null,
    channel: resolvedTab === "traffic" ? urlFilters.channel : null,
    focus: resolvedTab === "actions" ? urlFilters.focus : null,
    actions: resolvedTab === "actions" ? resolvedActions : null,
    category:
      resolvedTab === "actions" && resolvedCategory !== "all"
        ? resolvedCategory
        : null,
    actionsPage: resolvedTab === "actions" ? urlFilters.actionsPage : null,
  };
  const setFilters: typeof setUrlFilters = (values, options) => {
    if (
      typeof values !== "function" &&
      values?.tab &&
      values.tab !== "actions"
    ) {
      onLeaveActions();
    }
    // A legacy Content link opens the queue on its Content category.
    const mapped =
      typeof values !== "function" && values?.actions === "content"
        ? {
            ...values,
            actions: "fixes" as const,
            category: "content" as const,
            focus: null,
            actionsPage: null,
          }
        : values;
    const nextValues =
      typeof mapped !== "function" && mapped?.tab
        ? {
            ...mapped,
            ...(mapped.tab !== "traffic"
              ? {
                  searchType: null,
                  channel: null,
                  trafficFrom: null,
                  trafficTo: null,
                  ...(trafficScope === "audit" ? { trafficScope: null } : {}),
                }
              : {}),
            // Focus stays in the URL like category and page, so a trip to Site health and back keeps it. Old section values go.
            ...(mapped.actions === undefined &&
            (urlFilters.actions === "health" ||
              urlFilters.actions === "content")
              ? {
                  actions: null,
                  ...(urlFilters.actions === "content" &&
                  mapped.category === undefined
                    ? { category: "content" as const }
                    : {}),
                }
              : {}),
            // The Keywords and Competitors sub-tabs and the keyword status stay in the URL too, as focus does:
            // the filters above read them only on their own tab.
            ...(mapped.rankings === undefined ? { rankings: null } : {}),
          }
        : mapped;
    // A deliberate date edit replaces the shortcut. Keep the visible opposite endpoint.
    if (
      figurePeriod &&
      nextValues &&
      typeof nextValues !== "function" &&
      (nextValues.from !== undefined || nextValues.to !== undefined)
    ) {
      return setUrlFilters(
        { ...figurePeriod, ...nextValues, trafficFrom: null, trafficTo: null },
        options,
      );
    }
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
  return {
    filters,
    setFilters,
    query,
    invalidDates,
    timelineTo: urlFilters.to,
  };
}
