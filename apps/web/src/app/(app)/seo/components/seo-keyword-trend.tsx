"use client";

import { ChevronDown, LineChart } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import type { SeoKeywordTrend } from "./seo-search-model";
import { SeoTrendChart } from "./seo-trend-chart";
import type { SeoChartMarker } from "./seo-trend-model";

/**
 * Under a tracked keyword: the toggle for its daily positions, or why there are none. With a history of paid
 * checks the toggle opens both, and the reason moves under the Search Console chart's place.
 */
export function SeoKeywordTrendToggle({
  trend,
  history = false,
  snapshots = false,
  details = false,
  open,
  controls,
  onToggle,
}: {
  trend: SeoKeywordTrend;
  /** The keyword has two or more days of paid position reads. */
  history?: boolean;
  /** The keyword has at least one ranked paid position check. */
  snapshots?: boolean;
  /** The keyword has extra conversion/feature context shown on expand. */
  details?: boolean;
  open: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const t = useTranslations("App.Seo.keywords");
  const canOpen = history || snapshots || trend.state === "measured" || details;
  if (!canOpen && trend.state === "absent") return null;
  if (!canOpen) return <SeoKeywordTrendReason trend={trend} className="mt-1" />;
  const showHistory = history || snapshots;
  const labelKey = showHistory
    ? "historyShow"
    : trend.state === "measured"
      ? "trendShow"
      : "detailsShow";
  return (
    <button
      type="button"
      aria-expanded={open}
      // The detail row exists only while open.
      aria-controls={open ? controls : undefined}
      onClick={onToggle}
      className="text-muted-foreground hover:text-foreground focus-visible:ring-ring mt-1 inline-flex cursor-pointer items-center gap-1 rounded-sm py-0.5 text-xs underline underline-offset-4 transition-colors focus-visible:ring-2 focus-visible:outline-none"
    >
      {showHistory || trend.state === "measured" ? (
        <LineChart className="size-3 shrink-0" aria-hidden />
      ) : null}
      {t(labelKey)}
      <ChevronDown
        className={cn(
          "size-3 transition-transform duration-150 ease-out motion-reduce:transition-none",
          open && "rotate-180",
        )}
        aria-hidden
      />
    </button>
  );
}

/** Why a tracked keyword has no daily Search Console positions. */
export function SeoKeywordTrendReason({
  trend,
  className,
}: {
  trend: SeoKeywordTrend;
  className?: string;
}) {
  const t = useSeoResultTranslations("App.Seo.keywords");
  if (trend.state === "absent" || trend.state === "measured") return null;
  return (
    <p className={cn("text-muted-foreground text-xs", className)}>
      {t(
        trend.state === "not_requested"
          ? "trendNotRequested"
          : trend.truncated
            ? "trendTruncated"
            : "trendEmpty",
      )}
    </p>
  );
}

/** A keyword's daily average position; lower is better, so the axis runs top-down. */
export function SeoKeywordTrendChart({
  keyword,
  points,
  truncated = false,
  domain,
  markers,
}: {
  keyword: string;
  points: Extract<SeoKeywordTrend, { state: "measured" }>["points"];
  /** The Search Console read stopped at its row limit: days can be missing. */
  truncated?: boolean;
  domain?: { from: string; to: string };
  markers?: SeoChartMarker[];
}) {
  const t = useSeoResultTranslations("App.Seo.keywords");
  const format = useSeoResultFormatter();
  return (
    <>
      <SeoTrendChart
        points={points}
        unit="position"
        domain={domain}
        markers={markers}
        series={{ source: "search_console", key: "position" }}
        label={t("trendLabel", { keyword })}
        formatValue={(value) =>
          format.number(value, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          })
        }
        // A read cut at its row limit cannot tell a day without impressions from a day it did not get.
        unavailable={t(truncated ? "trendNoPosition" : "trendNoImpressions")}
        compact
        dense
        hideUpdatesAsOf
        groupPendingMarkers
        interactiveUpdates
      />
      {truncated ? (
        <p className="text-muted-foreground mt-2 text-xs">
          {t("trendTruncated")}
        </p>
      ) : null}
    </>
  );
}
