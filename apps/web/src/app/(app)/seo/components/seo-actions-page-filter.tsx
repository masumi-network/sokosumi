"use client";

import { useTranslations } from "next-intl";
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

/** One page Select at the end of the Category row of the Fixes & actions queue. */
export function SeoActionsPageFilter({
  options,
  totalCount,
  selectedPageId,
  onSelect,
}: SeoActionsPageFilterProps) {
  const t = useTranslations("App.Seo");
  if (!options.length) return null;

  return (
    <div data-testid="seo-actions-page-filter" className="shrink-0">
      <Select
        value={selectedPageId ?? ALL_PAGES}
        onValueChange={(value) => onSelect(value === ALL_PAGES ? null : value)}
      >
        <SelectTrigger
          size="sm"
          aria-label={t("actions.queue.pageFilterLabel")}
          className="bg-background border-control-border h-8 max-w-60 gap-1.5 rounded-lg px-2.5 text-xs font-medium shadow-none max-sm:h-10 max-sm:w-full max-sm:max-w-none"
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
