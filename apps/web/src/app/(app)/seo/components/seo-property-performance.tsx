"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  ArrowUpDown,
  Eye,
  type LucideIcon,
  MousePointerClick,
  Percent,
} from "lucide-react";
import type { ReactNode } from "react";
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

const METRIC_ICON: Record<
  AuditMetricKey,
  { icon: LucideIcon; activeClass: string }
> = {
  clicks: { icon: MousePointerClick, activeClass: "text-status-info" },
  impressions: { icon: Eye, activeClass: "text-status-info" },
  ctr: { icon: Percent, activeClass: "text-status-success" },
  averagePosition: { icon: ArrowUpDown, activeClass: "text-status-warning" },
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
  /** Optional chart content rendered seamlessly below the KPI tab strip inside one shared frame. */
  children?: ReactNode;
}) {
  const report = useSeoResultTranslations("App.Seo");
  const { period, number } = useAuditMetricFormat();
  const { propertyTotals } = evidence;
  if (!propertyTotals) return null;
  if (tray) {
    const hasSelectable = Boolean(selectableKeys && selectableKeys.size > 0);
    const canSwitch = Boolean(
      onSelectKey && selectableKeys && selectableKeys.size > 1,
    );
    return (
      <section className="min-w-0 space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <h4 lang="en" className="text-muted-foreground text-xs font-medium">
            {report("reportFiles.propertyPerformance")}
          </h4>
          {canSwitch && selectHint ? (
            <p className="text-muted-foreground text-xs">{selectHint}</p>
          ) : null}
        </div>
        <div className="border-border bg-background overflow-hidden rounded-xl border">
          <div
            lang="en"
            className={cn(
              "bg-card-background p-1.5",
              children && "border-border border-b",
            )}
          >
            <div className="grid min-w-0 grid-cols-1 gap-1.5 min-[360px]:grid-cols-2 sm:grid-cols-4">
              {auditMetrics.map(([key, label]) => {
                const active = activeKey === key;
                const interactive = Boolean(
                  onSelectKey &&
                    selectableKeys?.has(key) &&
                    (canSwitch || !active),
                );
                const metricMeta = METRIC_ICON[key];
                const MetricIcon = metricMeta.icon;
                const tileClass = cn(
                  "group relative min-w-0 overflow-hidden rounded-lg border px-3.5 py-3 text-left transition-colors",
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
                    <span className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <MetricIcon
                          aria-hidden
                          className={cn(
                            "size-3.5 shrink-0 transition-colors",
                            active
                              ? metricMeta.activeClass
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
                      {active ? (
                        <span
                          aria-hidden
                          className="bg-semantic-success size-1.5 shrink-0 rounded-full"
                        />
                      ) : null}
                    </span>
                    <span
                      className={cn(
                        "mt-1.5 block text-lg font-semibold tracking-tight tabular-nums sm:text-xl",
                        active || interactive || !hasSelectable
                          ? "text-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      {number(propertyTotals[key], key)}
                    </span>
                  </>
                );
                return interactive ? (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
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
          {children ? (
            <div className="min-w-0 p-4 sm:p-5">{children}</div>
          ) : null}
        </div>
      </section>
    );
  }
  return (
    <section lang="en" className={dense ? "space-y-1.5" : "space-y-2"}>
      <h4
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
