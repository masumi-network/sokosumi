"use client";

import type {
  ProjectSeoMetric,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoAgentFigures } from "./seo-agent-figures";
import { SeoDemandChart } from "./seo-demand-chart";
import { seoWindowDays } from "./seo-performance-model";
import {
  type AuditMetricKey,
  auditMetrics,
  SeoPropertyPerformance,
} from "./seo-property-performance";
import {
  latestSeoMeasurements,
  seoChartMarkers,
  seoReportedPeriod,
  type seoSearchTraffic,
} from "./seo-statistics-model";
import { seoKeywordDemand, seoSummary } from "./seo-summary-model";
import { SeoTrendChart } from "./seo-trend-chart";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const DEMAND_ROWS = 5;
/** Sparse count series (e.g. a handful of click days over 90 days) render cleaner as discrete bars than triangle spikes. */
const SPARSE_COUNT_MAX_ACTIVE_DAYS = 10;
/** Minimum daily impressions for a CTR reading to be treated as representative rather than low-volume noise. */
const LOW_VOLUME_MIN_IMPRESSIONS = 10;

const AUDIT_TO_METRIC_KEYS: Record<AuditMetricKey, readonly string[]> = {
  clicks: ["clicks"],
  impressions: ["impressions"],
  ctr: ["ctr"],
  // Core stores daily Search Console average position under key "position".
  averagePosition: ["position", "average_position"],
};

type AuditSearchConsoleEvidence = NonNullable<
  ProjectSeoWorkspace["auditSearchConsole"]
>[number];

/** Synced Search Console series that have >1 measured day, keyed by audit propertyTotals metric key. */
export function seoSyncedSearchSeries(
  model: Pick<SeoWorkspaceModel, "data">,
): Partial<Record<AuditMetricKey, ProjectSeoMetric>> {
  const latest = latestSeoMeasurements(model.data.metrics).filter(
    (metric) =>
      metric.source === "search_console" &&
      metric.coverage !== "unavailable" &&
      metric.points.filter((point) => point.value !== null).length > 1,
  );
  const byKey: Partial<Record<AuditMetricKey, ProjectSeoMetric>> = {};
  for (const [auditKey] of auditMetrics) {
    const candidates = AUDIT_TO_METRIC_KEYS[auditKey];
    const found = latest.find((metric) => candidates.includes(metric.key));
    if (found) byKey[auditKey] = found;
  }
  return byKey;
}

/**
 * Single-column Search performance hero card on the Agent tab:
 * header with period and chart switch, keyword summary chips, unified 4-up KPI tab strip
 * directly attached to the area-line search metric (or keyword demand) chart, and optional run-diff footer.
 */
