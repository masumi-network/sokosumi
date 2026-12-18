"use client";

import { useTranslations } from "next-intl";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
  SEGMENTED_CONTROL_ON_PANEL_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { SeoActionsPageFilter } from "./seo-actions-page-filter";
import type {
  SeoPageFilterOption,
  SeoUnifiedQueueCategory,
} from "./seo-actions-queue-model";
import {
  SEO_PLAN_LEVERS,
  type SeoPlanLeverKey,
} from "./seo-plan-message-model";

const ALL_FOCUS_AREAS = "all";

/** The Category chips of the Fixes & actions queue, with the focus area and page Selects at the end of the same row. */
export function SeoActionsQueueFilters({
  categories,
  activeCategory,
  counts,
  onCategory,
  pageOptions,
  totalCount,
  selectedPageId,
  onPage,
  focusCounts,
  focusTotal,
  activeFocus,
  onFocus,
}: {
  categories: SeoUnifiedQueueCategory[];
  activeCategory: SeoUnifiedQueueCategory;
  counts: Record<SeoUnifiedQueueCategory, number>;
  onCategory: (category: SeoUnifiedQueueCategory) => void;
  pageOptions: SeoPageFilterOption[];
  totalCount: number;
  selectedPageId: string | null;
  onPage: (pageId: string | null) => void;
  /** The rows of the queue under each focus area, and under none. */
  focusCounts: Record<SeoPlanLeverKey, number>;
  focusTotal: number;
  activeFocus: SeoPlanLeverKey | null;
  onFocus: (focus: SeoPlanLeverKey | null) => void;
}) {
  const t = useTranslations("App.Seo");
  // A link from the plan can set a focus area with no rows: the Select stays, so the reader sees and can change it.
  const showFocus = activeFocus !== null || focusTotal > 0;
  if (categories.length < 2 && !pageOptions.length && !showFocus) return null;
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
      <div className="flex flex-col gap-2 sm:ms-auto sm:flex-row sm:items-center">
        {showFocus ? (
          <div data-testid="seo-actions-focus-filter" className="shrink-0">
            <Select
              value={activeFocus ?? ALL_FOCUS_AREAS}
              onValueChange={(value) =>
                onFocus(
                  SEO_PLAN_LEVERS.find((lever) => lever === value) ?? null,
                )
              }
            >
              <SelectTrigger
                size="sm"
                aria-label={t("actions.queue.focusFilterLabel")}
                className="bg-background border-control-border h-8 max-w-60 gap-1.5 rounded-lg px-2.5 text-xs font-medium shadow-none max-sm:h-10 max-sm:w-full max-sm:max-w-none"
              >
                <SelectValue>
                  {activeFocus
                    ? t(`planMessage.levers.${activeFocus}`)
                    : t("actions.queue.allFocusAreas")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_FOCUS_AREAS}>
                  {t("actions.queue.allFocusAreas")}
                  <span className="text-muted-foreground tabular-nums">
                    {focusTotal}
                  </span>
                </SelectItem>
                {SEO_PLAN_LEVERS.map((lever) => (
                  <SelectItem key={lever} value={lever}>
                    {t(`planMessage.levers.${lever}`)}
                    <span className="text-muted-foreground tabular-nums">
                      {focusCounts[lever]}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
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
