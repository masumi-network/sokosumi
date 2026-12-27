"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
  SEGMENTED_CONTROL_ON_PANEL_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { cn } from "@/lib/utils";
import { SeoActionsPageFilter } from "./seo-actions-page-filter";
import type {
  SeoPageFilterOption,
  SeoUnifiedQueueCategory,
} from "./seo-actions-queue-model";
import {
  SEO_FILTER_COUNT_CLASS,
  SEO_FILTER_ROW_CLASS,
  SEO_FILTER_SLOT_CLASS,
  SeoFilterField,
} from "./seo-filter-field";
/** One set of choices for all action types. The page selection stays independent. */
export function SeoActionsQueueFilters({
  categories,
  activeCategory,
  counts,
  onCategory,
  pageOptions,
  totalCount,
  selectedPageId,
  onPage,
}: {
  categories: SeoUnifiedQueueCategory[];
  activeCategory: SeoUnifiedQueueCategory;
  counts: Record<SeoUnifiedQueueCategory, number>;
  onCategory: (category: SeoUnifiedQueueCategory) => void;
  pageOptions: SeoPageFilterOption[];
  totalCount: number;
  selectedPageId: string | null;
  onPage: (pageId: string | null) => void;
}) {
  const t = useTranslations("App.Seo");
  if (categories.length < 2 && !pageOptions.length) return null;
  const overlapping =
    categories
      .filter((category) => category !== "all")
      .reduce((sum, category) => sum + counts[category], 0) > counts.all;
  const selectedPage =
    pageOptions.find((option) => option.id === selectedPageId) ?? null;
  return (
    <div className={cn(SEO_FILTER_ROW_CLASS, "sm:items-start")}>
      {categories.length > 1 ? (
        <SeoFilterField
          data-testid="seo-actions-category-filter"
          label={t("actions.queue.categoryLabel")}
          className="sm:flex-1"
        >
          <div className="min-w-0 w-full space-y-1.5">
            <fieldset
              className={cn(
                SEGMENTED_CONTROL_CLASS_NAME,
                SEGMENTED_CONTROL_ON_PANEL_CLASS_NAME,
                "max-w-full min-w-0 flex-wrap self-start max-sm:flex max-sm:w-full",
              )}
            >
              <legend className="sr-only">
                {t("actions.queue.filterLabel")}
              </legend>
              {categories.map((category) => {
                const active = activeCategory === category;
                return (
                  <button
                    key={category}
                    type="button"
                    aria-pressed={active}
                    data-state={active ? "on" : "off"}
                    className={cn(
                      SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                      "h-auto min-h-8 max-w-full flex-none py-1 whitespace-normal wrap-anywhere max-sm:min-h-10",
                    )}
                    onClick={() => onCategory(category)}
                  >
                    <span>
                      {category === "foundations" ||
                      category === "internal_links" ||
                      category === "authority" ||
                      category === "measurement"
                        ? t(`planMessage.levers.${category}`)
                        : t(`actions.queue.categories.${category}`)}
                    </span>
                    <span className={SEO_FILTER_COUNT_CLASS}>
                      {counts[category]}
                    </span>
                  </button>
                );
              })}
            </fieldset>
            {overlapping ? (
              <p className="text-muted-foreground text-xs">
                {t("actions.queue.overlap")}
              </p>
            ) : null}
          </div>
        </SeoFilterField>
      ) : null}
      {pageOptions.length > 0 ? (
        <div
          className={cn(SEO_FILTER_SLOT_CLASS, "items-end gap-1 sm:ms-auto")}
        >
          <SeoActionsPageFilter
            options={pageOptions}
            totalCount={totalCount}
            selectedPageId={selectedPageId}
            onSelect={onPage}
          />
          {selectedPage ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0 max-sm:size-10"
              aria-label={t("actions.queue.removeFilter", {
                name: selectedPage.label,
              })}
              onClick={() => onPage(null)}
            >
              <X aria-hidden className="size-4" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
