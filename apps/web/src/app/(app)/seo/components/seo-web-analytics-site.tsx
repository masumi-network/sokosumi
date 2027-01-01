"use client";

import type {
  ProjectSeoWorkspace,
  SeoWebAnalyticsReport,
} from "@sokosumi/core-client";
import { RotateCw } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { SeoKeyProvider } from "@/lib/seo/connection-provider";
import { SeoPeriod } from "./seo-date";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { SeoFoldSummary } from "./seo-shared";
import { useSeoWebAnalytics } from "./use-seo-web-analytics";

const VISIBLE_ROWS = 5;
const METRICS = ["visitors", "visits", "pageviews"] as const;

/** The site choice of one connected source and the last numbers read from it. */
export function SeoWebAnalyticsSite({
  data,
  provider,
  version,
}: {
  data: ProjectSeoWorkspace;
  provider: SeoKeyProvider;
  version: string | undefined;
}) {
  const t = useTranslations("App.Seo");
  const id = useId();
  const { sites, saved, read, siteId, failure } = useSeoWebAnalytics(
    data,
    provider,
    { connected: true, version },
  );
  if (sites.isPending || saved.isPending)
    return (
      <div role="status" className="space-y-2">
        <p className="sr-only">{t("webAnalytics.sitesLoading")}</p>
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  const choices = sites.data?.sites ?? [];
  const lastSite = read.variables ?? saved.data?.report.siteId;
  return (
    <div className="space-y-3">
      {choices.length ? (
        <SeoField id={id} label={t("webAnalytics.site")}>
          <SeoSelect
            id={id}
            value={choices.some((site) => site.id === siteId) ? siteId : ""}
            onValueChange={(value) => {
              // Radix reports "" when the value it holds leaves its list.
              if (value && value !== siteId) read.mutate(value);
            }}
            placeholder={t("webAnalytics.chooseSite")}
            disabled={read.isPending}
            options={choices.map((site) => ({
              value: site.id,
              label: site.name,
            }))}
          />
        </SeoField>
      ) : sites.isSuccess ? (
        <p className="text-muted-foreground text-sm">
          {t("webAnalytics.noSites")}
        </p>
      ) : null}
      <p role="status" className="text-muted-foreground text-sm empty:sr-only">
        {read.isPending ? t("webAnalytics.reading") : null}
      </p>
      {failure && !read.isPending ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm">
            {t(
              failure === "refused"
                ? `webAnalytics.refused.${provider}`
                : "webAnalytics.failed",
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={sites.isFetching}
            onClick={() => {
              if (read.error && lastSite) read.mutate(lastSite);
              else void sites.refetch();
            }}
          >
            <RotateCw />
            {t("retry")}
          </Button>
        </div>
      ) : null}
      {saved.data && !read.isPending ? (
        <Report report={saved.data.report} />
      ) : null}
    </div>
  );
}

function Report({ report }: { report: SeoWebAnalyticsReport }) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const { totals } = report;
  const number = (value: number | null) =>
    value === null ? t("webAnalytics.notMeasured") : format.number(value);
  const lists = [
    {
      key: "pages" as const,
      rows: report.pages.map((page) => ({
        label: `${page.host ?? ""}${page.path}`,
        value: page.pageviews,
      })),
    },
    {
      key: "sources" as const,
      rows: report.sources.map((source) => ({
        label: source.source ?? t("webAnalytics.direct"),
        value: source.visitors ?? source.visits ?? source.pageviews,
      })),
    },
    {
      key: "events" as const,
      // Reports from before custom events have none.
      rows: (report.events ?? []).map((event) => ({
        label: event.name,
        value: event.count ?? event.visitors,
      })),
    },
  ].filter((list) => list.rows.length > 0);
  const funnels = (report.funnels ?? []).slice(0, VISIBLE_ROWS);
  return (
    <div className="space-y-2">
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        {METRICS.map((metric) => (
          <div key={metric}>
            <dt className="text-muted-foreground text-xs">
              {t(`webAnalytics.${metric}`)}
            </dt>
            <dd className="text-sm font-medium tabular-nums">
              {number(totals?.[metric] ?? null)}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground text-xs">
        <SeoPeriod from={report.from} to={report.to} />
        {report.sampled ? <> · {t("webAnalytics.sampled")}</> : null}
      </p>
      {lists.length || funnels.length ? (
        <details>
          <SeoFoldSummary className="min-h-10 text-sm md:min-h-8">
            {t("webAnalytics.details")}
          </SeoFoldSummary>
          <div className="space-y-3 pt-1">
            {lists.map(({ key, rows }) => (
              <div key={key}>
                <h4 className="text-muted-foreground text-xs">
                  {t(`webAnalytics.${key}`)}
                </h4>
                <ul className="mt-1 space-y-1 text-sm">
                  {rows.slice(0, VISIBLE_ROWS).map((row) => (
                    <li key={row.label} className="flex justify-between gap-4">
                      <span className="wrap-anywhere min-w-0">{row.label}</span>
                      <span className="shrink-0 tabular-nums">
                        {number(row.value)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {funnels.map((funnel, index) => (
              // A report does not change, and two funnels can have the same name.
              <div key={index}>
                <h4 className="text-muted-foreground wrap-anywhere text-xs">
                  {t("webAnalytics.funnel", {
                    name: funnel.name ?? t("webAnalytics.funnelUnnamed"),
                  })}
                </h4>
                <ol className="mt-1 space-y-1 text-sm">
                  {funnel.steps.map((step, position) => (
                    <li key={position} className="flex justify-between gap-4">
                      <span className="wrap-anywhere min-w-0">
                        {step.value}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {number(step.visitors)}
                        <StepShare
                          first={funnel.steps[0]?.visitors}
                          step={position ? step.visitors : null}
                        />
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

/** The share of the first step's people who reached this step. */
function StepShare({
  first,
  step,
}: {
  first: number | null | undefined;
  step: number | null;
}) {
  const format = useFormatter();
  if (!first || step === null) return null;
  return (
    <span className="text-muted-foreground">
      {" "}
      ({format.number(step / first, { style: "percent" })})
    </span>
  );
}
