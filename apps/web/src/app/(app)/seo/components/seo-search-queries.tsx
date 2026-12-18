"use client";

import { Plug, RefreshCw, Settings2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type SeoBrandView, seoBrandRows } from "./seo-brand-model";
import { SeoBrandSplit } from "./seo-brand-terms";
import { SeoDate, SeoPeriod } from "./seo-date";
import { SeoExportMenu } from "./seo-export-menu";
import { seoQueriesExport } from "./seo-export-model";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { seoFoldCount } from "./seo-list-model";
import { SeoQueryFilter } from "./seo-query-filter";
import {
  hiddenImpressions,
  nextQuerySort,
  normalizeQuery,
  positionBuckets,
  SEO_DEFAULT_QUERY_SORT,
  SEO_POSITION_BUCKETS,
  type SeoQuerySortKey,
  sortQueryRows,
} from "./seo-search-model";
import {
  SEO_STACKED_TABLE_CLASS,
  SeoEmpty,
  SeoPageLink,
  SeoSection,
  SeoShowMore,
  seoSiteUrl,
} from "./seo-shared";
import { SeoSortHead } from "./seo-sort-head";
import { savedSeoStatistics, seoQueryPeriod } from "./seo-statistics-model";
import { seoSearchTypeHasQueries } from "./seo-traffic-model";
import { useSeoConnectionStatus } from "./use-seo-connection";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** Fewer queries than this read faster as rows than as position buckets. */
export const SEO_BUCKET_MIN_QUERIES = 5;

const SORT_COLUMNS: { key: SeoQuerySortKey; label: string }[] = [
  { key: "clicks", label: "queries.clicks" },
  { key: "impressions", label: "queries.impressions" },
  { key: "ctr", label: "queries.ctr" },
  { key: "averagePosition", label: "queries.position" },
];

