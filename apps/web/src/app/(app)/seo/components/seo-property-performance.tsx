"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useId } from "react";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";

import { SeoTooltip } from "./seo-tooltip";

type Evidence = NonNullable<ProjectSeoWorkspace["auditSearchConsole"]>[number];
export const auditMetrics = [
  ["clicks", "clicks"],
  ["impressions", "impressions"],
  ["ctr", "ctr"],
  ["averagePosition", "average_position"],
] as const;

export type AuditMetricKey = (typeof auditMetrics)[number][0];

const METRIC_TOOLTIP_KEY = {
  clicks: "tooltips.kpiClicks",
  impressions: "tooltips.kpiImpressions",
  ctr: "tooltips.kpiCtr",
  averagePosition: "metrics.average_position_tooltip",
} as const satisfies Record<AuditMetricKey, string>;

export function useAuditMetricFormat() {
  const report = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  const period = (value: Pick<Evidence, "from" | "to">) =>
    format.dateTimeRange(
      new Date(`${new Date(value.from).toISOString().slice(0, 10)}T12:00:00Z`),
      new Date(`${new Date(value.to).toISOString().slice(0, 10)}T12:00:00Z`),
      { dateStyle: "medium", timeZone: "UTC" },
    );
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

export function SeoPropertyPerformance({ evidence }: { evidence: Evidence }) {
  const report = useSeoResultTranslations("App.Seo");
  const ui = useTranslations("App.Seo");
  const { period, number } = useAuditMetricFormat();
  const headingId = useId();
  const { propertyTotals } = evidence;
  if (!propertyTotals) return null;
  return (
    <section aria-labelledby={headingId} lang="en" className="space-y-2">
      <h4 id={headingId} className="font-medium">
        {report("reportFiles.propertyPerformance")}
      </h4>
      <p className="text-muted-foreground">{period(evidence)}</p>
      <dl className="grid grid-cols-2 gap-3">
        {auditMetrics.map(([key, label]) => (
          <div key={key}>
            <SeoTooltip content={ui(METRIC_TOOLTIP_KEY[key])}>
              <dt className="text-muted-foreground w-fit">
                {report(`metrics.${label}`)}
              </dt>
            </SeoTooltip>
            <dd className="tabular-nums font-semibold text-lg">
              {number(propertyTotals[key], key)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
