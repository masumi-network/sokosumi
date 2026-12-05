"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { GOOGLE_EVENTS_AS_OF } from "@sokosumi/utils";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoAgentFigures } from "./seo-agent-figures";
import {
  SeoAgentChartSwitch,
  useSeoAgentChartState,
} from "./seo-agent-graphics";
import { SeoDemandChart } from "./seo-demand-chart";
import { SeoPropertyPerformance } from "./seo-property-performance";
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

/**
 * Single-column Search performance hero card on the Agent tab:
 * header with period and chart switch, 4-up recessed KPI tray with keyword pills,
 * full-width area-line clicks (or keyword demand) chart, and optional run-diff footer.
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
  const { clicks, demand, both, shown, setPicked } =
    useSeoAgentChartState(model);
  const hasGraphic = Boolean(clicks || demand.rows.length);
  const showingClicks = Boolean(clicks && shown === "clicks");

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
      null);
  const dataEnd = auditWindow?.to ?? searchThrough;
  const day = (value: string) =>
    format.dateTime(new Date(`${value}T12:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  const lastClickDay = clicks ? seoReportedPeriod([clicks])?.to : null;
  const clicksChartShowsUpdatesAsOf = Boolean(
    showingClicks &&
      clicks &&
      (clicks.points.at(-1)?.date ?? "") > GOOGLE_EVENTS_AS_OF,
  );
  // Only show the updates-as-of note in the header when the clicks chart is not already showing it in its legend.
  const headerUpdatesAsOf =
    !clicksChartShowsUpdatesAsOf && dataEnd && dataEnd > GOOGLE_EVENTS_AS_OF
      ? GOOGLE_EVENTS_AS_OF
      : null;
  const clickDateNote =
    showingClicks && lastClickDay && lastClickDay !== searchThrough ? (
      <p className="text-muted-foreground text-xs">
        {t("agent.searchThrough", { day: day(lastClickDay) })}
      </p>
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

        {/* Row 2: 4-up recessed KPI tray + keyword summary chips. */}
        {auditReport?.propertyTotals ? (
          <SeoPropertyPerformance
            evidence={auditReport}
            tray
            activeKey={showingClicks ? "clicks" : null}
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
            {(!both && clicks) || clickDateNote ? (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                {!both && clicks ? (
                  <p
                    aria-hidden
                    className="text-foreground text-xs font-medium"
                  >
                    {t("metrics.clicks")}
                  </p>
                ) : (
                  <span />
                )}
                {clickDateNote}
              </div>
            ) : null}
            <div key={shown} className="content-in min-w-0">
              {showingClicks && clicks ? (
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
                  variant="area"
                  groupPendingMarkers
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
