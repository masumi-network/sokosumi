"use client";

import type {
  ProjectSeoMetric,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { GOOGLE_EVENTS_AS_OF } from "@sokosumi/utils";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoAgentFigures } from "./seo-agent-figures";
import { SeoDemandChart } from "./seo-demand-chart";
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
import { seoKeywordDemand } from "./seo-summary-model";
import { SeoTrendChart } from "./seo-trend-chart";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const DEMAND_ROWS = 5;
/** Sparse count series (e.g. a handful of click days over 90 days) render cleaner as discrete bars than triangle spikes. */
const SPARSE_COUNT_MAX_ACTIVE_DAYS = 10;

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
  const lastSeriesDay = activeSeries
    ? seoReportedPeriod([activeSeries])?.to
    : null;
  const trendChartShowsUpdatesAsOf = Boolean(
    showingTrend &&
      activeSeries &&
      (activeSeries.points.at(-1)?.date ?? "") > GOOGLE_EVENTS_AS_OF,
  );
  // Only show the updates-as-of note in the header when the trend chart is not already showing it in its legend.
  const headerUpdatesAsOf =
    !trendChartShowsUpdatesAsOf && dataEnd && dataEnd > GOOGLE_EVENTS_AS_OF
      ? GOOGLE_EVENTS_AS_OF
      : null;

  const seriesDateNote =
    showingTrend && lastSeriesDay && lastSeriesDay !== searchThrough ? (
      <p className="text-muted-foreground text-xs">
        {t("agent.searchThrough", { day: day(lastSeriesDay) })}
      </p>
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
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          {showSeriesHeading ? (
            <p aria-hidden className="text-foreground text-xs font-medium">
              {activeSeriesLabel}
            </p>
          ) : (
            <span />
          )}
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
            points={activeSeries.points}
            unit={activeSeries.unit}
            unavailable={t("none")}
            formatValue={(value) => formatMetricValue(value, activeSeries.unit)}
            markers={actionChartMarkers}
            compact
            variant={chartVariant}
            groupPendingMarkers
            interactiveUpdates
            hideUpdatesAsOf={Boolean(headerUpdatesAsOf)}
          />
        ) : (
          <SeoDemandChart
            demand={demand}
            compact
            onOpenKeyword={(keyword) => {
              // The Rankings tab opens filtered to the keyword.
              model.setKeywordSearch(keyword);
              void model.setFilters({ tab: "rankings" });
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
                {headerUpdatesAsOf
                  ? ` · ${t("overview.googleUpdatesAsOf", {
                      day: day(headerUpdatesAsOf),
                    })}`
                  : ""}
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
