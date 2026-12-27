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
              <PageName
                name={
                  options.find((option) => option.id === selectedPageId)
                    ?.label ?? t("actions.queue.allPages")
                }
              />
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="max-w-(--radix-select-content-available-width)">
          <SelectItem value={ALL_PAGES}>
            {t("actions.queue.allPages")}
            <span className="text-muted-foreground tabular-nums">
              {totalCount}
            </span>
          </SelectItem>
          {options.reduce((total, page) => total + page.count, 0) !==
          totalCount ? (
            <p className="text-muted-foreground max-w-64 px-2 py-1 text-xs whitespace-normal wrap-anywhere">
              {t("actions.queue.pageCounts")}
            </p>
          ) : null}
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              <bdi className="min-w-0 wrap-anywhere">{option.label}</bdi>
              <span className="text-muted-foreground shrink-0 tabular-nums">
                {option.count}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** A long address keeps its last part: pages of one site often start the same. */
function PageName({ name }: { name: string }) {
  const end = name.lastIndexOf("/", name.length - 2);
  if (end < 1) return <bdi className="truncate">{name}</bdi>;
  return (
    <bdi className="flex min-w-0" title={name}>
      <span className="truncate">{name.slice(0, end)}</span>
      <span className="max-w-3/4 shrink-0 truncate">{name.slice(end)}</span>
    </bdi>
  );
}
