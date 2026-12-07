"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  ArrowUpDown,
  Eye,
  type LucideIcon,
  MousePointerClick,
  Percent,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";

import { cn } from "@/lib/utils";

type Evidence = NonNullable<ProjectSeoWorkspace["auditSearchConsole"]>[number];
export const auditMetrics = [
  ["clicks", "clicks"],
  ["impressions", "impressions"],
  ["ctr", "ctr"],
  ["averagePosition", "average_position"],
] as const;

export type AuditMetricKey = (typeof auditMetrics)[number][0];

const METRIC_ICON: Record<AuditMetricKey, LucideIcon> = {
  clicks: MousePointerClick,
  impressions: Eye,
  ctr: Percent,
  averagePosition: ArrowUpDown,
};

export function useAuditMetricFormat() {
  const report = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  const period = (value: Pick<Evidence, "from" | "to">) =>
    report("reportFiles.period", {
      from: new Date(value.from).toISOString().slice(0, 10),
      to: new Date(value.to).toISOString().slice(0, 10),
    });
  const number = (value: number | null, key: string) =>
    value === null
      ? report("coverageStatus.unavailable")
      : format.number(
          value,
          key === "ctr"
            ? { style: "percent", maximumFractionDigits: 1 }
            : { maximumFractionDigits: 1 },
        );
  return { period, number };
}

