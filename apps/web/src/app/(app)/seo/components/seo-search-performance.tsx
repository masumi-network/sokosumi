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
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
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
 * Compact 1-card Search overview on the Agent tab:
 * header with period pill and Traffic CTA, keyword summary chips, 4-up KPI strip
 * linking directly to Traffic trends, and optional run-diff footer.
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
    ? t("agent.periodWithDays", {
        range: format.dateTimeRange(
          new Date(`${periodWindow.from}T12:00:00Z`),
          new Date(`${periodWindow.to}T12:00:00Z`),
          { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" },
        ),
        days: Math.max(1, seoWindowDays(periodWindow)),
      })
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
      className={cn(HOLDER_ITEM_CLASS, "content-rise min-w-0 p-4")}
    >
      <div className="min-w-0 space-y-3">
        {/* Row 1: Title + period pill on the left, Traffic navigation CTA on the right. */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3
              id={searchId}
              className="text-foreground text-sm font-semibold tracking-tight"
            >
              {t("agent.searchOverview")}
            </h3>
            {periodLabel ? (
              <span
                data-testid="seo-kpi-period-pill"
                className="bg-senary border-border text-muted-foreground text-2xs inline-flex items-center rounded-full border px-2 py-0.5 font-medium tabular-nums"
              >
                {periodLabel}
              </span>
            ) : null}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="seo-open-traffic"
            onClick={openTraffic}
          >
            {t("agent.openTraffic")}
            <ArrowRight aria-hidden className="size-3.5 shrink-0" />
          </Button>
        </div>

        {/* Row 2: Keyword summary chips. */}
        <SeoAgentFigures
          model={model}
          traffic={traffic}
          periodId={periodId}
          trafficLead={false}
        />

        {/* Row 3: Compact 4-up KPI summary strip; each tile opens Traffic trends. */}
        {kpiTotals ? (
          <div
            data-testid="seo-kpi-strip"
            className="border-border bg-card-background grid min-w-0 grid-cols-2 gap-1.5 rounded-xl border p-1.5 sm:grid-cols-4"
          >
            {auditMetrics.map(([key, label]) => {
              const MetricIcon = METRIC_ICON[key];
              return (
                <SeoTooltip key={key} content={t(METRIC_TOOLTIP_KEY[key])}>
                  <button
                    type="button"
                    data-testid={`seo-kpi-tile-${key}`}
                    onClick={openTraffic}
                    className="bg-background border-border hover:bg-quinary focus-visible:ring-ring group min-w-0 cursor-pointer rounded-lg border px-3 py-2 text-left transition-colors outline-none focus-visible:ring-2"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <MetricIcon
                        aria-hidden
                        className="text-muted-foreground group-hover:text-foreground size-3.5 shrink-0 transition-colors"
                      />
                      <span className="text-muted-foreground group-hover:text-foreground min-w-0 truncate text-xs font-medium transition-colors">
                        {t(`metrics.${label}`)}
                      </span>
                    </span>
                    <span className="text-foreground mt-0.5 block text-base font-semibold tracking-tight tabular-nums sm:text-lg">
                      {formatKpiValue(kpiTotals[key], key)}
                    </span>
                  </button>
                </SeoTooltip>
              );
            })}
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
