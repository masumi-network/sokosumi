"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { SeoPageFilterOption } from "./seo-actions-queue-model";

const ALL_PAGES = "all";

export interface SeoActionsPageFilterProps {
  options: SeoPageFilterOption[];
  totalCount: number;
  /** The id of the selected page, or null for all pages. */
  selectedPageId: string | null;
  onSelect: (pageId: string | null) => void;
}

/** Page filter for the action list. */
export function SeoActionsPageFilter({
  options,
  totalCount,
  selectedPageId,
  onSelect,
}: SeoActionsPageFilterProps) {
  const t = useTranslations("App.Seo");
  const id = useId();
  if (!options.length) return null;

  return (
    <div
      data-testid="seo-actions-page-filter"
      className="min-w-0 flex-1 space-y-1 sm:w-48"
    >
      <Label
        htmlFor={id}
        className="text-muted-foreground block text-xs font-medium"
      >
        {t("actions.queue.pageLabel")}
      </Label>
      <Select
        value={selectedPageId ?? ALL_PAGES}
        onValueChange={(value) => onSelect(value === ALL_PAGES ? null : value)}
      >
        <SelectTrigger
          id={id}
          size="sm"
          aria-label={t("actions.queue.pageFilterLabel")}
          className="w-full min-w-0 max-sm:min-h-10 sm:my-1"
        >
          {/* Only the page name: a bare count beside "All pages" reads as a number of pages. */}
          <SelectValue>
            {selectedPageId === null ? (
              t("actions.queue.allPages")
            ) : (
              <bdi className="truncate">
                {options.find((option) => option.id === selectedPageId)
                  ?.label ?? t("actions.queue.allPages")}
              </bdi>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL_PAGES}>
            {t("actions.queue.allPages")}
            <span className="text-muted-foreground tabular-nums">
              {totalCount}
            </span>
          </SelectItem>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              <bdi className="truncate">{option.label}</bdi>
              <span className="text-muted-foreground tabular-nums">
                {option.count}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
