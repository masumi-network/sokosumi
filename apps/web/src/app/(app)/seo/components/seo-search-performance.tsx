"use client";

import type {
  ProjectSeoMetric,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import {
  ArrowRight,
  ArrowUpDown,
  Eye,
  type LucideIcon,
  MousePointerClick,
  Percent,
  Search,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { SeoAgentFigures } from "./seo-agent-figures";
import { seoWindowDays } from "./seo-performance-model";
import { type AuditMetricKey, auditMetrics } from "./seo-property-performance";
import {
  latestSeoMeasurements,
  seoMeasuredPeriod,
  seoReportedPeriod,
  type seoSearchTraffic,
} from "./seo-statistics-model";
import { SeoTooltip } from "./seo-tooltip";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const AUDIT_TO_METRIC_KEYS: Record<AuditMetricKey, readonly string[]> = {
  clicks: ["clicks"],
  impressions: ["impressions"],
  ctr: ["ctr"],
  // Core stores daily Search Console average position under key "position".
  averagePosition: ["position", "average_position"],
};

const METRIC_ICON: Record<AuditMetricKey, LucideIcon> = {
  clicks: MousePointerClick,
  impressions: Eye,
  ctr: Percent,
  averagePosition: ArrowUpDown,
};

const METRIC_TOOLTIP_KEY = {
  clicks: "tooltips.kpiClicks",
  impressions: "tooltips.kpiImpressions",
  ctr: "tooltips.kpiCtr",
  averagePosition: "metrics.average_position_tooltip",
} as const satisfies Record<AuditMetricKey, string>;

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

function resolveKpiTotals(
  auditReport: AuditSearchConsoleEvidence | undefined,
  syncedMetrics: ProjectSeoMetric[],
): Record<AuditMetricKey, number | null> | null {
  if (auditReport?.propertyTotals) {
    return {
      clicks: auditReport.propertyTotals.clicks,
      impressions: auditReport.propertyTotals.impressions,
      ctr: auditReport.propertyTotals.ctr,
      averagePosition: auditReport.propertyTotals.averagePosition,
    };
  }
  const totals: Record<AuditMetricKey, number | null> = {
    clicks: null,
    impressions: null,
    ctr: null,
    averagePosition: null,
  };
  let hasAny = false;
  for (const [auditKey] of auditMetrics) {
    const candidates = AUDIT_TO_METRIC_KEYS[auditKey];
    const found = syncedMetrics.find((metric) =>
      candidates.includes(metric.key),
    );
    if (found && found.value !== null) {
      totals[auditKey] = found.value;
      hasAny = true;
    }
  }
  return hasAny ? totals : null;
}

/**
 * Search overview as a plain section of the agent's plan bubble: what the figures cover and their window, the one
 * Traffic link, a 4-up KPI strip, keyword summary chips, and an optional run-diff footer. The plan's report picker
 * names the audit and its day, so this section names neither.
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

  const syncedMetrics = latestSeoMeasurements(model.data.metrics).filter(
    (metric) =>
      metric.source === "search_console" && metric.coverage !== "unavailable",
  );
  const kpiTotals = resolveKpiTotals(auditReport, syncedMetrics);

  const isoDay = (value: Date | string) =>
    new Date(value).toISOString().slice(0, 10);
  const periodWindow = auditReport
    ? { from: isoDay(auditReport.from), to: isoDay(auditReport.to) }
    : (traffic?.period ??
      seoMeasuredPeriod(syncedMetrics) ??
      seoReportedPeriod(syncedMetrics));
  const periodLabel = periodWindow
    ? t("agent.periodLast", {
        days: Math.max(1, seoWindowDays(periodWindow)),
        date: format.dateTime(new Date(`${periodWindow.to}T12:00:00Z`), {
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        }),
      })
    : null;
  // Where the figures come from: the whole property when the audit read it, or the synced pages in view. The
  // Traffic tab reads other days, so its figures differ.
  const sourceLabel = kpiTotals
    ? auditReport?.propertyTotals
      ? t("agent.kpiSourceAudit")
      : t("agent.kpiSourcePages")
    : null;

  const formatKpiValue = (value: number | null, key: AuditMetricKey) => {
    if (value === null) return t("none");
    if (key === "ctr") {
      return format.number(value, {
        style: "percent",
        maximumFractionDigits: 1,
      });
    }
    if (key === "averagePosition") {
      return format.number(value, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      });
    }
    return format.number(value, { maximumFractionDigits: 0 });
  };

  const openTraffic = () => {
    void model.setFilters({ tab: "traffic" });
  };

  return (
    <section
      aria-labelledby={searchId}
      data-testid="seo-plan-search"
      // The same plain section as the keyword demand below it: a rule above, no card inside the bubble.
      className="border-border min-w-0 space-y-4 border-t pt-7"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 space-y-1">
          <h4
            id={searchId}
            className="text-foreground flex items-center gap-2 text-sm font-semibold tracking-tight"
          >
            <Search
              aria-hidden
              className="text-muted-foreground size-4 shrink-0"
            />
            <span>{t("agent.searchOverview")}</span>
          </h4>
          {sourceLabel || periodLabel ? (
            <p className="text-muted-foreground text-xs leading-relaxed tabular-nums">
              {sourceLabel ? <span>{sourceLabel}</span> : null}
              {sourceLabel && periodLabel ? " · " : null}
              {periodLabel ? (
                <span data-testid="seo-kpi-period-pill">{periodLabel}</span>
              ) : null}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="seo-open-traffic"
          onClick={openTraffic}
          className="text-muted-foreground hover:text-foreground -me-1.5 h-7 gap-1 px-1.5 text-xs has-[>svg]:px-1.5 max-sm:-ms-1.5 max-sm:h-auto max-sm:min-h-11"
        >
          {t("agent.openTraffic")}
          <ArrowRight aria-hidden className="size-3.5 shrink-0" />
        </Button>
      </div>

      {/* A compact 4-up KPI summary strip. The tiles are figures, not links: "Open traffic trends" above is
          the one way to Traffic. A focusable label keeps each metric's explanation in reach of the keyboard. */}
      {kpiTotals ? (
        <div
          data-testid="seo-kpi-strip"
          // The figures stand on the bubble itself: no box around them, a rule between them on a wide screen.
          className="divide-border grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-0 sm:divide-x"
        >
          {auditMetrics.map(([key, label]) => {
            const MetricIcon = METRIC_ICON[key];
            return (
              <div
                key={key}
                data-testid={`seo-kpi-tile-${key}`}
                className="min-w-0 sm:px-3 sm:first:ps-0"
              >
                {/* On a phone the label wraps: a cut "Average posit..." says nothing. */}
                <span className="flex min-w-0 items-start gap-1.5 sm:items-center">
                  <MetricIcon
                    aria-hidden
                    className="text-muted-foreground size-3.5 shrink-0 max-sm:mt-px"
                  />
                  <SeoTooltip content={t(METRIC_TOOLTIP_KEY[key])}>
                    <span
                      // The tooltip opens on focus: the one keyboard way to the explanation, now the tile is no button.
                      tabIndex={0}
                      className="text-muted-foreground focus-visible:ring-ring min-w-0 cursor-default rounded-sm text-xs font-medium outline-none focus-visible:ring-2 sm:truncate"
                    >
                      {t(`metrics.${label}`)}
                    </span>
                  </SeoTooltip>
                </span>
                <span className="text-foreground mt-0.5 block text-base font-semibold tracking-tight tabular-nums sm:text-lg">
                  {formatKpiValue(kpiTotals[key], key)}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Keyword summary chips: each opens the tab that lists them. */}
      <SeoAgentFigures
        model={model}
        traffic={traffic}
        periodId={periodId}
        trafficLead={false}
      />

      {/* Optional comparison with the prior check. */}
      {planDiff ? (
        <div className="border-border min-w-0 border-t pt-3">{planDiff}</div>
      ) : null}
    </section>
  );
}
