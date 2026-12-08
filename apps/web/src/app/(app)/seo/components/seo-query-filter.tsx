"use client";

import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SEO_SEARCH_MIN_ROWS, type SeoRankingsSection } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** One filter for search queries, tracked keywords, ideas, or SERP sites; shows once a list is long enough to need it. */
export function SeoQueryFilter({
  model,
  rows,
  mode = "keywords",
}: {
  model: SeoWorkspaceModel;
  rows: number;
  mode?: SeoRankingsSection;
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
    <div>
      <Label className="sr-only" htmlFor={id}>
        {t("search")}
      </Label>
      <Input
        id={id}
        type="search"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}
