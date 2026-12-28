"use client";

import { useTranslations } from "next-intl";
import { useSeoResultFormatter } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoTooltip } from "./seo-tooltip";

/** The last position of the first three results and of the first page. */
const TOP_THREE = 3;
const FIRST_PAGE = 10;

/** Where a Google position stands: in the first three, on the first page, or further down. */
export function seoRankBand(position: number) {
  return position <= TOP_THREE
    ? "top3"
    : position <= FIRST_PAGE
      ? "page1"
      : "rest";
}

/**
 * Gold for the first three, a light fill for the rest of the first page, quiet further down: the strong positions
 * stand out of a column of numbers. Gold is for these three places only; the dark ink reads on it in both themes.
 */
const BAND_CLASS: Record<ReturnType<typeof seoRankBand>, string> = {
  top3: "bg-chart-3 text-primary-foreground",
  // A hovered table row has the accent fill: in light mode the muted fill equals it and the ring shows, in dark
  // mode the ring equals it and the fill shows. The pill stays a pill on every row.
  page1: "bg-muted text-foreground ring-1 ring-quaternary ring-inset",
  rest: "text-muted-foreground",
};

const BAND_TOOLTIP_KEY = {
  top3: "rankTop3",
  page1: "rankPage1",
  rest: "rankRest",
} as const;

/** A Google position as a small pill in the colour of its band, with a hover explanation of the rank band. */
export function SeoRankPill({
  position,
  label,
  tooltip,
}: {
  position: number;
  /** The text in words outside a labelled Position column, for example "Position 3": a bare "#3" needed its tooltip. */
  label?: string;
  /** Optional custom hover explanation overriding the default Google rank band description. */
  tooltip?: string;
}) {
  const t = useTranslations("App.Seo.tooltips");
  const format = useSeoResultFormatter();
  const band = seoRankBand(position);
  const formatted = format.number(position);
  const hint = tooltip ?? t(BAND_TOOLTIP_KEY[band], { position: formatted });
  return (
    <SeoTooltip content={hint}>
      <span
        className={cn(
          "inline-flex min-w-7 cursor-default justify-center rounded-full px-2 py-0.5 text-xs font-medium tabular-nums",
          BAND_CLASS[band],
        )}
      >
        {label ?? formatted}
      </span>
    </SeoTooltip>
  );
}
