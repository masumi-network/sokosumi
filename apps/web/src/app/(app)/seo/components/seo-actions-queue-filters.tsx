"use client";

import { SlidersHorizontal, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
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
  SEO_FILTER_COUNT_CLASS,
  SEO_FILTER_ROW_CLASS,
  SEO_FILTER_SLOT_CLASS,
  SeoFilterField,
} from "./seo-filter-field";
import {
  SEO_PLAN_LEVERS,
  type SeoPlanLeverKey,
} from "./seo-plan-message-model";

const ALL_FOCUS_AREAS = "all";

/** A filter that is on, beside the Filters button: its name shows what narrows the list, a click takes it off. */
const ACTIVE_FILTER_CLASS =
  "bg-background border-control-border text-foreground hover:bg-accent focus-visible:ring-ring inline-flex h-8 max-w-48 items-center gap-1 rounded-lg border ps-2.5 pe-1.5 text-xs font-medium outline-none focus-visible:ring-2 max-sm:h-10";

/**
 * The Category chips of the Fixes & actions queue, with one Filters button at the end of the same row: its
 * popover holds the focus area and the page, and a filter that is on stands beside it by name.
 */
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
  const focusId = useId();
  // A link from the plan can set a focus area with no rows: the Select stays, so the reader sees and can change it.
  const showFocus = activeFocus !== null || focusTotal > 0;
  if (categories.length < 2 && !pageOptions.length && !showFocus) return null;
  const selectedPage =
    pageOptions.find((option) => option.id === selectedPageId) ?? null;
  const activeCount =
    Number(activeFocus !== null) + Number(selectedPage !== null);
  return (
    // Plain under the card title: the filters belong to the card's header, not to a card of their own. Each control
    // has its name above it, so three filters in a row read as three questions.
    // The two narrowing filters share one Filters button: the row keeps one question, which category.
    <div className={SEO_FILTER_ROW_CLASS}>
      {categories.length > 1 ? (
        <SeoFilterField
          data-testid="seo-actions-category-filter"
          label={t("actions.queue.categoryLabel")}
          className="flex-1"
        >
          <fieldset
            className={cn(
              SEGMENTED_CONTROL_CLASS_NAME,
              SEGMENTED_CONTROL_ON_PANEL_CLASS_NAME,
              "scroll-edge-x max-w-full min-w-0 self-start overflow-x-auto max-sm:flex max-sm:w-full",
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
                  <span className={SEO_FILTER_COUNT_CLASS}>
                    {counts[category]}
                  </span>
                </button>
              );
            })}
          </fieldset>
        </SeoFilterField>
      ) : null}
      {showFocus || pageOptions.length > 0 ? (
        <div
          className={cn(
            SEO_FILTER_SLOT_CLASS,
            "flex-wrap gap-2",
            // With no chips the Filters button is the whole row: it starts where the chips would.
            categories.length > 1 && "sm:ms-auto",
          )}
        >
          {activeFocus ? (
            <button
              type="button"
              className={ACTIVE_FILTER_CLASS}
              aria-label={t("actions.queue.removeFilter", {
                name: t(`planMessage.levers.${activeFocus}`),
              })}
              onClick={() => onFocus(null)}
            >
              <span className="truncate">
                {t(`planMessage.levers.${activeFocus}`)}
              </span>
              <X aria-hidden className="text-muted-foreground size-3.5" />
            </button>
          ) : null}
          {selectedPage ? (
            <button
              type="button"
              className={ACTIVE_FILTER_CLASS}
              aria-label={t("actions.queue.removeFilter", {
                name: selectedPage.label,
              })}
              onClick={() => onPage(null)}
            >
              <bdi className="truncate">{selectedPage.label}</bdi>
              <X aria-hidden className="text-muted-foreground size-3.5" />
            </button>
          ) : null}
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="seo-actions-filters-button"
                className="gap-1.5 max-sm:min-h-10"
              >
                <SlidersHorizontal className="size-3.5" aria-hidden />
                <span>{t("actions.queue.filtersButton")}</span>
                {activeCount > 0 ? (
                  <Badge
                    variant="secondary"
                    className="h-4 min-w-4 rounded-full px-1 text-xs font-medium tabular-nums"
                  >
                    {activeCount}
                  </Badge>
                ) : null}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 space-y-3 p-3">
              {showFocus ? (
                <div
                  data-testid="seo-actions-focus-filter"
                  className="space-y-1.5"
                >
                  <Label
                    htmlFor={focusId}
                    className="text-muted-foreground text-xs font-normal"
                  >
                    {t("actions.queue.focusFilterLabel")}
                  </Label>
                  <Select
                    value={activeFocus ?? ALL_FOCUS_AREAS}
                    onValueChange={(value) =>
                      onFocus(
                        SEO_PLAN_LEVERS.find((lever) => lever === value) ??
                          null,
                      )
                    }
                  >
                    <SelectTrigger
                      id={focusId}
                      size="sm"
                      aria-label={t("actions.queue.focusFilterLabel")}
                      className="w-full"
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
            </PopoverContent>
          </Popover>
        </div>
      ) : null}
    </div>
  );
}
