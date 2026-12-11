"use client";

import { useTranslations } from "next-intl";
import { PageSearchField } from "@/components/page-search-field";
import { cn } from "@/lib/utils";
import { SEO_SEARCH_MIN_ROWS, type SeoRankingsSection } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export const SEO_SEARCH_INPUT_CLASS =
  "h-9 rounded-lg border-border bg-card-background shadow-none focus-visible:bg-background";

/** One filter for search queries, tracked keywords, ideas, or SERP sites; shows once a list is long enough to need it. */
export function SeoQueryFilter({
  model,
  rows,
  mode = "keywords",
  inToolbar = false,
}: {
  model: SeoWorkspaceModel;
  rows: number;
  mode?: SeoRankingsSection;
  inToolbar?: boolean;
}) {
  const t = useTranslations("App.Seo");
  if (mode === "competitors") return null;
  const isSerp = mode === "serp";
  const value = isSerp ? model.competitorSearch : model.keywordSearch;
  const setValue = isSerp ? model.setCompetitorSearch : model.setKeywordSearch;
  if (rows < SEO_SEARCH_MIN_ROWS && !value) return null;
  const id = isSerp ? "seo-competitor-search" : "seo-keyword-search";
  const placeholder = isSerp
    ? t("competitors.searchPlaceholder")
    : mode === "ideas"
      ? t("keywords.ideas.searchPlaceholder")
      : t(
          model.data.searchQueries?.rows.length
            ? "keywords.searchPlaceholder"
            : "keywords.searchKeywords",
        );
  return (
    <PageSearchField
      id={id}
      aria-label={t("search")}
      value={value}
      onValueChange={setValue}
      placeholder={placeholder}
      inHeader={inToolbar}
      className={cn(
        inToolbar ? "w-full sm:w-64 sm:max-w-none" : "w-full sm:max-w-sm",
      )}
      inputClassName={cn(SEO_SEARCH_INPUT_CLASS, inToolbar && "h-8")}
    />
  );
}
