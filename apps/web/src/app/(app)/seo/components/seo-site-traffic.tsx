"use client";
import type { SeoSiteTrafficReport } from "@sokosumi/core-client";
import { seoSearchTypeHasQueries } from "@sokosumi/utils";
import { ArrowDown, ArrowDownUp } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { seoSiteBrandSplit } from "./seo-brand-model";
import { SeoPeriod } from "./seo-date";
import { SeoFoldSummary, SeoPageLink, SeoSection } from "./seo-shared";
import {
  type SeoSiteBrandChoice,
  SeoSiteBrandFilter,
  SeoSiteBrandNote,
  SeoSiteBrandTerms,
} from "./seo-site-brand";
import { seoChartMarkers } from "./seo-statistics-model";
import { SeoTrendChart } from "./seo-trend-chart";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const VISIBLE_PAGES = 5;
const metrics = ["clicks", "impressions"] as const;

/**
 * The Search traffic card: the site's totals, its trend per day, and with the workspace the
 * brand split as a filter of the chart and the brand terms under it.
 */
export function SeoSiteTrafficTrend({
  report,
  model,
  brandLoading = false,
}: {
  report: SeoSiteTrafficReport;
  /** With the workspace, the card also shows the brand split and the brand term list. */
  model?: SeoWorkspaceModel;
  /** The report is the last read, shown while the split of a new term list loads. */
  brandLoading?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const [chartMetric, setChartMetric] = useState<
    (typeof metrics)[number] | null
  >(null);
  const [brandChoice, setBrandChoice] = useState<SeoSiteBrandChoice>("all");
  const activeMetric =
    chartMetric ??
    (report.daily?.some((day) => day.impressions > 0)
      ? "impressions"
      : "clicks");
  const { totals } = report;
  const terms = model?.data.brandTerms ?? [];
  // Discover and Google News show pages in a feed: there are no queries to split.
  const queries = seoSearchTypeHasQueries(model?.filters.searchType ?? "web");
  const split =
    model && queries && terms.length
      ? seoSiteBrandSplit(report, activeMetric)
      : null;
  const bucket =
    brandChoice !== "all" && split?.points[brandChoice] ? brandChoice : "all";
  const metricLabel = t(`siteTraffic.${activeMetric}`);
  const label =
    bucket === "all"
      ? metricLabel
      : `${t(`siteTraffic.brandBuckets.${bucket}`)} · ${metricLabel}`;
  const points =
    bucket === "all"
      ? (report.daily ?? []).map((day) => ({
          date: day.date,
          value: day[activeMetric],
        }))
      : (split?.points[bucket] ?? []);
  const searchTimeZone =
    model?.data.metrics.find((item) => item.source === "search_console")
      ?.timeZone ?? "UTC";
  const chartMarkers = model
    ? seoChartMarkers(model.data, searchTimeZone)
    : undefined;
  return (
    <SeoSection title={t("siteTraffic.trend")}>
      <div className={cn(HOLDER_ITEM_CLASS, "space-y-4 p-4 sm:p-5")}>
        <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
          <div>
            <h3 className="font-semibold break-all">{report.site}</h3>
            <p className="text-muted-foreground text-sm">
              <SeoPeriod from={report.from} to={report.to} />
              {report.propertyId !== `sc-domain:${report.site}` && (
                <> · {report.propertyId}</>
              )}
            </p>
          </div>
          {totals || report.daily?.length ? (
            // A small gap on a phone keeps both totals inside a 320 px screen; they wrap below that.
            <dl className="flex flex-wrap gap-3 sm:gap-6">
              {metrics.map((key) => (
                <div
                  key={key}
                  className="has-[button:focus-visible]:ring-ring has-[button:focus-visible]:ring-offset-background relative rounded-md border px-3 py-2 has-[[aria-pressed=true]]:border-foreground has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-offset-2"
                >
                  <dt className="text-muted-foreground text-xs">
                    <button
                      type="button"
                      aria-pressed={activeMetric === key}
                      onClick={() => setChartMetric(key)}
                      className="outline-none after:absolute after:inset-0 after:rounded-md"
                    >
                      {t(`siteTraffic.${key}`)}
                    </button>
                  </dt>
                  <dd className="text-xl font-semibold tabular-nums">
                    {totals ? format.number(totals[key]) : t("none")}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
        {model && queries ? (
          <SeoSiteBrandFilter
            split={split}
            choice={bucket}
            onChoice={setBrandChoice}
            loading={brandLoading && terms.length > 0}
          />
        ) : null}
        {points.length ? (
          <>
            <p className="text-sm font-medium">
              {t("overview.perDay", { metric: label })}
            </p>
            <SeoTrendChart
              series={{ source: "search_console", key: activeMetric }}
              label={label}
              points={points}
              unit="count"
              unavailable={t("none")}
              formatValue={(v) => format.number(v)}
              markers={chartMarkers}
            />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("overview.noDailyTrend")}
          </p>
        )}
        {split && bucket !== "all" ? <SeoSiteBrandNote split={split} /> : null}
        {model && queries ? (
          <SeoSiteBrandTerms
            model={model}
            report={report}
            unavailable={terms.length > 0 && !split && !brandLoading}
          />
        ) : null}
      </div>
    </SeoSection>
  );
}

/** The site's pages by clicks or impressions, five at a time. */
export function SeoSiteTrafficPages({
  report,
}: {
  report: SeoSiteTrafficReport;
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const [sort, setSort] = useState<(typeof metrics)[number]>("clicks");
  const [limit, setLimit] = useState(VISIBLE_PAGES);
  const other = sort === "clicks" ? "impressions" : "clicks";
  const pages = report.pages.toSorted(
    (a, b) =>
      b[sort] - a[sort] || b[other] - a[other] || a.url.localeCompare(b.url),
  );
  const mostShown = pages.reduce<(typeof pages)[number] | undefined>(
    (top, page) => (!top || page.impressions > top.impressions ? page : top),
    undefined,
  );
  const max = pages[0]?.[sort] ?? 0;
  const www = `https://www.${report.site}/`;
  const origin = pages.some((page) => page.url.startsWith(www))
    ? www
    : `https://${report.site}/`;
  return (
    <SeoSection
      title={t("siteTraffic.pages")}
      description={t("siteTraffic.pagesHelp")}
    >
      <div className={cn(HOLDER_ITEM_CLASS, "min-w-0 space-y-4 p-4 sm:p-5")}>
        {mostShown && mostShown.impressions > 0 && mostShown.clicks === 0 && (
          <p className="border-s-2 border-chart-5 ps-3 text-sm">
            {t.rich("siteTraffic.seenWithoutClicks", {
              count: mostShown.impressions,
              page: () => (
                <SeoPageLink
                  url={mostShown.url}
                  site={mostShown.url.startsWith(origin) ? origin : null}
                />
              ),
            })}
          </p>
        )}
        {pages.length ? (
          <>
            <div className="scroll-edge-x overflow-x-auto">
              <table className="w-full table-fixed text-sm">
                <caption className="sr-only">{t("siteTraffic.sort")}</caption>
                <thead className="text-muted-foreground border-b text-xs">
                  <tr>
                    <th scope="col" className="pb-2 text-start font-medium">
                      {t("page")}
                    </th>
                    {metrics.map((key) => (
                      <th
                        key={key}
                        scope="col"
                        aria-sort={key === sort ? "descending" : "none"}
                        // The last column ends left of the floating Ask button; it grows by that padding.
                        className="w-[4.75rem] text-end sm:w-28 sm:last:w-[10.5rem] sm:last:pe-14"
                      >
                        <button
                          type="button"
                          className="hover:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background inline-flex min-h-10 cursor-pointer items-center justify-end gap-1 rounded px-1 font-medium outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
                          onClick={() => {
                            setSort(key);
                            setLimit(VISIBLE_PAGES);
                          }}
                        >
                          {t(`siteTraffic.${key}`)}
                          {key === sort ? (
                            <ArrowDown className="size-3" aria-hidden />
                          ) : (
                            <ArrowDownUp className="size-3" aria-hidden />
                          )}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {pages.slice(0, limit).map((page) => {
                    const aliases = page.submitted.filter(
                      (url) => url !== page.url,
                    );
                    const variants =
                      page.variants.length > 1 ||
                      page.variants.some((v) => v.url !== page.url)
                        ? page.variants
                        : [];
                    return (
                      <tr key={page.url}>
                        <td className="py-3 pe-2">
                          <SeoPageLink
                            url={page.url}
                            site={page.url.startsWith(origin) ? origin : null}
                          />
                          {(aliases.length > 0 || variants.length > 0) && (
                            <details className="mt-1 text-xs">
                              <SeoFoldSummary className="text-muted-foreground min-h-8">
                                {t("siteTraffic.addresses")}
                              </SeoFoldSummary>
                              <div className="space-y-2 pb-1">
                                {aliases.map((url) => (
                                  <div key={url}>
                                    {t("siteTraffic.submitted")}{" "}
                                    <SeoPageLink url={url} />
                                  </div>
                                ))}
                                {variants.map((v) => (
                                  <div key={v.url}>
                                    <SeoPageLink url={v.url} /> ·{" "}
                                    {t("siteTraffic.counts", v)}
                                  </div>
                                ))}
                              </div>
                            </details>
                          )}
                        </td>
                        {metrics.map((key) => (
                          <td
                            key={key}
                            className="px-1 text-end align-middle tabular-nums sm:last:pe-14"
                          >
                            {format.number(page[key])}
                            {key === sort && max > 0 && (
                              <div
                                aria-hidden
                                className="ms-auto mt-1 h-1 w-12 overflow-hidden rounded-full bg-muted sm:w-16"
                              >
                                <div
                                  className="bg-chart-4 h-full rounded-full"
                                  style={{
                                    width: `${(100 * page[key]) / max}%`,
                                  }}
                                />
                              </div>
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {pages.length > limit && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setLimit(limit + VISIBLE_PAGES)}
              >
                {t("siteTraffic.more")}
              </Button>
            )}
          </>
        ) : (
          <p className="text-muted-foreground text-sm">
            {t("siteTraffic.noRows")}
          </p>
        )}
        {report.limited && (
          <p className="text-muted-foreground text-xs">
            {t("siteTraffic.limited")}
          </p>
        )}
      </div>
    </SeoSection>
  );
}
