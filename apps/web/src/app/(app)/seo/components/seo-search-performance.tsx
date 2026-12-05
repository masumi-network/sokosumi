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
import {
  SeoAgentChartSwitch,
  useSeoAgentChartState,
} from "./seo-agent-graphics";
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
import { SeoTrendChart } from "./seo-trend-chart";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type AuditSearchConsoleEvidence = NonNullable<
  ProjectSeoWorkspace["auditSearchConsole"]
>[number];

/** Synced Search Console series that have >1 measured day, keyed by audit propertyTotals metric key. */
function seoSyncedSearchSeries(
  model: Pick<SeoWorkspaceModel, "data">,
): Partial<Record<AuditMetricKey, ProjectSeoMetric>> {
  const latest = latestSeoMeasurements(model.data.metrics).filter(
    (metric) =>
      metric.source === "search_console" &&
      metric.coverage !== "unavailable" &&
      metric.points.filter((point) => point.value !== null).length > 1,
  );
  const byKey: Partial<Record<AuditMetricKey, ProjectSeoMetric>> = {};
  for (const [auditKey, metricKey] of auditMetrics) {
    const found = latest.find((metric) => metric.key === metricKey);
    if (found) byKey[auditKey] = found;
  }
  return byKey;
}

/**
 * Single-column Search performance hero card on the Agent tab:
 * header with period and chart switch, interactive 4-up recessed KPI tray with keyword pills,
 * full-width area-line search metric (or keyword demand) chart, and optional run-diff footer.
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
  const { demand, both, shown, setPicked } = useSeoAgentChartState(
    model,
    activeSeries,
  );
  const activeMetricLabelKey =
    auditMetrics.find(([key]) => key === activeMetricKey)?.[1] ?? "clicks";
  const hasGraphic = Boolean(activeSeries || demand.rows.length);
  const showingTrend = Boolean(activeSeries && shown === "clicks");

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
    showingTrend &&
      activeSeries &&
      (!both || (activeMetricKey && activeMetricKey !== "clicks")),
  );

  return (
    <section
      aria-labelledby={searchId}
      className={cn(HOLDER_ITEM_CLASS, "content-rise min-w-0 p-4 sm:p-5")}
    >
      <div
        data-testid={hasGraphic ? "seo-agent-graphics" : undefined}
        className="min-w-0 space-y-4"
      >
        {/* Row 1: Title + concise period subtitle on the left, chart switch on the right. */}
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
          {both ? (
            <div className="min-w-0 max-w-full">
              <SeoAgentChartSwitch shown={shown} onChange={setPicked} compact />
            </div>
          ) : null}
        </div>

        {/* Row 2: Interactive 4-up recessed KPI tray + keyword summary chips. */}
        {auditReport?.propertyTotals ? (
          <SeoPropertyPerformance
            evidence={auditReport}
            tray
            activeKey={showingTrend ? activeMetricKey : null}
            selectableKeys={selectableKeys}
            selectHint={t("agent.selectMetricHint")}
            onSelectKey={(key) => {
              setPickedMetric(key);
              if (both && shown !== "clicks") setPicked("clicks");
            }}
          />
        ) : null}
        <SeoAgentFigures
          model={model}
          traffic={traffic}
          periodId={periodId}
          trafficLead={false}
        />

        {/* Row 3: Full-width single-column plot. */}
        {hasGraphic ? (
          <div className="border-border min-w-0 space-y-2 border-t pt-3">
            {showSeriesHeading || seriesDateNote ? (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                {showSeriesHeading ? (
                  <p
                    aria-hidden
                    className="text-foreground text-xs font-medium"
                  >
                    {activeSeriesLabel}
                  </p>
                ) : (
                  <span />
                )}
                {seriesDateNote}
              </div>
            ) : null}
            <div
              key={`${shown}:${activeMetricKey ?? "none"}`}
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
                  formatValue={(value) =>
                    formatMetricValue(value, activeSeries.unit)
                  }
                  markers={seoChartMarkers(model.data, activeSeries.timeZone)}
                  compact
                  variant="area"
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
        ) : null}

        {/* Row 4: Optional comparison with the prior check. */}
        {planDiff ? (
          <div className="border-border min-w-0 border-t pt-3">{planDiff}</div>
        ) : null}
      </div>
    </section>
  );
}
