"use client";

import { RotateCcw, SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { PageSearchField } from "@/components/page-search-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  DEFAULT_SEO_COMPETITOR_FACETS,
  hasActiveCompetitorFacets,
  SEO_COMPETITOR_LINK_FILTERS,
  SEO_COMPETITOR_RANK_FILTERS,
  SEO_COMPETITOR_SORTS,
  type SeoCompetitorFacetFilters,
  type SeoCompetitorLinkFilter,
  type SeoCompetitorRankFilter,
  type SeoCompetitorScopeFilter,
  type SeoCompetitorSort,
} from "./seo-competitors-model";
import { SEO_FILTER_SELECT_CLASS } from "./seo-filter-field";
import { SEO_SEARCH_INPUT_CLASS } from "./seo-query-filter";
import { SEO_SEARCH_MIN_ROWS, seoPagePath } from "./seo-shared";

interface SeoSearchCompetitorsFiltersProps {
  search: string;
  onSearchChange: (value: string) => void;
  filters: SeoCompetitorFacetFilters;
  onChange: (next: SeoCompetitorFacetFilters) => void;
  siteFilter: SeoCompetitorScopeFilter;
  onSiteFilterChange: (next: SeoCompetitorScopeFilter) => void;
  filterable: boolean;
  allCount: number;
  confirmedCount: number;
  keywordOptions: ReadonlyArray<{ keyword: string; count: number }>;
  pageOptions: ReadonlyArray<{ pageUrl: string; count: number }>;
  siteUrl: string | null;
  hasRankData: boolean;
  hasLinkedSites: boolean;
  totalCount: number;
  filteredCount: number;
}

/**
 * Compact filter bar for SERP sites: inline keyword selector, a single Filters popover for
 * secondary facets (tracking status, audited page, position bucket, linking sites), and a
 * mobile-only sort control (desktop sorts directly via clickable table headers).
 */
