"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";

type Evidence = NonNullable<ProjectSeoWorkspace["auditSearchConsole"]>[number];
export const auditMetrics = [
  ["clicks", "clicks"],
  ["impressions", "impressions"],
  ["ctr", "ctr"],
  ["averagePosition", "average_position"],
] as const;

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
}: {
  evidence: Evidence;
  /** Under a line that already names the window: no period of its own, and the figures in one tight row. */
  compact?: boolean;
  /** Beside an inline chart: keeps the four figures in a tight 2×2 grid on wide screens. */
  dense?: boolean;
}) {
  const report = useSeoResultTranslations("App.Seo");
  const { period, number } = useAuditMetricFormat();
  const { propertyTotals } = evidence;
  if (!propertyTotals) return null;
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
