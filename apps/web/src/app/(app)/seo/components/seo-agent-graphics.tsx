"use client";

import type { ProjectSeoMetric } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { SEO_FIGURE_ICON } from "./seo-agent-figures";
import { SeoDemandChart } from "./seo-demand-chart";
import {
  latestSeoMeasurements,
  seoChartMarkers,
  seoReportedPeriod,
} from "./seo-statistics-model";
import { seoKeywordDemand } from "./seo-summary-model";
import { SeoTrendChart } from "./seo-trend-chart";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** How many keywords the demand picture names. */
const DEMAND_ROWS = 5;

export type SeoAgentChart = "clicks" | "keywords";

// Each choice starts as wide as its own name: equal shares squeezed the longer name to the edge of its pill. On
// a narrow screen a long name wraps to a second line, so the switch and its words stay inside the card.
const CHART_SWITCH_ITEM_CLASS =
  "h-auto min-h-8 flex-auto px-4 py-1 leading-tight whitespace-normal";
const COMPACT_CHART_SWITCH_ITEM_CLASS =
  "h-auto min-h-7 flex-auto px-3 py-1 text-xs leading-tight whitespace-normal";

/** The clicks a picture can draw: more than one measured day, and not a sync that lost its data. */
export function seoAgentClicks(model: Pick<SeoWorkspaceModel, "data">) {
  return latestSeoMeasurements(model.data.metrics).find(
    (metric) =>
      metric.source === "search_console" &&
      metric.key === "clicks" &&
      metric.coverage !== "unavailable" &&
      // One measured day is no trend.
      metric.points.filter((point) => point.value !== null).length > 1,
  );
}

/** Shared chart selection state for Search performance and standalone Agent graphics. */
export function useSeoAgentChartState(
  model: Pick<SeoWorkspaceModel, "data">,
  trendOverride?: ProjectSeoMetric,
) {
  const clicks = trendOverride ?? seoAgentClicks(model);
  const demand = seoKeywordDemand(model.data, DEMAND_ROWS);
  const hasClicks = Boolean(
    clicks?.points.some((point) => (point.value ?? 0) > 0),
  );
  // Both pictures share one card. It opens on the one with something to show: the daily trend once the
  // site has non-zero measurements, otherwise the searches for the checked keywords.
  const [picked, setPicked] = useState<SeoAgentChart | null>(null);
  const both = Boolean(clicks && demand.rows.length);
  // With one picture left the choice ends, so the default applies when both come back.
  if (!both && picked) setPicked(null);
  // A choice holds only while the switch shows: with one picture left, that picture shows.
  const shown: SeoAgentChart =
    (both ? picked : null) ??
    (clicks && (hasClicks || !demand.rows.length) ? "clicks" : "keywords");
  return { clicks, demand, both, shown, setPicked };
}

/** Switch between Keyword searches and the active Search Console metric; wraps cleanly on narrow viewports. */
export function SeoAgentChartSwitch({
  shown,
  onChange,
  compact = false,
  trendLabel,
}: {
  shown: SeoAgentChart;
  onChange: (value: SeoAgentChart) => void;
  compact?: boolean;
  /** Label for the Search Console trend side of the switch (defaults to Search clicks). */
  trendLabel?: string;
}) {
  const t = useTranslations("App.Seo");
  const switchItemClass = compact
    ? COMPACT_CHART_SWITCH_ITEM_CLASS
    : CHART_SWITCH_ITEM_CLASS;
  return (
    <ToggleGroup
      type="single"
      aria-label={t("agent.chart")}
      className="max-w-full flex-wrap"
      value={shown}
      onValueChange={(value) => {
        // Pressing the chosen picture again would clear the choice; keep it.
        if (value === "clicks" || value === "keywords") onChange(value);
      }}
    >
      {/* The keyword searches lead: they show what the site can win, also before it gets clicks. */}
      <ToggleGroupItem value="keywords" className={switchItemClass}>
        <SEO_FIGURE_ICON.searches aria-hidden className="text-chart-4" />
        {t("agent.chartKeywords")}
      </ToggleGroupItem>
      <ToggleGroupItem value="clicks" className={switchItemClass}>
        <SEO_FIGURE_ICON.clicks aria-hidden className="text-chart-5" />
        {trendLabel ?? t("metrics.clicks")}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

/** Whether the Agent tab has a picture to show, so a card can offer it before drawing it. */
export function seoAgentGraphicAvailable(
  model: Pick<SeoWorkspaceModel, "data">,
) {
  return Boolean(
    seoAgentClicks(model) ||
      seoKeywordDemand(model.data, DEMAND_ROWS).rows.length,
  );
}

export function SeoAgentGraphics({
  model,
  plain = false,
  compact = false,
  labelledThrough,
}: {
  model: SeoWorkspaceModel;
  /** Without the card of its own, inside a card that already has a frame. */
  plain?: boolean;
  /** Tighter spacing and shorter plot when shown inline beside summary figures. */
  compact?: boolean;
  /** Audit totals and synced clicks can refer to different days. */
  labelledThrough?: string | null;
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const { clicks, demand, both, shown, setPicked } =
    useSeoAgentChartState(model);
  const lastClickDay = plain && clicks ? seoReportedPeriod([clicks])?.to : null;
  if (!clicks && !demand.rows.length) return null;
  const clickDateNote =
    shown === "clicks" && lastClickDay && lastClickDay !== labelledThrough ? (
      <p className="text-muted-foreground text-xs">
        {t("agent.searchThrough", {
          day: format.dateTime(new Date(`${lastClickDay}T12:00:00Z`), {
            dateStyle: "medium",
            timeZone: "UTC",
          }),
        })}
      </p>
    ) : null;
  const chartHeader = both ? (
    <SeoAgentChartSwitch shown={shown} onChange={setPicked} compact={compact} />
  ) : clicks ? (
    // Alone, the clicks picture needs a title; the switch names it otherwise. The chart group carries it too.
    <p
      aria-hidden
      className={compact ? "text-xs font-medium" : "text-sm font-medium"}
    >
      {t("metrics.clicks")}
    </p>
  ) : null;
  return (
    <div
      className={
        plain
          ? compact
            ? "min-w-0 space-y-2"
            : "min-w-0 space-y-4"
          : "bg-background min-w-0 space-y-4 rounded-lg border p-4"
      }
      data-testid="seo-agent-graphics"
    >
      {compact ? (
        chartHeader || clickDateNote ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {chartHeader}
            {clickDateNote}
          </div>
        ) : null
      ) : (
        <>
          {chartHeader}
          {clickDateNote}
        </>
      )}
      {/* The new picture fades in where the old one was. */}
      <div key={shown} className="content-in min-w-0">
        {clicks && shown === "clicks" ? (
          <SeoTrendChart
            key={clicks.id}
            series={clicks}
            label={t("metrics.clicks")}
            points={clicks.points}
            unit={clicks.unit}
            unavailable={t("none")}
            formatValue={(value) => format.number(value)}
            markers={seoChartMarkers(model.data, clicks.timeZone)}
            compact
            dense={compact}
            variant="area"
            groupPendingMarkers
            interactiveUpdates
          />
        ) : (
          <SeoDemandChart
            demand={demand}
            compact={compact}
            onOpenKeyword={(keyword) => {
              // The Rankings tab opens filtered to the keyword.
              model.setKeywordSearch(keyword);
              void model.setFilters({ tab: "rankings" });
            }}
          />
        )}
      </div>
    </div>
  );
}