export function SeoSearchCompetitorsFilters({
  search,
  onSearchChange,
  filters,
  onChange,
  siteFilter,
  onSiteFilterChange,
  filterable,
  allCount,
  confirmedCount,
  keywordOptions,
  pageOptions,
  siteUrl,
  hasRankData,
  hasLinkedSites,
  totalCount,
  filteredCount,
}: SeoSearchCompetitorsFiltersProps) {
  const t = useTranslations("App.Seo");
  const filterId = useId();
  const showSearch = totalCount >= SEO_SEARCH_MIN_ROWS || Boolean(search);
  const showKeywords = keywordOptions.length > 0;
  const showPages = pageOptions.length > 1;
  const hasPopoverFilters =
    filterable || showPages || hasRankData || hasLinkedSites;
  const showSort = totalCount > 1;
  const hasAnyControl =
    showSearch || showKeywords || hasPopoverFilters || showSort;

  if (!hasAnyControl) return null;

  const scopeActive = filterable && siteFilter !== "all";
  const popoverFilterCount =
    Number(scopeActive) +
    Number(showPages && filters.pageUrl !== "all") +
    Number(hasRankData && filters.rankBucket !== "all") +
    Number(hasLinkedSites && filters.linkFilter !== "all");
  const active = hasActiveCompetitorFacets(filters) || scopeActive;
  const pageLabel = (pageUrl: string) =>
    (siteUrl ? seoPagePath(pageUrl, siteUrl) : null) ??
    seoPagePath(pageUrl, pageUrl) ??
    pageUrl;

  return (
    <div
      data-testid="seo-search-competitors-filters"
      className={cn(
        "flex flex-wrap items-center gap-2 px-2",
        !showSearch &&
          !showKeywords &&
          !hasPopoverFilters &&
          !active &&
          "sm:hidden",
      )}
    >
      {showSearch ? (
        <PageSearchField
          id="seo-competitor-search"
          aria-label={t("competitors.searchPlaceholder")}
          value={search}
          onValueChange={onSearchChange}
          placeholder={t("competitors.searchPlaceholder")}
          className="w-full sm:w-56 sm:max-w-none"
          inputClassName={cn(SEO_SEARCH_INPUT_CLASS, "h-8")}
        />
      ) : null}
      {showKeywords ? (
        <Select
          value={filters.keyword}
          onValueChange={(value) => onChange({ ...filters, keyword: value })}
        >
          <SelectTrigger
            size="sm"
            aria-label={t("competitors.filter.keywordLabel")}
            className={cn(SEO_FILTER_SELECT_CLASS, "min-w-36")}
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

      {hasPopoverFilters ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
            >
              <SlidersHorizontal className="size-3.5" aria-hidden />
              <span>{t("competitors.filter.filtersButton")}</span>
              {popoverFilterCount > 0 ? (
                <Badge
                  variant="secondary"
                  className="h-4 min-w-4 rounded-full px-1 text-xs font-medium tabular-nums"
                >
                  {popoverFilterCount}
                </Badge>
              ) : null}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 space-y-3 p-3">
            {filterable ? (
              <div className="space-y-1.5">
                <Label
                  htmlFor={`${filterId}-scope`}
                  className="text-muted-foreground text-xs font-normal"
                >
                  {t("competitors.filter.scopeLabel")}
                </Label>
                <Select
                  value={siteFilter}
                  onValueChange={(value) =>
                    onSiteFilterChange(value as SeoCompetitorScopeFilter)
                  }
                >
                  <SelectTrigger
                    id={`${filterId}-scope`}
                    size="sm"
                    aria-label={t("competitors.filter.scopeLabel")}
                    className="w-full"
                  >
                    <SelectValue placeholder={t("competitors.filter.all")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">
                      {t("competitors.filter.all")} ({allCount})
                    </SelectItem>
                    <SelectItem value="confirmed">
                      {t("competitors.filter.confirmed")} ({confirmedCount})
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            {showPages ? (
              <div className="space-y-1.5">
                <Label
                  htmlFor={`${filterId}-page`}
                  className="text-muted-foreground text-xs font-normal"
                >
                  {t("competitors.filter.pageLabel")}
                </Label>
                <Select
                  value={filters.pageUrl}
                  onValueChange={(value) =>
                    onChange({ ...filters, pageUrl: value })
                  }
                >
                  <SelectTrigger
                    id={`${filterId}-page`}
                    size="sm"
                    aria-label={t("competitors.filter.pageLabel")}
                    className="w-full"
                  >
                    <SelectValue
                      placeholder={t("competitors.filter.allPages")}
                    />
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
              </div>
            ) : null}

            {hasRankData ? (
              <div className="space-y-1.5">
                <Label
                  htmlFor={`${filterId}-rank`}
                  className="text-muted-foreground text-xs font-normal"
                >
                  {t("competitors.filter.rankLabel")}
                </Label>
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
                    id={`${filterId}-rank`}
                    size="sm"
                    aria-label={t("competitors.filter.rankLabel")}
                    className="w-full"
                  >
                    <SelectValue
                      placeholder={t("competitors.filter.rank_all")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {SEO_COMPETITOR_RANK_FILTERS.map((bucket) => (
                      <SelectItem key={bucket} value={bucket}>
                        {t(`competitors.filter.rank_${bucket}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            {hasLinkedSites ? (
              <div className="space-y-1.5">
                <Label
                  htmlFor={`${filterId}-links`}
                  className="text-muted-foreground text-xs font-normal"
                >
                  {t("competitors.filter.linksLabel")}
                </Label>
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
                    id={`${filterId}-links`}
                    size="sm"
                    aria-label={t("competitors.filter.linksLabel")}
                    className="w-full"
                  >
                    <SelectValue
                      placeholder={t("competitors.filter.links_all")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {SEO_COMPETITOR_LINK_FILTERS.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {t(`competitors.filter.links_${mode}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </PopoverContent>
        </Popover>
      ) : null}

      {showSort ? (
        <div className="sm:hidden">
          <Select
            value={filters.sortBy}
            onValueChange={(value) =>
              onChange({
                ...filters,
                sortBy: value as SeoCompetitorSort,
                sortReversed: false,
              })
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
        </div>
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
            onClick={() => {
              onChange({
                ...DEFAULT_SEO_COMPETITOR_FACETS,
                sortBy: filters.sortBy,
                sortReversed: filters.sortReversed,
              });
              if (siteFilter !== "all") onSiteFilterChange("all");
            }}
          >
            <RotateCcw className="size-3.5" aria-hidden />
            {t("competitors.filter.clear")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
