"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useSeoBreakdownNames } from "./seo-breakdown";
import { SeoDate, SeoPeriod } from "./seo-date";
import { SeoLandingEngagement } from "./seo-landing-engagement";
import { SeoSearchQueries } from "./seo-search-queries";
import { SeoPageLink, SeoSection, seoSiteUrl } from "./seo-shared";
import { seoQueryPeriod } from "./seo-statistics-model";
import {
  type SeoTrafficView,
  seoBreakdownShown,
  seoTrafficOverview,
} from "./seo-traffic-overview-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** The Traffic sub tab that opens first: the few rows of each section that answer most, each with a way to the whole section. */
export function SeoTrafficOverview({
  model,
  views,
  labels,
  onView,
}: {
  model: SeoWorkspaceModel;
  /** The sub tabs that have data: a "View all" opens only one of them. */
  views: SeoTrafficView[];
  labels: Record<SeoTrafficView, string>;
  onView: (view: SeoTrafficView) => void;
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const names = useSeoBreakdownNames();
  const overview = seoTrafficOverview(model.data);
  const site = seoSiteUrl(model.data);
  const viewAll = (view: SeoTrafficView) =>
    views.includes(view) ? (
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("traffic.overview.viewAllLabel", {
          section: labels[view],
        })}
        onClick={() => onView(view)}
      >
        {t("traffic.overview.viewAll")}
      </Button>
    ) : undefined;
  const percent = (share: number) =>
    format.number(share, { style: "percent", maximumFractionDigits: 0 });
  const { assistants, devices, topCountry } = overview;
  return (
    <div className="stagger space-y-6">
      {model.data.landingEngagementChange && (
        <SeoLandingEngagement change={model.data.landingEngagementChange} />
      )}
      {overview.queries.length ? (
        // Side by side only where both lists keep a readable name column: the section's width says it, not the page's.
        <div className="@container min-w-0 space-y-2">
          {model.data.searchQueries ? (
            <p className="text-muted-foreground text-xs">
              {t("statistics.search_console")} ·{" "}
              <SeoPeriod
                {...seoQueryPeriod(
                  model.data.searchQueries,
                  model.data.metrics,
                )}
              />{" "}
              · {t("queries.lastSynced")}{" "}
              <SeoDate value={model.data.searchQueries.observedAt} />
            </p>
          ) : null}
          <div className="grid min-w-0 grid-cols-1 gap-6 @2xl:grid-cols-2">
            <SeoSection
              title={t("traffic.overview.topQueries")}
              actions={viewAll("queries")}
            >
              <OverviewTable name={t("queries.query")}>
                {overview.queries.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="min-w-0 whitespace-normal break-words">
                      <bdi>{row.query}</bdi>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {format.number(row.clicks)}
                    </TableCell>
                  </TableRow>
                ))}
              </OverviewTable>
            </SeoSection>
            {overview.pages ? (
              <SeoSection
                title={t("pages.topPages")}
                actions={viewAll("pages")}
              >
                <OverviewTable name={t("page")}>
                  {overview.pages.map((row) => (
                    <TableRow key={row.pageUrl}>
                      <TableCell className="min-w-0 whitespace-normal">
                        <SeoPageLink url={row.pageUrl} site={site} />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {format.number(row.clicks)}
                      </TableCell>
                    </TableRow>
                  ))}
                </OverviewTable>
              </SeoSection>
            ) : null}
          </div>
        </div>
      ) : (
        // No query row: the whole section says why (loading, not connected, not synced, no data for the type).
        <SeoSearchQueries model={model} />
      )}
      {assistants ? (
        assistants.top ? (
          <SeoSection title={t("traffic.aiAssistants")} actions={viewAll("ai")}>
            <p className="px-2 pb-1 text-sm">
              {t("traffic.overview.assistants", {
                sessions: assistants.sessions,
                sources: assistants.sources,
                top: assistants.top,
              })}
            </p>
          </SeoSection>
        ) : (
          <p className="text-muted-foreground px-2 text-sm">
            {t("traffic.noAiData")}
          </p>
        )
      ) : null}
      {seoBreakdownShown(model.data) ? (
        <SeoSection title={t("breakdown.title")} actions={viewAll("markets")}>
          <div className="space-y-1 px-2 pb-1 text-sm">
            {devices.shares.length ? (
              <p suppressHydrationWarning>
                {t(
                  devices.byClicks
                    ? "traffic.overview.devicesByClicks"
                    : "traffic.overview.devicesByImpressions",
                  {
                    devices: devices.shares
                      .map(
                        (row) =>
                          `${names.device(row.key)} ${format.number(row.count)}/${format.number(devices.total)} (${percent(row.share)})`,
                      )
                      .join(" · "),
                  },
                )}
              </p>
            ) : null}
            {topCountry ? (
              // Node and the browser can ship different region names.
              <p suppressHydrationWarning>
                {t("traffic.overview.topCountry", {
                  country: names.country(topCountry),
                })}
              </p>
            ) : null}
          </div>
        </SeoSection>
      ) : null}
    </div>
  );
}

function OverviewTable({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  const t = useTranslations("App.Seo");
  return (
    <div className={HOLDER_ITEM_CLASS}>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>{name}</TableHead>
            <TableHead className="w-2/5 text-right whitespace-normal wrap-anywhere sm:w-32">
              {t("queries.clicks")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
    </div>
  );
}
