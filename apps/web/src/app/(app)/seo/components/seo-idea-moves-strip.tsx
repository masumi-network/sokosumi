"use client";

import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import type { ActiveSeasonalStatus } from "./seo-keyword-shortlist";

/** The strip names at most this many seasonal moves; the rest are a count. */
const SEASONAL_ONLY_SHOWN = 8;

/**
 * Says how many keyword ideas are already moves in Actions, with the way there. A seasonal move whose
 * keyword is no idea has no row in the table above, so the strip names it.
 */
export function SeoIdeaMovesStrip({
  count,
  seasonalOnly = [],
  onOpen,
}: {
  count: number;
  seasonalOnly?: { keyword: string; status: ActiveSeasonalStatus }[];
  onOpen: () => void;
}) {
  const t = useTranslations("App.Seo.keywords.ideas");
  const shown = seasonalOnly.slice(0, SEASONAL_ONLY_SHOWN);
  const rest = seasonalOnly.length - shown.length;
  return (
    <div
      data-testid="seo-ideas-moves-strip"
      className={cn(HOLDER_ITEM_CLASS, "space-y-2 px-4 py-2.5 text-sm")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs font-medium">
          {t("movesStrip", { count })}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto px-2 py-1 text-xs"
          onClick={onOpen}
        >
          {t("viewInActions")}
          <ArrowRight aria-hidden className="size-3.5" />
        </Button>
      </div>
      {shown.length ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
          <span className="text-muted-foreground">
            {t("seasonalOnlyLabel")}
          </span>
          <ul className="contents">
            {shown.map(({ keyword, status }) => (
              <li
                key={keyword}
                className="border-chart-2 bg-card-background inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5"
              >
                <span className="text-foreground">{keyword}</span>
                <span className="text-muted-foreground">
                  {t(
                    status === "now"
                      ? "seasonalOnlyNow"
                      : "seasonalOnlyUpcoming",
                  )}
                </span>
              </li>
            ))}
          </ul>
          {rest > 0 ? (
            <span className="text-muted-foreground tabular-nums">
              {t("seasonalOnlyMore", { count: rest })}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
