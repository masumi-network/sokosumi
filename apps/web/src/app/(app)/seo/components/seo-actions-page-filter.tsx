"use client";

import { useTranslations } from "next-intl";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { cn } from "@/lib/utils";
import type { SeoPageFilterOption } from "./seo-actions-queue-model";

export interface SeoActionsPageFilterProps {
  options: SeoPageFilterOption[];
  totalCount: number;
  selectedPageUrl: string | null;
  onSelect: (pageUrl: string | null) => void;
  /** Optional inline row label when embedded inside the unified queue filter bar. */
  label?: string;
}

/** Compact horizontal per-page filter pills inside the unified Fixes & actions filter toolbar. */
export function SeoActionsPageFilter({
  options,
  totalCount,
  selectedPageUrl,
  onSelect,
  label,
}: SeoActionsPageFilterProps) {
  const t = useTranslations("App.Seo");
  if (!options.length) return null;

  return (
    <div
      data-testid="seo-actions-page-filter"
      className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2.5"
    >
      {label ? (
        <span className="text-muted-foreground shrink-0 text-xs font-medium sm:w-16">
          {label}
        </span>
      ) : null}
      <fieldset
        className={cn(
          SEGMENTED_CONTROL_CLASS_NAME,
          "scroll-edge-x min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
        )}
      >
        <legend className="sr-only">
          {t("actions.queue.pageFilterLabel")}
        </legend>
        <button
          type="button"
          aria-pressed={selectedPageUrl === null}
          data-state={selectedPageUrl === null ? "on" : "off"}
          className={cn(
            SEGMENTED_CONTROL_ITEM_CLASS_NAME,
            "flex-none max-sm:h-10",
          )}
          onClick={() => onSelect(null)}
        >
          <span>{t("actions.queue.allPages")}</span>
          <span className="text-muted-foreground text-xs tabular-nums">
            {totalCount}
          </span>
        </button>
        {options.map((option) => {
          const active = selectedPageUrl === option.url;
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={active}
              data-state={active ? "on" : "off"}
              className={cn(
                SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                "flex-none max-sm:h-10",
              )}
              onClick={() => onSelect(active ? null : option.url)}
            >
              <span>{option.label}</span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {option.count}
              </span>
            </button>
          );
        })}
      </fieldset>
    </div>
  );
}
