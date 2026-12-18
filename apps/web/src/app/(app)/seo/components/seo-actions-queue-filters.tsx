"use client";

import { useTranslations } from "next-intl";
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

/** The Category chips of the Fixes & actions queue, with the page Select at the end of the same row. */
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
  return (
    // Plain under the card title: the filters belong to the card's header, not to a card of their own.
    <div className="flex flex-col gap-2 px-2 sm:flex-row sm:items-center">
      {categories.length > 1 ? (
        <div
          data-testid="seo-actions-category-filter"
          className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2.5"
        >
          <span className="text-muted-foreground shrink-0 text-xs font-medium">
            {t("actions.queue.categoryLabel")}
          </span>
          <fieldset
            className={cn(
              SEGMENTED_CONTROL_CLASS_NAME,
              SEGMENTED_CONTROL_ON_PANEL_CLASS_NAME,
              "scroll-edge-x min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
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
                    "flex-none max-sm:h-10",
                  )}
                  onClick={() => onCategory(category)}
                >
                  <span>{t(`actions.queue.categories.${category}`)}</span>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {counts[category]}
                  </span>
                </button>
              );
            })}
          </fieldset>
        </div>
      ) : null}
      <div className="sm:ms-auto">
        <SeoActionsPageFilter
          options={pageOptions}
          totalCount={totalCount}
          selectedPageId={selectedPageId}
          onSelect={onPage}
        />
      </div>
    </div>
  );
}
