"use client";

import { Monitor, Smartphone } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import {
  SeoKeywordTrendChart,
  SeoKeywordTrendReason,
} from "./seo-keyword-trend";
import { seoRankShownTop } from "./seo-rank-detail-model";
import type { SeoRankSeries } from "./seo-rank-history-model";
import { SeoRankPill } from "./seo-rank-pill";
import type { SeoKeywordTrend } from "./seo-search-model";
import { SeoSerpFeatures } from "./seo-serp-features";
import type { SeoSerpMarker } from "./seo-serp-features-model";
import { SeoTooltip } from "./seo-tooltip";
import { SeoTrendChart } from "./seo-trend-chart";
import type { SeoChartMarker } from "./seo-trend-model";

type HistoryView =
  | { id: string; kind: "paid"; series: SeoRankSeries }
  | { id: "gsc"; kind: "gsc" };

/**
 * The open history panel under a tracked keyword: a compact full-width chart with a device/source switcher
 * (Mobile, Desktop, Search Console daily average), a single-check snapshot state when only one check exists
 * so far, and any observed SERP features.
 */
export function SeoKeywordHistory({
  keyword,
  trend,
  series,
  snapshots = [],
  marks,
  markers,
}: {
  keyword: string;
  trend: SeoKeywordTrend;
  series: SeoRankSeries[];
  /** Paid check snapshots including single-day checks so every checked keyword can open a history panel. */
  snapshots?: SeoRankSeries[];
  marks: SeoSerpMarker[];
  markers?: SeoChartMarker[];
}) {
  const ui = useTranslations("App.Seo.keywords");
  const uiAll = useTranslations("App.Seo");
  const t = useSeoResultTranslations("App.Seo.keywords");
  const resultAll = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();

  const paidViews: HistoryView[] = series
    .filter((item) => item.points.length > 0)
    .map((item) => ({
      id: `paid:${item.device ?? "all"}`,
      kind: "paid" as const,
      series: item,
    }));
  const views: HistoryView[] = [
    ...paidViews,
    ...(trend.state === "measured"
      ? [{ id: "gsc" as const, kind: "gsc" as const }]
      : []),
  ];

  // Prefer a multi-day paid series that actually ranked, then any multi-day paid series,
  // then Search Console daily trend, then any remaining paid series.
  const defaultViewId =
    paidViews.find(
      (view) =>
        view.kind === "paid" &&
        (view.series.points.length > 1 || view.series.cut) &&
        view.series.points.some((point) => point.value !== null),
    )?.id ??
    paidViews.find(
      (view) =>
        view.kind === "paid" &&
        (view.series.points.length > 1 || view.series.cut),
    )?.id ??
    (trend.state === "measured" ? "gsc" : (paidViews[0]?.id ?? null));

  const [pickedViewId, setPickedViewId] = useState<string | null>(null);
  const activeView =
    views.find((view) => view.id === (pickedViewId ?? defaultViewId)) ??
    views[0] ??
    null;

  // One shared date axis when comparing paid checks and Search Console days on the same keyword.
  const dates = [
    ...series.flatMap((item) => item.points),
    ...(trend.state === "measured" ? trend.points : []),
  ]
    .map((point) => point.date)
    .toSorted();
  const first = dates.at(0);
  const last = dates.at(-1);
  const domain =
    series.length && trend.state === "measured" && first && last
      ? { from: first, to: last }
      : undefined;

  const formatDay = (date: string) =>
    format.dateTime(new Date(`${date}T12:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  // Pure Search Console daily chart when no paid history or SERP marks exist (preserves compact standalone view).
  if (!series.length && !marks.length && trend.state === "measured") {
    return (
      <div className="bg-background rounded-lg border p-3.5">
        <SeoKeywordTrendChart
          keyword={keyword}
          points={trend.points}
          truncated={trend.truncated}
          domain={domain}
          markers={markers}
        />
      </div>
    );
  }

  // Single-check snapshot state: keyword has been checked on 1 day so far and has no GSC daily positions yet.
  if (!activeView) {
    const singlePoints = snapshots.filter((item) => item.points.length > 0);
    const latestSnapshotDate = singlePoints
      .map((item) => item.points[0].date)
      .toSorted()
      .at(-1);
    return (
      <div className="bg-background space-y-2.5 rounded-lg border p-3.5">
        {singlePoints.length > 0 ? (
          <div lang="en" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold">{t("historyPaidTitle")}</h4>
              {latestSnapshotDate ? (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {formatDay(latestSnapshotDate)}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              {singlePoints.map((item) => {
                const point = item.points[0];
                const Icon = item.device === "mobile" ? Smartphone : Monitor;
                const deviceLabel = item.device
                  ? resultAll(`analysis.${item.device}`)
                  : null;
                const rankTooltip =
                  deviceLabel && point.value !== null
                    ? `${deviceLabel}: #${format.number(point.value)}`
                    : undefined;
                const checked = point.outside?.top;
                return (
                  <span
                    key={item.device ?? "all"}
                    className="inline-flex items-center gap-1.5"
                  >
                    {item.device ? (
                      <>
                        <Icon
                          aria-hidden
                          className="text-muted-foreground size-3.5 shrink-0"
                        />
                        <span className="text-muted-foreground">
                          {deviceLabel}:
                        </span>
                      </>
                    ) : null}
                    {point.value !== null ? (
                      <SeoRankPill
                        position={point.value}
                        tooltip={rankTooltip}
                      />
                    ) : (
                      <SeoTooltip
                        content={
                          checked
                            ? uiAll("tooltips.rankNotInTop", { checked })
                            : undefined
                        }
                      >
                        <span className="text-muted-foreground cursor-default tabular-nums">
                          {checked
                            ? t("notInTop", { depth: checked })
                            : t("notFound")}
                        </span>
                      </SeoTooltip>
                    )}
                  </span>
                );
              })}
            </div>
            <p className="text-muted-foreground text-xs">
              {t("historySingleCheck")}
            </p>
          </div>
        ) : null}
        {trend.state !== "absent" ? (
          <SeoKeywordTrendReason trend={trend} />
        ) : null}
        {marks.length ? <SeoSerpFeatures marks={marks} /> : null}
      </div>
    );
  }

  const labelForView = (view: HistoryView) => {
    if (view.kind === "gsc") return ui("historyGscShort");
    if (view.series.device === "mobile") return uiAll("analysis.mobile");
    if (view.series.device === "desktop") return uiAll("analysis.desktop");
    return ui("historyPaidTitle");
  };

  return (
    <div className="bg-background min-w-0 space-y-3 rounded-lg border p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div lang="en" className="min-w-0 space-y-0.5">
          <h4 className="text-xs font-semibold">
            {activeView.kind === "gsc"
              ? t("historyGscTitle")
              : t("historyPaidTitle")}
          </h4>
          <p className="text-muted-foreground text-xs">
            {activeView.kind === "gsc"
              ? t("historyGscNote")
              : activeView.series.cut
                ? `${t("historyPaidNote")} ${t("historyOlderHidden")}`
                : t("historyPaidNote")}
          </p>
        </div>
        {views.length > 1 ? (
          <fieldset
            className={cn(
              SEGMENTED_CONTROL_CLASS_NAME,
              "min-w-0 overflow-x-auto",
            )}
          >
            <legend className="sr-only">{ui("historySeriesLabel")}</legend>
            {views.map((view) => {
              const pressed = activeView.id === view.id;
              return (
                <button
                  key={view.id}
                  type="button"
                  aria-pressed={pressed}
                  data-state={pressed ? "on" : "off"}
                  className={cn(
                    SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                    "flex-none px-2.5 text-xs max-sm:h-10",
                  )}
                  onClick={() => setPickedViewId(view.id)}
                >
                  {view.kind === "paid" && view.series.device === "mobile" ? (
                    <Smartphone aria-hidden className="size-3 shrink-0" />
                  ) : view.kind === "paid" &&
                    view.series.device === "desktop" ? (
                    <Monitor aria-hidden className="size-3 shrink-0" />
                  ) : null}
                  <span>{labelForView(view)}</span>
                </button>
              );
            })}
          </fieldset>
        ) : null}
      </div>

      {activeView.kind === "paid" ? (
        <SeoTrendChart
          report
          dense
          groupPendingMarkers
          hideUpdatesAsOf
          interactiveUpdates
          key={activeView.id}
          points={activeView.series.points}
          unit="position"
          // Not a Search Console metric: its data anomalies stay off the paid checks.
          series={{ source: "serp", key: "position" }}
          joinReads
          label={t("historyPaidLabel", {
            keyword,
            device: activeView.series.device ?? "all",
          })}
          formatValue={(value) => format.number(value)}
          unavailable={t("historyNotInRange")}
          outsideLabel={(top) =>
            top === null
              ? t("historyNotInRange")
              : t("historyNotInTop", { count: seoRankShownTop(top) })
          }
          domain={domain}
          markers={markers}
          positionNote={t("historyPaidAxis")}
        />
      ) : trend.state === "measured" ? (
        <SeoKeywordTrendChart
          keyword={keyword}
          points={trend.points}
          truncated={trend.truncated}
          domain={domain}
          markers={markers}
        />
      ) : null}

      {trend.state !== "absent" && trend.state !== "measured" ? (
        <SeoKeywordTrendReason trend={trend} />
      ) : null}
      {marks.length ? (
        <div className="min-w-0 border-t pt-2.5">
          <SeoSerpFeatures marks={marks} />
        </div>
      ) : null}
    </div>
  );
}