export function SeoPropertyPerformance({
  evidence,
  compact = false,
  dense = false,
  tray = false,
  activeKey = null,
  selectableKeys,
  onSelectKey,
  selectHint,
  periodLabel,
  children,
}: {
  evidence: Evidence;
  /** Under a line that already names the window: no period of its own, and the figures in one tight row. */
  compact?: boolean;
  /** Beside an inline chart: keeps the four figures in a tight 2×2 grid on wide screens. */
  dense?: boolean;
  /** Segmented 4-up KPI tab strip used in the 1-column Search performance hero. */
  tray?: boolean;
  /** Metric currently plotted below the tab strip, elevated as the selected tab. */
  activeKey?: AuditMetricKey | null;
  /** Metrics that have a synced daily series and can be clicked to switch the plot. */
  selectableKeys?: ReadonlySet<AuditMetricKey>;
  /** Called when the user clicks a selectable KPI tab to plot that metric. */
  onSelectKey?: (key: AuditMetricKey) => void;
  /** Subtle helper text shown beside the heading when multiple KPI tabs can switch the plot. */
  selectHint?: string;
  /** Clear timeframe pill (e.g. "Sep 5 – Dec 3, 2026 · 90 days") naming the window covered by the KPI totals. */
  periodLabel?: string;
  /** Optional chart content rendered seamlessly below the KPI tab strip inside one shared frame. */
  children?: ReactNode;
}) {
  const report = useSeoResultTranslations("App.Seo");
  const { period, number } = useAuditMetricFormat();
  const headingId = useId();
  const { propertyTotals } = evidence;
  if (!propertyTotals) return null;
  if (tray) {
    const hasSelectable = Boolean(selectableKeys && selectableKeys.size > 0);
    const canSwitch = Boolean(
      onSelectKey && selectableKeys && selectableKeys.size > 1,
    );
    // When multiple metrics are clickable tabs, keep non-plottable summary totals out of the tab bar
    // so every tab in the strip is genuinely interactive.
    const tabMetrics = canSwitch
      ? auditMetrics.filter(([key]) => selectableKeys?.has(key))
      : auditMetrics;
    const summaryOnlyMetrics = canSwitch
      ? auditMetrics.filter(([key]) => !selectableKeys?.has(key))
      : [];
    const tabGridCols =
      tabMetrics.length === 2
        ? "sm:grid-cols-2"
        : tabMetrics.length === 3
          ? "md:grid-cols-3"
          : "md:grid-cols-4";
    return (
      <section aria-labelledby={headingId} className="min-w-0 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4
              id={headingId}
              lang="en"
              className="text-muted-foreground text-xs font-medium"
            >
              {report("reportFiles.propertyPerformance")}
            </h4>
            {periodLabel ? (
              <span
                data-testid="seo-kpi-period-pill"
                className="bg-senary border-border text-muted-foreground text-2xs inline-flex items-center rounded-full border px-2 py-0.5 font-medium tabular-nums"
              >
                {periodLabel}
              </span>
            ) : null}
          </div>
          {canSwitch && selectHint ? (
            <p className="text-muted-foreground text-xs">{selectHint}</p>
          ) : null}
        </div>
        <div className="border-border bg-background overflow-hidden rounded-xl border">
          <div
            lang="en"
            className={cn(
              "bg-card-background p-1.5",
              (summaryOnlyMetrics.length > 0 || children) &&
                "border-border border-b",
            )}
          >
            <div
              className={cn(
                "grid min-w-0 grid-cols-1 gap-1.5 min-[360px]:grid-cols-2",
                tabGridCols,
              )}
            >
              {tabMetrics.map(([key, label]) => {
                const active = activeKey === key;
                const interactive = Boolean(
                  onSelectKey &&
                    selectableKeys?.has(key) &&
                    (canSwitch || !active),
                );
                const MetricIcon = METRIC_ICON[key];
                const tileClass = cn(
                  "group relative min-w-0 overflow-hidden rounded-lg border px-3.5 py-2.5 text-left transition-colors",
                  active
                    ? "bg-background border-control-border shadow-xs"
                    : interactive
                      ? "hover:bg-background hover:border-border border-transparent bg-transparent"
                      : hasSelectable
                        ? "border-transparent bg-transparent"
                        : "bg-background border-border",
                  interactive &&
                    "focus-visible:ring-ring cursor-pointer outline-none focus-visible:ring-2",
                );
                const content = (
                  <>
                    {active ? (
                      <span
                        aria-hidden
                        className="bg-foreground absolute inset-x-0 top-0 h-0.5"
                      />
                    ) : null}
                    <span className="flex min-w-0 items-center gap-1.5">
                      <MetricIcon
                        aria-hidden
                        className={cn(
                          "size-3.5 shrink-0 transition-colors",
                          active
                            ? "text-foreground"
                            : interactive
                              ? "text-muted-foreground group-hover:text-foreground"
                              : "text-muted-foreground",
                        )}
                      />
                      <span
                        className={cn(
                          "min-w-0 text-xs leading-tight break-words transition-colors",
                          active
                            ? "text-foreground font-semibold"
                            : interactive
                              ? "text-muted-foreground group-hover:text-foreground font-medium"
                              : "text-muted-foreground",
                        )}
                      >
                        {report(`metrics.${label}`)}
                      </span>
                    </span>
                    <span className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span
                        className={cn(
                          "text-lg font-semibold tracking-tight tabular-nums sm:text-xl",
                          active || interactive || !hasSelectable
                            ? "text-foreground"
                            : "text-muted-foreground",
                        )}
                      >
                        {number(propertyTotals[key], key)}
                      </span>
                      {key === "averagePosition" ? (
                        <span className="text-muted-foreground text-2xs leading-tight font-normal">
                          {report("metrics.average_position_hint")}
                        </span>
                      ) : null}
                    </span>
                  </>
                );
                const tileTitle =
                  key === "averagePosition"
                    ? report("metrics.average_position_tooltip")
                    : undefined;
                return interactive ? (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    title={tileTitle}
                    data-active={active ? "true" : undefined}
                    data-testid={`seo-kpi-tile-${key}`}
                    className={tileClass}
                    onClick={() => onSelectKey?.(key)}
                  >
                    {content}
                  </button>
                ) : (
                  <div
                    key={key}
                    title={tileTitle}
                    data-active={active ? "true" : undefined}
                    data-testid={`seo-kpi-tile-${key}`}
                    className={tileClass}
                  >
                    {content}
                  </div>
                );
              })}
            </div>
          </div>
          {summaryOnlyMetrics.length > 0 ? (
            <div
              lang="en"
              className={cn(
                "bg-senary flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2 text-xs",
                children && "border-border border-b",
              )}
            >
              {summaryOnlyMetrics.map(([key, label]) => {
                const MetricIcon = METRIC_ICON[key];
                return (
                  <div
                    key={key}
                    title={
                      key === "averagePosition"
                        ? report("metrics.average_position_tooltip")
                        : undefined
                    }
                    data-testid={`seo-kpi-tile-${key}`}
                    className="inline-flex items-center gap-1.5"
                  >
                    <MetricIcon
                      aria-hidden
                      className="text-muted-foreground size-3.5 shrink-0"
                    />
                    <span className="text-muted-foreground">
                      {report(`metrics.${label}`)}:
                    </span>
                    <span className="text-foreground font-semibold tabular-nums">
                      {number(propertyTotals[key], key)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
          {children ? (
            <div className="min-w-0 p-4 sm:p-5">{children}</div>
          ) : null}
        </div>
      </section>
    );
  }
  return (
    <section
      aria-labelledby={headingId}
      lang="en"
      className={dense ? "space-y-1.5" : "space-y-2"}
    >
      <h4
        id={headingId}
        className={
          dense ? "text-muted-foreground text-xs font-medium" : "font-medium"
        }
      >
        {report("reportFiles.propertyPerformance")}
      </h4>
      {compact ? null : (
        <p className="text-muted-foreground">{period(evidence)}</p>
      )}
      <dl
        className={
          dense
            ? "grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-4 lg:grid-cols-2"
            : compact
              ? "grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4"
              : "grid grid-cols-2 gap-3"
        }
      >
        {auditMetrics.map(([key, label]) => (
          <div key={key}>
            <dt
              className={
                dense
                  ? "text-muted-foreground text-xs"
                  : "text-muted-foreground"
              }
            >
              {report(`metrics.${label}`)}
            </dt>
            <dd
              className={`tabular-nums font-semibold ${dense ? "text-base" : compact ? "text-base sm:text-lg" : "text-lg"}`}
            >
              {number(propertyTotals[key], key)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
