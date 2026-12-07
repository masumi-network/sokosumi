"use client";

import { RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DEFAULT_SEO_COMPETITOR_FACETS,
  hasActiveCompetitorFacets,
  SEO_COMPETITOR_LINK_FILTERS,
  SEO_COMPETITOR_RANK_FILTERS,
  SEO_COMPETITOR_SORTS,
  type SeoCompetitorFacetFilters,
  type SeoCompetitorLinkFilter,
  type SeoCompetitorRankFilter,
  type SeoCompetitorSort,
} from "./seo-competitors-model";
import { seoPagePath } from "./seo-shared";

interface SeoSearchCompetitorsFiltersProps {
  filters: SeoCompetitorFacetFilters;
  onChange: (next: SeoCompetitorFacetFilters) => void;
  keywordOptions: ReadonlyArray<{ keyword: string; count: number }>;
  pageOptions: ReadonlyArray<{ pageUrl: string; count: number }>;
  siteUrl: string | null;
  hasRankData: boolean;
  hasLinkedSites: boolean;
  totalCount: number;
  filteredCount: number;
}

/**
 * Compact filter & sort bar for Search competitors (by ranked keyword, audited site page,
 * Google position bucket, linking sites, and sort order). Only renders controls that add signal
 * for the current dataset.
 */
export function SeoSearchCompetitorsFilters({
  filters,
  onChange,
  keywordOptions,
  pageOptions,
  siteUrl,
  hasRankData,
  hasLinkedSites,
  totalCount,
  filteredCount,
}: SeoSearchCompetitorsFiltersProps) {
  const t = useTranslations("App.Seo");
  const showKeywords = keywordOptions.length > 0;
  const showPages = pageOptions.length > 1;
  const showSort = totalCount > 1;
  const hasAnyControl =
    showKeywords || showPages || hasRankData || hasLinkedSites || showSort;

  if (!hasAnyControl) return null;

  const active = hasActiveCompetitorFacets(filters);
  const pageLabel = (pageUrl: string) =>
    (siteUrl ? seoPagePath(pageUrl, siteUrl) : null) ??
    seoPagePath(pageUrl, pageUrl) ??
    pageUrl;

  return (
    <div
      data-testid="seo-search-competitors-filters"
      className="flex flex-wrap items-center gap-2 px-2"
    >
      {showKeywords ? (
        <Select
          value={filters.keyword}
          onValueChange={(value) => onChange({ ...filters, keyword: value })}
        >
          <SelectTrigger
            size="sm"
            aria-label={t("competitors.filter.keywordLabel")}
            className="max-w-60 min-w-36"
          >
            <SelectValue placeholder={t("competitors.filter.allKeywords")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              {t("competitors.filter.allKeywords")}
            </SelectItem>
            {keywordOptions.map((option) => (
              <SelectItem key={option.keyword} value={option.keyword}>
                {option.keyword} ({option.count})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {showPages ? (
        <Select
          value={filters.pageUrl}
          onValueChange={(value) => onChange({ ...filters, pageUrl: value })}
        >
          <SelectTrigger
            size="sm"
            aria-label={t("competitors.filter.pageLabel")}
            className="max-w-56 min-w-36"
          >
            <SelectValue placeholder={t("competitors.filter.allPages")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              {t("competitors.filter.allPages")}
            </SelectItem>
            {pageOptions.map((option) => (
              <SelectItem key={option.pageUrl} value={option.pageUrl}>
                {pageLabel(option.pageUrl)} ({option.count})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {hasRankData ? (
        <Select
          value={filters.rankBucket}
          onValueChange={(value) =>
            onChange({
              ...filters,
              rankBucket: value as SeoCompetitorRankFilter,
            })
          }
        >
          <SelectTrigger
            size="sm"
            aria-label={t("competitors.filter.rankLabel")}
          >
            <SelectValue placeholder={t("competitors.filter.rank_all")} />
          </SelectTrigger>
          <SelectContent>
            {SEO_COMPETITOR_RANK_FILTERS.map((bucket) => (
              <SelectItem key={bucket} value={bucket}>
                {t(`competitors.filter.rank_${bucket}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {hasLinkedSites ? (
        <Select
          value={filters.linkFilter}
          onValueChange={(value) =>
            onChange({
              ...filters,
              linkFilter: value as SeoCompetitorLinkFilter,
            })
          }
        >
          <SelectTrigger
            size="sm"
            aria-label={t("competitors.filter.linksLabel")}
          >
            <SelectValue placeholder={t("competitors.filter.links_all")} />
          </SelectTrigger>
          <SelectContent>
            {SEO_COMPETITOR_LINK_FILTERS.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {t(`competitors.filter.links_${mode}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {showSort ? (
        <Select
          value={filters.sortBy}
          onValueChange={(value) =>
            onChange({ ...filters, sortBy: value as SeoCompetitorSort })
          }
        >
          <SelectTrigger
            size="sm"
            aria-label={t("competitors.filter.sortLabel")}
          >
            <SelectValue placeholder={t("competitors.filter.sort_rank")} />
          </SelectTrigger>
          <SelectContent>
            {SEO_COMPETITOR_SORTS.map((sort) => (
              <SelectItem key={sort} value={sort}>
                {t(`competitors.filter.sort_${sort}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {active ? (
        <div className="flex items-center gap-2 sm:ms-auto">
          <span className="text-muted-foreground text-xs tabular-nums">
            {t("competitors.filter.showingCount", {
              shown: filteredCount,
              total: totalCount,
            })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              onChange({
                ...DEFAULT_SEO_COMPETITOR_FACETS,
                sortBy: filters.sortBy,
              })
            }
          >
            <RotateCcw className="size-3.5" aria-hidden />
            {t("competitors.filter.clear")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