/** Measured Search Console rows. Not search volume and not a live rank. */
export function SeoSearchQueries({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const [sort, setSort] = useState(SEO_DEFAULT_QUERY_SORT);
  const source = model.data.searchQueries;
  const saved = savedSeoStatistics(model.data.metrics, "search_console");
  // Performance above names the period and sync when Search Console is its only source and this read is from that sync and window.
  const sameSync = Boolean(
    source &&
      saved &&
      model.data.metrics.every(
        (metric) => metric.source === "search_console",
      ) &&
      saved.propertyId === source.propertyId &&
      saved.from === source.from &&
      saved.to === source.to &&
      new Date(saved.observedAt).getTime() ===
        new Date(source.observedAt).getTime(),
  );
  const canSync = model.data.availableActions.canSyncMetrics;
  // Only the empty card asks: a connected account with nothing synced is not "not connected".
  const hasQueries = seoSearchTypeHasQueries(model.filters.searchType);
  const connection = useSeoConnectionStatus(
    "search_console",
    hasQueries && !source && !saved,
  ).status;
  const status = connection.isError ? undefined : connection.data?.status;
  const empty = saved
    ? "notLoaded"
    : status === "connected"
      ? "notSynced"
      : status === "not_connected"
        ? "notConnected"
        : null;
  const checkFailed = connection.isError || status === "unavailable";

  const [brandView, setBrandView] = useState<SeoBrandView>("all");
  const [retryingSync, setRetryingSync] = useState(false);
  if (
    retryingSync &&
    model.statisticsSync.state !== "loading" &&
    model.statisticsSync.state !== "failed"
  ) {
    setRetryingSync(false);
  }
  const rows = sortQueryRows(
    seoBrandRows(model.filteredQueries, model.data.brandTerms ?? [], brandView),
    sort,
  );
  // The first rows answer which searches bring people; the rest wait behind one button. Sort, filter and export read them all.
  const [allRows, setAllRows] = useState(false);
  const fold = seoFoldCount(rows.length);
  const shownRows = allRows ? rows : rows.slice(0, fold);
  const site = seoSiteUrl(model.data);
  const buckets = positionBuckets(rows);
  const hidden = hiddenImpressions(model.data);
  // With one page selected, every row is about that page; the URL only repeats.
  const manyPages = model.data.scope.pageIds.length > 1;
  const tracked = new Set(
    model.data.keywords
      .filter((keyword) => keyword.saved)
      .map((keyword) => normalizeQuery(keyword.keyword)),
  );
  if (!source && !hasQueries)
    return (
      <p className="text-muted-foreground px-2 text-sm">
        {t("traffic.noQueryData")}
      </p>
    );
  return (
    <SeoSection
      title={t("queries.title")}
      description={t("queries.purpose")}
      actions={
        // The unfiltered list: a search or brand view that leaves nothing keeps the menu, so a failed copy can finish.
        source?.rows.length ? (
          <SeoExportMenu
            name="search-queries"
            titleKey="queries.title"
            workspace={model.data}
            table={(report) => seoQueriesExport(rows, report)}
            empty={!rows.length}
          />
        ) : undefined
      }
    >
      {source && (!sameSync || source.truncated) ? (
        <p className="text-muted-foreground px-2 pb-3 text-xs">
          {sameSync ? null : (
            <>
              <SeoPeriod {...seoQueryPeriod(source, model.data.metrics)} /> ·{" "}
              {t("queries.lastSynced")} <SeoDate value={source.observedAt} />
            </>
          )}
          {source.truncated
            ? `${sameSync ? "" : " · "}${t("queries.truncated", { count: source.rowLimit })}`
            : ""}
        </p>
      ) : null}
      {source ? (
        <SeoBrandSplit
          model={model}
          rows={model.filteredQueries}
          view={brandView}
          onView={setBrandView}
        />
      ) : null}
      {source ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-1 empty:hidden">
          <SeoQueryFilter model={model} rows={source.rows.length} />
        </div>
      ) : null}
      {/* While the connection is read, a card titled "Search Console" over "Loading" read as a setup prompt. The
          rows come as bones; the status text is for a screen reader. */}
      {!source && !empty && connection.isLoading ? (
        <div
          role="status"
          data-testid="seo-queries-loading"
          className={HOLDER_ITEM_CLASS}
        >
          <p className="sr-only">{t("queries.loading")}</p>
          <div className="space-y-2 p-3">
            {[0, 1, 2, 3].map((row) => (
              <Skeleton key={row} className="h-8 w-full" />
            ))}
          </div>
        </div>
      ) : !source && !empty ? (
        <SeoEmpty
          title={t("statistics.search_console")}
          body={
            checkFailed
              ? t("connections.loadFailed")
              : status === "needs_reconnect"
                ? t("connections.needsReconnect", {
                    provider: t("statistics.search_console"),
                  })
                : status === "pending"
                  ? t("connections.pending")
                  : t("loading")
          }
        >
          {checkFailed ? (
            <Button
              variant="outline"
              loading={connection.isFetching}
              onClick={() => void connection.refetch()}
            >
              {t("retry")}
            </Button>
          ) : canSync && status ? (
            <Button
              variant="outline"
              onClick={() => model.openStatistics("search_console")}
            >
              {t("manageStatistics")}
            </Button>
          ) : null}
        </SeoEmpty>
      ) : !source && empty ? (
        <SeoEmpty
          title={t(`queries.${empty}`)}
          body={t(`queries.${empty}Body`)}
        >
          {canSync &&
          (model.statisticsSync.state === "failed" ||
            (retryingSync && model.statisticsSync.state === "loading")) ? (
            <Button
              variant="outline"
              loading={model.statisticsSync.state === "loading"}
              onClick={() => {
                setRetryingSync(true);
                model.statisticsSync.retry();
              }}
            >
              <RefreshCw />
              {t("retry")}
            </Button>
          ) : canSync ? (
            <Button
              variant="outline"
              onClick={() => model.openStatistics("search_console")}
            >
              {empty === "notConnected" ? <Plug /> : <Settings2 />}
              {t(
                empty === "notConnected"
                  ? "queries.connect"
                  : "manageStatistics",
              )}
            </Button>
          ) : null}
        </SeoEmpty>
      ) : rows.length ? (
        <>
          {rows.length >= SEO_BUCKET_MIN_QUERIES ? (
            <dl
              aria-label={t("queries.buckets.label")}
              className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-2 pb-3 text-xs"
            >
              <span aria-hidden className="text-muted-foreground">
                {t("queries.buckets.label")}:
              </span>
              {SEO_POSITION_BUCKETS.map((bucket) => (
                <div key={bucket} className="flex items-baseline gap-1">
                  <dt className="text-muted-foreground">
                    {t(`queries.buckets.${bucket}`)}
                  </dt>
                  <dd className="font-medium tabular-nums">
                    {format.number(buckets[bucket])}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {/* Stacked rows hide the sortable header on a phone; sort from here instead. */}
          {rows.length > 1 ? (
            <div className="px-2 pb-3 sm:hidden">
              <SeoField id="seo-query-sort" label={t("queries.sortBy")}>
                <SeoSelect
                  id="seo-query-sort"
                  value={`${sort.key}:${sort.ascending ? "asc" : "desc"}`}
                  onValueChange={(value) => {
                    const [key, direction] = value.split(":");
                    setSort({
                      key: key as SeoQuerySortKey,
                      ascending: direction === "asc",
                    });
                  }}
                  options={SORT_COLUMNS.flatMap((column) =>
                    (["desc", "asc"] as const).map((direction) => ({
                      value: `${column.key}:${direction}`,
                      // A lower position is better, so say best and worst, not high and low.
                      label: t(
                        column.key === "averagePosition"
                          ? direction === "asc"
                            ? "queries.sortBest"
                            : "queries.sortWorst"
                          : direction === "desc"
                            ? "queries.sortHighest"
                            : "queries.sortLowest",
                        { column: t(column.label) },
                      ),
                    })),
                  )}
                />
              </SeoField>
            </div>
          ) : null}
          <div className={HOLDER_ITEM_CLASS}>
            <Table className={SEO_STACKED_TABLE_CLASS}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("queries.query")}</TableHead>
                  {SORT_COLUMNS.map((column) => (
                    <SeoSortHead
                      key={column.key}
                      // Number columns take only their width, so the query column gets the rest.
                      className="w-px text-right"
                      label={t(column.label)}
                      active={sort.key === column.key}
                      ascending={sort.ascending}
                      onSort={() => setSort(nextQuerySort(sort, column.key))}
                    />
                  ))}
                  <TableHead className="w-px">
                    <span className="sr-only">{t("queries.rowActions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shownRows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="min-w-48 whitespace-normal">
                      <p className="font-medium break-words">
                        <bdi>{row.query}</bdi>
                      </p>
                      {manyPages ? (
                        <SeoPageLink
                          url={row.pageUrl}
                          site={site}
                          quiet
                          clamp
                        />
                      ) : null}
                    </TableCell>
                    <TableCell
                      className="text-right tabular-nums"
                      data-label={t("queries.clicks")}
                    >
                      {format.number(row.clicks)}
                    </TableCell>
                    <TableCell
                      className="text-right tabular-nums"
                      data-label={t("queries.impressions")}
                    >
                      {format.number(row.impressions)}
                    </TableCell>
                    <TableCell
                      className="text-right tabular-nums"
                      data-label={t("queries.ctr")}
                    >
                      {format.number(row.ctr, {
                        style: "percent",
                        maximumFractionDigits: 1,
                      })}
                    </TableCell>
                    <TableCell
                      className="text-right tabular-nums"
                      data-label={t("queries.position")}
                    >
                      {format.number(row.averagePosition, {
                        minimumFractionDigits: 1,
                        maximumFractionDigits: 1,
                      })}
                    </TableCell>
                    <TableCell>
                      {tracked.has(normalizeQuery(row.query)) ? (
                        <span className="text-muted-foreground text-sm">
                          {t("queries.tracked")}
                        </span>
                      ) : model.data.availableActions.canEdit ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={model.pending}
                          aria-label={t("queries.trackLabel", {
                            query: row.query,
                          })}
                          onClick={() => model.trackQuery(row)}
                        >
                          {t("queries.track")}
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {hidden && hidden.hidden > 0 ? (
              <p className="text-muted-foreground border-t px-4 py-2 text-xs">
                {t("queries.hiddenImpressions", {
                  listed: hidden.listed,
                  total: hidden.total,
                })}
              </p>
            ) : null}
          </div>
          {rows.length > fold ? (
            <SeoShowMore
              more={t("queries.showMore", { count: rows.length - fold })}
              expanded={allRows}
              onToggle={() => setAllRows(!allRows)}
            />
          ) : null}
        </>
      ) : (
        <SeoEmpty
          title={t(
            model.keywordSearch ||
              (Boolean(source?.rows.length) && brandView !== "all")
              ? "queries.noMatch"
              : "queries.empty",
          )}
          body={t(
            model.keywordSearch ||
              (Boolean(source?.rows.length) && brandView !== "all")
              ? "queries.noMatchBody"
              : "queries.emptyBody",
          )}
        >
          {Boolean(source?.rows.length) && brandView !== "all" ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setBrandView("all")}
            >
              {t("traffic.brandViews.all")}
            </Button>
          ) : null}
        </SeoEmpty>
      )}
    </SeoSection>
  );
}
