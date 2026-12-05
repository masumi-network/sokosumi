"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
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
}: {
  evidence: Evidence;
  /** Under a line that already names the window: no period of its own, and the figures in one tight row. */
  compact?: boolean;
  /** Beside an inline chart: keeps the four figures in a tight 2×2 grid on wide screens. */
  dense?: boolean;
  /** Recessed 4-up KPI tray used in the 1-column Search performance hero. */
  tray?: boolean;
  /** Metric currently plotted below the tray, highlighted with a subtle surface step. */
  activeKey?: AuditMetricKey | null;
  /** Metrics that have a synced daily series and can be clicked to switch the plot. */
  selectableKeys?: ReadonlySet<AuditMetricKey>;
  /** Called when the user clicks a selectable KPI tile to plot that metric. */
  onSelectKey?: (key: AuditMetricKey) => void;
  /** Subtle helper text shown beside the heading when multiple KPI tiles can switch the plot. */
  selectHint?: string;
}) {
  const report = useSeoResultTranslations("App.Seo");
  const { period, number } = useAuditMetricFormat();
  const { propertyTotals } = evidence;
  if (!propertyTotals) return null;
  if (tray) {
    const canSwitch = Boolean(
      onSelectKey && selectableKeys && selectableKeys.size > 1,
    );
    return (
      <section className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <h4 lang="en" className="text-muted-foreground text-xs font-medium">
            {report("reportFiles.propertyPerformance")}
          </h4>
          {canSwitch && selectHint ? (
            <p className="text-muted-foreground text-xs">{selectHint}</p>
          ) : null}
        </div>
        <div
          lang="en"
          className="bg-card-background border-border rounded-lg border p-2"
        >
          <div className="grid min-w-0 grid-cols-1 gap-2 min-[360px]:grid-cols-2 sm:grid-cols-4">
            {auditMetrics.map(([key, label]) => {
              const active = activeKey === key;
              const interactive = Boolean(
                onSelectKey &&
                  selectableKeys?.has(key) &&
                  (canSwitch || !active),
              );
              const tileClass = cn(
                "min-w-0 rounded-md border px-3 py-2.5 text-left transition-colors",
                active
                  ? "bg-chart-5-quinary border-control-border"
                  : "bg-background border-border",
                interactive &&
                  "hover:border-control-border focus-visible:ring-ring cursor-pointer outline-none focus-visible:ring-2",
              );
              const content = (
                <>
                  <span className="flex items-center justify-between gap-1.5">
                    <span
                      className={cn(
                        "text-xs leading-tight break-words",
                        active && interactive
                          ? "text-foreground font-medium"
                          : "text-muted-foreground",
                      )}
                    >
                      {report(`metrics.${label}`)}
                    </span>
                    {active && interactive ? (
                      <span
                        aria-hidden
                        className="bg-foreground size-1.5 shrink-0 rounded-full"
                      />
                    ) : null}
                  </span>
                  <span className="text-foreground mt-1 block text-lg font-semibold tracking-tight tabular-nums sm:text-xl">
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