export function SeoSearchPerformance({
  model,
  auditReport,
  traffic,
  periodId,
  planDiff,
}: {
  model: SeoWorkspaceModel;
  auditReport: AuditSearchConsoleEvidence | undefined;
  traffic: ReturnType<typeof seoSearchTraffic>;
  periodId: string;
  planDiff: ReactNode;
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const searchId = useId();
  const syncedSeries = seoSyncedSearchSeries(model);
  const selectableKeys = new Set<AuditMetricKey>(
    Object.keys(syncedSeries) as AuditMetricKey[],
  );
  const [pickedMetric, setPickedMetric] = useState<AuditMetricKey>("clicks");
  const [showLowVolumeCtr, setShowLowVolumeCtr] = useState(false);
  const activeMetricKey: AuditMetricKey | null = syncedSeries[pickedMetric]
    ? pickedMetric
    : syncedSeries.clicks
      ? "clicks"
      : ((Object.keys(syncedSeries)[0] as AuditMetricKey | undefined) ?? null);
  const activeSeries = activeMetricKey
    ? syncedSeries[activeMetricKey]
    : undefined;
  const demand = seoKeywordDemand(model.data, DEMAND_ROWS);
  const activeMetricLabelKey =
    auditMetrics.find(([key]) => key === activeMetricKey)?.[1] ?? "clicks";
  const hasGraphic = Boolean(activeSeries || demand.rows.length);
  const showingTrend = Boolean(activeSeries);

  const isoDay = (value: Date | string) =>
    new Date(value).toISOString().slice(0, 10);
  const auditWindow = auditReport
    ? { from: isoDay(auditReport.from), to: isoDay(auditReport.to) }
    : null;
  const searchThrough = auditWindow
    ? null
    : (traffic?.period.to ??
      seoReportedPeriod(
        latestSeoMeasurements(model.data.metrics).filter(
          (metric) =>
            metric.source === "search_console" &&
            metric.key === "clicks" &&
            metric.coverage !== "unavailable",
        ),
      )?.to ??
      (activeSeries ? seoReportedPeriod([activeSeries])?.to : null) ??
      null);
  const dataEnd = auditWindow?.to ?? searchThrough;
  const day = (value: string) =>
    format.dateTime(new Date(`${value}T12:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  const dateRangeLabel = (from: string, to: string) =>
    format.dateTimeRange(
      new Date(`${from}T12:00:00Z`),
      new Date(`${to}T12:00:00Z`),
      { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" },
    );
  const seriesPeriod = activeSeries ? seoReportedPeriod([activeSeries]) : null;
  const lastSeriesDay = seriesPeriod?.to ?? null;
  const kpiPeriodLabel = auditWindow
    ? t("agent.periodWithDays", {
        range: dateRangeLabel(auditWindow.from, auditWindow.to),
        days: Math.max(1, seoWindowDays(auditWindow)),
      })
    : undefined;
  const dailyRangeLabel = seriesPeriod
    ? t("agent.dailyRangeWithDays", {
        range: dateRangeLabel(seriesPeriod.from, seriesPeriod.to),
        days: Math.max(1, seoWindowDays(seriesPeriod)),
      })
    : null;

  const seriesDateNote =
    showingTrend &&
    (dailyRangeLabel || (lastSeriesDay && lastSeriesDay !== searchThrough)) ? (
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {dailyRangeLabel ? (
          <span
            data-testid="seo-chart-period-label"
            className="bg-senary border-border text-2xs inline-flex items-center rounded-full border px-2 py-0.5 font-medium tabular-nums"
          >
            {dailyRangeLabel}
          </span>
        ) : lastSeriesDay && lastSeriesDay !== searchThrough ? (
          <span>{t("agent.searchThrough", { day: day(lastSeriesDay) })}</span>
        ) : null}
      </div>
    ) : null;

  // Build lightweight per-day volume lookups (plain objects, no Map cache) for low-volume CTR guardrails.
  const impressionsByDate: Record<string, number> = {};
  for (const point of syncedSeries.impressions?.points ?? []) {
    if (point.value !== null) impressionsByDate[point.date] = point.value;
  }
  const clicksByDate: Record<string, number> = {};
  for (const point of syncedSeries.clicks?.points ?? []) {
    if (point.value !== null) clicksByDate[point.date] = point.value;
  }

  let ctrLowVolumeCount = 0;
  let ctrNormalVolumeCount = 0;
  const ctrMeasuredDates: Record<string, true> = {};
  if (activeMetricKey === "ctr" && activeSeries) {
    for (const point of activeSeries.points) {
      if (point.value === null) continue;
      ctrMeasuredDates[point.date] = true;
      const impressions = impressionsByDate[point.date];
      if (impressions === undefined || impressions <= 0) continue;
      if (impressions < LOW_VOLUME_MIN_IMPRESSIONS) ctrLowVolumeCount += 1;
      else ctrNormalVolumeCount += 1;
    }
  }
  const canFilterLowVolumeCtr =
    activeMetricKey === "ctr" &&
    ctrLowVolumeCount > 0 &&
    ctrNormalVolumeCount >= 2;
  const ctrHiddenDates: Record<string, true> = {};
  const plottedPoints =
    activeSeries && canFilterLowVolumeCtr && !showLowVolumeCtr
      ? activeSeries.points.map((point) => {
          const impressions = impressionsByDate[point.date];
          if (
            point.value !== null &&
            impressions !== undefined &&
            impressions > 0 &&
            impressions < LOW_VOLUME_MIN_IMPRESSIONS
          ) {
            ctrHiddenDates[point.date] = true;
            return { ...point, value: null };
          }
          return point;
        })
      : (activeSeries?.points ?? []);

  const formatCtrUnavailable =
    canFilterLowVolumeCtr && !showLowVolumeCtr
      ? (date: string) =>
          ctrHiddenDates[date] ? t("agent.ctrHiddenLowVolume") : t("none")
      : undefined;

  const positionMeasuredDates: Record<string, true> = {};
  if (activeMetricKey === "averagePosition" && activeSeries) {
    for (const point of activeSeries.points) {
      if (point.value !== null) positionMeasuredDates[point.date] = true;
    }
  }

  const formatPointDetail =
    activeMetricKey === "ctr"
      ? (date: string) => {
          if (!ctrMeasuredDates[date]) return null;
          const impressions = impressionsByDate[date];
          const clicks = clicksByDate[date];
          if (
            impressions === undefined ||
            clicks === undefined ||
            impressions <= 0
          ) {
            return null;
          }
          const base = t("agent.ctrPointRatio", {
            clicks: format.number(clicks),
            impressions: format.number(impressions),
          });
          return impressions < LOW_VOLUME_MIN_IMPRESSIONS &&
            !ctrHiddenDates[date]
            ? t("agent.ctrPointLowVolume", { ratio: base })
            : base;
        }
      : activeMetricKey === "averagePosition"
        ? (date: string) => {
            if (!positionMeasuredDates[date]) return null;
            const impressions = impressionsByDate[date];
            if (impressions === undefined || impressions <= 0) return null;
            const count = format.number(impressions);
            return impressions < LOW_VOLUME_MIN_IMPRESSIONS
              ? t("agent.positionPointLowVolume", { impressions: count })
              : t("agent.positionPointImpressions", { impressions: count });
          }
        : undefined;

  const { keywords: rankedSummary } = seoSummary(model.data);
  const positionFootnote =
    activeMetricKey === "averagePosition" ? (
      <div
        data-testid="seo-position-rankings-note"
        className="flex flex-wrap items-center justify-between gap-2 pt-0.5"
      >
        <span>{t("agent.positionRankingsPrompt")}</span>
        <button
          type="button"
          data-testid="seo-position-open-rankings"
          onClick={() => {
            model.setKeywordSearch("");
            void model.setFilters({
              tab: "rankings",
              rankings: "keywords",
              keywordStatus: rankedSummary?.found ? "ranked" : "all",
            });
          }}
          className="text-foreground hover:bg-accent border-border focus-visible:ring-ring inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2"
        >
          {rankedSummary?.found
            ? t("agent.positionOpenRanked", { count: rankedSummary.found })
            : t("agent.positionOpenRankings")}
          <ChevronRight
            aria-hidden
            className="text-muted-foreground size-3 shrink-0"
          />
        </button>
      </div>
    ) : null;

  const ctrFootnote =
    activeMetricKey === "ctr" && ctrLowVolumeCount > 0 ? (
      <div
        data-testid="seo-ctr-low-volume-note"
        className="flex flex-wrap items-center justify-between gap-2 pt-0.5"
      >
        <span>
          {canFilterLowVolumeCtr
            ? showLowVolumeCtr
              ? t("agent.ctrLowVolumeShowing", {
                  count: ctrLowVolumeCount,
                  min: LOW_VOLUME_MIN_IMPRESSIONS,
                })
              : t("agent.ctrLowVolumeHidden", {
                  count: ctrLowVolumeCount,
                  min: LOW_VOLUME_MIN_IMPRESSIONS,
                })
            : t("agent.ctrLowVolumeWarning", {
                min: LOW_VOLUME_MIN_IMPRESSIONS,
              })}
        </span>
        {canFilterLowVolumeCtr ? (
          <button
            type="button"
            data-testid="seo-ctr-low-volume-toggle"
            aria-pressed={showLowVolumeCtr}
            onClick={() => setShowLowVolumeCtr((current) => !current)}
            className="text-foreground hover:bg-accent border-border focus-visible:ring-ring inline-flex cursor-pointer items-center rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2"
          >
            {showLowVolumeCtr
              ? t("agent.ctrHideLowVolume")
              : t("agent.ctrShowAllDays")}
          </button>
        ) : null}
      </div>
    ) : null;

  const formatMetricValue = (value: number, unit: ProjectSeoMetric["unit"]) =>
    unit === "ratio"
      ? format.number(value, { style: "percent", maximumFractionDigits: 1 })
      : format.number(value, {
          minimumFractionDigits: unit === "position" ? 1 : 0,
          maximumFractionDigits: unit === "count" ? 0 : 1,
        });

  const activeSeriesLabel = t(`metrics.${activeMetricLabelKey}`);
  const showSeriesHeading = Boolean(
    showingTrend && activeSeries && !auditReport?.propertyTotals,
  );
  // Highlight site changes and completed/verified actions on the hero chart rather than raw audit runs,
  // which already have their own Checks timeline directly above.
  const actionChartMarkers = activeSeries
    ? seoChartMarkers(model.data, activeSeries.timeZone).filter(
        (marker) => marker.kind !== "audit",
      )
    : [];
  const activeCountDays =
    activeSeries?.unit === "count"
      ? activeSeries.points.filter((point) => (point.value ?? 0) > 0).length
      : 0;
  const chartVariant =
    activeSeries?.unit === "count" &&
    activeCountDays <= SPARSE_COUNT_MAX_ACTIVE_DAYS
      ? "default"
      : "area";

  const plotContent = hasGraphic ? (
    <div className="min-w-0 space-y-2.5">
      {showSeriesHeading || seriesDateNote ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-4 gap-y-1",
            showSeriesHeading && "justify-between",
          )}
        >
          {showSeriesHeading ? (
            <p aria-hidden className="text-foreground text-xs font-medium">
              {activeSeriesLabel}
            </p>
          ) : null}
          {seriesDateNote}
        </div>
      ) : null}
      <div
        key={`${showingTrend ? "trend" : "demand"}:${activeMetricKey ?? "none"}`}
        className="content-in min-w-0"
      >
        {showingTrend && activeSeries ? (
          <SeoTrendChart
            key={activeSeries.id}
            series={activeSeries}
            label={activeSeriesLabel}
            points={plottedPoints}
            unit={activeSeries.unit}
            unavailable={t("none")}
            formatUnavailable={formatCtrUnavailable}
            formatValue={(value) => formatMetricValue(value, activeSeries.unit)}
            formatPointDetail={formatPointDetail}
            positionNote={
              activeMetricKey === "averagePosition"
                ? t("agent.positionExplainer", {
                    min: LOW_VOLUME_MIN_IMPRESSIONS,
                  })
                : undefined
            }
            footnote={ctrFootnote ?? positionFootnote}
            markers={actionChartMarkers}
            compact
            variant={chartVariant}
            groupPendingMarkers
            interactiveUpdates
            hideUpdatesAsOf
          />
        ) : (
          <SeoDemandChart
            demand={demand}
            compact
            onOpenKeyword={(keyword) => {
              // The Rankings tab opens filtered to the keyword.
              model.setKeywordSearch(keyword);
              void model.setFilters({ tab: "rankings", rankings: "keywords" });
            }}
          />
        )}
      </div>
    </div>
  ) : null;

  return (
    <section
      aria-labelledby={searchId}
      className={cn(HOLDER_ITEM_CLASS, "content-rise min-w-0 p-4 sm:p-5")}
    >
      <div
        data-testid={hasGraphic ? "seo-agent-graphics" : undefined}
        className="min-w-0 space-y-4"
      >
        {/* Row 1: Title + period subtitle on the left, keyword summary chips on the right. */}
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2.5">
          <div className="min-w-0 space-y-0.5">
            <h3
              id={searchId}
              className="text-foreground text-sm font-semibold tracking-tight"
            >
              {t("agent.searchPerformance")}
            </h3>
            {dataEnd ? (
              <p className="text-muted-foreground text-xs break-words">
                {auditWindow
                  ? t("agent.searchWindow", {
                      from: day(auditWindow.from),
                      to: day(auditWindow.to),
                    })
                  : t("agent.searchThrough", {
                      day: day(searchThrough ?? ""),
                    })}
              </p>
            ) : null}
          </div>
          <SeoAgentFigures
            model={model}
            traffic={traffic}
            periodId={periodId}
            trafficLead={false}
          />
        </div>

        {/* Row 2: Unified Search Console KPI tab bar directly attached to the active chart plot. */}
        {auditReport?.propertyTotals ? (
          <SeoPropertyPerformance
            evidence={auditReport}
            tray
            activeKey={showingTrend ? activeMetricKey : null}
            selectableKeys={selectableKeys}
            selectHint={t("agent.selectMetricHint")}
            periodLabel={kpiPeriodLabel}
            onSelectKey={setPickedMetric}
          >
            {plotContent}
          </SeoPropertyPerformance>
        ) : plotContent ? (
          <div className="border-border min-w-0 border-t pt-3">
            {plotContent}
          </div>
        ) : null}

        {/* Row 3: Optional comparison with the prior check. */}
        {planDiff ? (
          <div className="border-border min-w-0 border-t pt-3">{planDiff}</div>
        ) : null}
      </div>
    </section>
  );
}
