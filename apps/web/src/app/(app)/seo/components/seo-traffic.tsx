"use client";

import {
  AlertCircle,
  Globe,
  Loader2,
  RefreshCw,
  Settings2,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useScrollChildIntoViewX } from "@/hooks/effects/use-scroll-child-into-view-x";
import useIsClient from "@/hooks/use-is-client";
import { cn } from "@/lib/utils";
import { SeoAiAssistants } from "./seo-ai-assistants";
import { SeoBreakdown } from "./seo-breakdown";
import { SeoPeriod } from "./seo-date";
import { SeoExportMenu } from "./seo-export-menu";
import { seoTopPagesExport } from "./seo-export-model";
import { SeoFold } from "./seo-fold";
import { SEO_MAX_PAGES } from "./seo-form-model";
import { SeoMarkets } from "./seo-markets";
import { SeoMeasurements } from "./seo-measurements";
import { SeoSearchQueries } from "./seo-search-queries";
import {
  SEO_STACKED_TABLE_CLASS,
  SeoPageLink,
  SeoSection,
  SeoTooltip,
  seoSiteUrl,
} from "./seo-shared";
import { SeoSiteTrafficPages, SeoSiteTrafficTrend } from "./seo-site-traffic";
import { seoQueryPeriod } from "./seo-statistics-model";
import {
  readTrafficPages,
  SEO_SEARCH_TYPES,
  saveTrafficPages,
  seoKeyEvents,
  seoSearchType,
  seoSearchTypeShown,
  seoTrafficPageOptions,
} from "./seo-traffic-model";
import { SeoTrafficOverview } from "./seo-traffic-overview";
import {
  SEO_TRAFFIC_VIEWS,
  type SeoTrafficView,
  seoBreakdownShown,
  seoTopPagesRows,
  seoTrafficViews,
} from "./seo-traffic-overview-model";
import { SeoTrafficPageFilter } from "./seo-traffic-page-filter";
import { useSeoSiteTraffic } from "./use-seo-site-traffic";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const trafficScopes = ["site", "selected", "audit"] as const;

export function SeoTraffic({ model }: { model: SeoWorkspaceModel }) {
  const storageKey = JSON.stringify([
    "seo-traffic-pages",
    model.setupScopeKey,
    model.data.projectId,
    model.data.websiteUrl,
    model.filters.pageId,
    model.filters.scopeId,
  ]);
  return (
    <SeoTrafficContent key={storageKey} storageKey={storageKey} model={model} />
  );
}
function SeoTrafficContent({
  model,
  storageKey,
}: {
  model: SeoWorkspaceModel;
  storageKey: string;
}) {
  const t = useTranslations("App.Seo");
  const [choice, setChoice] = useQueryState(
    "trafficScope",
    parseAsStringLiteral(trafficScopes).withOptions({ history: "push" }),
  );
  const scope =
    choice === "audit"
      ? "selected"
      : (choice ??
        (model.filters.pageId || model.filters.scopeId || model.filters.channel
          ? "selected"
          : "site"));
  const [viewChoice, setViewChoice] = useQueryState(
    "trafficView",
    // Links from before the split name the old Breakdown tab, which is Markets now.
    parseAsStringLiteral([
      ...SEO_TRAFFIC_VIEWS,
      "breakdown",
    ] as const).withOptions({
      history: "push",
    }),
  );
  const viewList = useRef<HTMLDivElement>(null);
  const [urls, setUrls] = useState<string[]>();
  const client = useIsClient();
  const previous = useMemo(
    () => (client ? readTrafficPages(storageKey) : undefined),
    [client, storageKey],
  );
  function applyPages(pages: string[]) {
    if (choice === "audit") void setChoice("selected");
    setUrls(pages);
    saveTrafficPages(storageKey, pages);
  }
  const whole = useSeoSiteTraffic(model, "site");
  const { selected, options, selectedIds } = seoTrafficPageOptions(
    model.data,
    seoSiteUrl(model.data),
    whole.query.data?.pages ?? [],
    // A shortcut to the audited pages should not open a different saved selection.
    urls ?? (choice === "audit" ? undefined : previous),
  );
  const selection = useSeoSiteTraffic(
    model,
    "selected",
    selected,
    scope === "selected" && client,
    selectedIds,
  );
  const { query, available, pending, tooMany, canChooseScope, retry } =
    scope === "site" ? whole : selection;
  const live = available && !query.isError ? query.data : undefined;
  const hasReport =
    live &&
    (live.totals !== null ||
      live.pages.length > 0 ||
      Boolean(live.daily?.length));
  // The first read of a selection: nothing of it is in view yet, so its report is loading, not missing.
  const loading =
    canChooseScope && !tooMany && !live && !retry && (pending || available);
  // Nothing measured yet: one card says what to connect. A second empty card would ask for the same account.
  const hasSaved = Boolean(
    model.data.metrics.length ||
      model.data.searchQueries ||
      model.data.landingEngagementChange ||
      model.data.searchBreakdown ||
      model.data.landingPages ||
      model.data.aiAssistantPages,
  );
  const hasSavedMetrics = model.data.metrics.length > 0;
  const waitingForConnection =
    !hasSaved &&
    !canChooseScope &&
    pending &&
    model.data.availableActions.canSyncMetrics;
  const livePages = Boolean(hasReport && live.pages.length);
  // The saved top pages are the whole site's: under a live page set they would list other pages. They hold the
  // key events, the query figures and the export, so they stay below the live pages.
  const savedPages =
    !(canChooseScope && scope === "selected") &&
    seoTopPagesRows(model.data) !== null;
  // A live report can list pages: the tab stays while a new page set loads, so a filter change keeps the reader on it.
  const views = seoTrafficViews(model.data, {
    pageId: model.filters.pageId,
    livePages: canChooseScope,
  });
  // A link to a sub tab whose section has no data now opens the Overview.
  const chosen = viewChoice === "breakdown" ? "markets" : viewChoice;
  const view = chosen && views.includes(chosen) ? chosen : "overview";
  useScrollChildIntoViewX(
    viewList,
    () =>
      viewList.current?.querySelector<HTMLElement>(
        '[role="tab"][data-state="active"]',
      ),
    view,
  );
  const labels: Record<SeoTrafficView, string> = {
    overview: t("traffic.views.overview"),
    queries: t("traffic.views.queries"),
    pages: t("traffic.views.pages"),
    markets: t("traffic.views.markets"),
    ai: t("traffic.aiAssistants"),
  };
  const select = (next: SeoTrafficView) =>
    void setViewChoice(next === "overview" ? null : next);
  function openView(next: SeoTrafficView) {
    select(next);
    // The focused tab scrolls into view, so the section starts in sight under the bar, not at the end of a short page.
    requestAnimationFrame(() =>
      viewList.current
        ?.querySelector<HTMLElement>(`[data-traffic-view="${next}"]`)
        ?.focus(),
    );
  }
  const summary = hasSaved ? (
    <SeoTrafficOverview
      model={model}
      views={views}
      labels={labels}
      onView={openView}
    />
  ) : null;
  // Live succeeded: keep saved per-page metrics folded so two Search Console charts never stack open.
  // Live failed/unavailable with saved data: promote saved measurements to the primary view with a quiet status bar.
  const showSavedBanner =
    canChooseScope && !hasReport && !loading && !live && !tooMany && hasSaved;
  const overview = (
    <div className="space-y-6">
      {canChooseScope && (
        <>
          {hasReport ? (
            <SeoSiteTrafficTrend
              key={scope + live.site}
              report={live}
              model={model}
              brandLoading={query.isPlaceholderData}
            />
          ) : loading ? (
            hasSaved ? (
              <div
                role="status"
                data-testid="seo-site-traffic-loading"
                className={cn(
                  HOLDER_CLASS,
                  "text-muted-foreground flex items-center gap-2 px-3.5 py-2 text-xs",
                )}
              >
                <Loader2
                  aria-hidden
                  className="size-3.5 shrink-0 motion-safe:animate-spin"
                />
                <span>{t("siteTraffic.loading")}</span>
              </div>
            ) : (
              <SeoSiteTrafficSkeleton />
            )
          ) : live ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t("siteTraffic.noRows")}
            </p>
          ) : showSavedBanner ? (
            // Saved snapshot takes over as the primary view; announce live refresh failure inline.
            <div
              role={retry ? "alert" : "status"}
              data-testid="seo-traffic-saved-banner"
              className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs"
            >
              <span className="text-muted-foreground flex items-center gap-2">
                <AlertCircle
                  aria-hidden
                  className="text-muted-foreground size-3.5 shrink-0"
                />
                <span>{t("siteTraffic.savedBanner")}</span>
              </span>
              {retry ? (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={query.isFetching}
                  onClick={() => void retry()}
                >
                  <RefreshCw className="size-3.5" aria-hidden />
                  {t("siteTraffic.retryLive")}
                </Button>
              ) : null}
              {/* The live read failed: the way to the accounts is here. While it works, it is in the header menu. */}
              {model.data.availableActions.canSyncMetrics ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => model.openStatistics("search_console")}
                >
                  <Settings2 className="size-3.5" aria-hidden />
                  {t("manageStatistics")}
                </Button>
              ) : null}
            </div>
          ) : retry ? (
            // A failed read with no saved fallback is an error, not progress: a screen reader announces it at once.
            <div
              role="alert"
              className={cn(
                HOLDER_CLASS,
                "flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm",
              )}
            >
              <span className="flex items-center gap-2">
                <AlertCircle
                  aria-hidden
                  className="text-muted-foreground size-4 shrink-0"
                />
                <span>{t("siteTraffic.failed")}</span>
              </span>
              <Button
                size="sm"
                variant="outline"
                loading={query.isFetching}
                onClick={() => void retry()}
              >
                <RefreshCw className="size-3.5" aria-hidden />
                {t("retry")}
              </Button>
            </div>
          ) : (
            <p role="status" className="text-muted-foreground text-sm">
              {tooMany
                ? t("selectPagesLimit", { count: SEO_MAX_PAGES })
                : t("siteTraffic.unavailable")}
            </p>
          )}
        </>
      )}
      {/* While the first read runs, the setup card would ask for what is already on its way. */}
      {hasReport ? (
        <>
          {summary}
          {hasSavedMetrics ? (
            <SeoFold heading="h2" title={t("siteTraffic.savedReports")}>
              <SeoMeasurements model={model} />
            </SeoFold>
          ) : null}
        </>
      ) : hasSaved ? (
        <>
          {hasSavedMetrics || !showSavedBanner ? (
            <SeoMeasurements model={model} />
          ) : null}
          {summary}
        </>
      ) : waitingForConnection ? (
        <SeoSiteTrafficSkeleton />
      ) : loading || (Boolean(retry) && !available) ? null : (
        <SeoMeasurements model={model} />
      )}
    </div>
  );
  // The search type and the page set filter every sub tab, so they sit on the tab row, at its end: one row, not two.
  const toolbar = (
    <div className="ms-auto flex flex-wrap items-center gap-2 empty:hidden">
      {seoSearchTypeShown(model) ? (
        <div className="flex flex-wrap items-center gap-2">
          <Label
            htmlFor="seo-search-type"
            className="text-muted-foreground text-xs"
          >
            {t("traffic.searchType")}
          </Label>
          <Select
            value={model.filters.searchType ?? "web"}
            onValueChange={(value) => {
              const type = seoSearchType(value);
              void model.setFilters({
                searchType: type === "web" ? null : type,
              });
            }}
          >
            <SeoTooltip content={t("traffic.searchType")}>
              <SelectTrigger
                id="seo-search-type"
                size="sm"
                className="bg-card-background border-border h-8 gap-1.5 rounded-lg px-2.5 text-xs font-medium shadow-none"
              >
                <Globe aria-hidden className="text-muted-foreground size-3.5" />
                <SelectValue />
              </SelectTrigger>
            </SeoTooltip>
            <SelectContent>
              {SEO_SEARCH_TYPES.map((type) => (
                <SelectItem key={type} value={type}>
                  <bdi>{t(`traffic.searchTypes.${type}`)}</bdi>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {/* Saved data covers tracked pages for every scope, so a "Whole site" pick would contradict it.
          A picked page set keeps its filter so the user can return to the whole site. */}
      {canChooseScope && !(showSavedBanner && scope === "site") && (
        <SeoTrafficPageFilter
          scope={scope}
          onScope={(v) => void setChoice(v)}
          options={options}
          selected={selected}
          propertyId={whole.propertyId}
          onApply={applyPages}
        />
      )}
    </div>
  );
  return (
    <div className="space-y-6">
      {/* One tree whatever the tab count: a tab that comes or goes must not remount the Overview and its reads. */}
      <Tabs
        value={view}
        onValueChange={(next) => select(next as SeoTrafficView)}
        // Selecting writes the URL, so arrow keys only move focus and Enter or Space selects.
        activationMode="manual"
        className="gap-5"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 [&:not(:has(>*:not(:empty)))]:hidden">
          {views.length > 1 ? (
            <TabsList
              ref={viewList}
              aria-label={t("traffic.views.label")}
              // Five tabs pass a phone's width: the row scrolls on its own, never the page.
              className="scroll-edge-x max-w-full justify-start overflow-x-auto [scrollbar-width:none]"
            >
              {views.map((item) => (
                <TabsTrigger
                  key={item}
                  value={item}
                  data-traffic-view={item}
                  className="flex-none px-3"
                >
                  {labels[item]}
                </TabsTrigger>
              ))}
            </TabsList>
          ) : null}
          {toolbar}
        </div>
        <TabsContent
          value="overview"
          // Without a tab row the Overview is the page, not a panel of a tab no element names.
          {...(views.length > 1
            ? {}
            : {
                role: undefined,
                "aria-labelledby": undefined,
                tabIndex: undefined,
              })}
        >
          {overview}
        </TabsContent>
        <TabsContent value="queries">
          <SeoSearchQueries model={model} />
        </TabsContent>
        <TabsContent value="pages" className="space-y-6">
          {livePages && live ? (
            <SeoSiteTrafficPages report={live} />
          ) : loading ? (
            <SeoSiteTrafficSkeleton />
          ) : tooMany ? (
            // The saved top pages are the whole site's, not the pages picked.
            <p role="status" className="text-muted-foreground text-sm">
              {t("selectPagesLimit", { count: SEO_MAX_PAGES })}
            </p>
          ) : savedPages ? null : retry && !live ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <p role="alert">{t("siteTraffic.failed")}</p>
              <Button
                size="sm"
                variant="outline"
                loading={query.isFetching}
                onClick={() => void retry()}
              >
                <RefreshCw className="size-3.5" aria-hidden />
                {t("retry")}
              </Button>
            </div>
          ) : (
            <p role="status" className="text-muted-foreground text-sm">
              {t(live ? "siteTraffic.noRows" : "siteTraffic.unavailable")}
            </p>
          )}
          {savedPages && <SeoTopPages model={model} />}
        </TabsContent>
        <TabsContent value="markets" className="space-y-6">
          <SeoMarkets
            data={model.data}
            pageId={model.filters.pageId}
            onAsk={
              model.data.auditId
                ? (question: string) => model.openChat(question)
                : undefined
            }
          />
          {seoBreakdownShown(model.data) ? (
            <SeoBreakdown model={model} />
          ) : null}
        </TabsContent>
        <TabsContent value="ai">
          <SeoAiAssistants model={model} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** The report's shape while its first read runs: the two sections of the report, as bones. The Skeleton pulse
 * stops under reduced motion; the status text is for a screen reader. */
function SeoSiteTrafficSkeleton() {
  const t = useTranslations("App.Seo");
  return (
    <div
      role="status"
      data-testid="seo-site-traffic-loading"
      className="space-y-5"
    >
      <p className="sr-only">{t("siteTraffic.loading")}</p>
      <div className="space-y-2">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-48 w-full rounded-lg" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-4 w-28" />
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((row) => (
            <Skeleton key={row} className="h-8 w-full" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function SeoTopPages({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const source = model.data.searchQueries;
  const rows = seoTopPagesRows(model.data);
  const keyEvents = seoKeyEvents(model.data.landingPages);
  const site = seoSiteUrl(model.data);
  // One page's totals are on the Performance card; its listed-query sums would only disagree with them.
  if (!source || !rows) return null;
  const keyEventsText = (
    value: ReturnType<NonNullable<typeof keyEvents>["cell"]>,
  ) => (typeof value === "number" ? format.number(value) : t(value));
  const rate = (value: number | null, percent = false) =>
    value === null
      ? t("none")
      : format.number(value, {
          maximumFractionDigits: 1,
          ...(percent ? { style: "percent" } : {}),
        });
  return (
    <SeoSection
      title={t("pages.topPages")}
      actions={
        <SeoExportMenu
          name="top-pages"
          titleKey="pages.topPages"
          workspace={model.data}
          table={(report) => seoTopPagesExport(rows, report, keyEvents)}
        />
      }
      description={
        <>
          {t("pages.topPagesHelp")} ·{" "}
          <SeoPeriod {...seoQueryPeriod(source, model.data.metrics)} />
          {source.truncated
            ? ` · ${t("queries.truncated", { count: source.rowLimit })}`
            : null}
          {keyEvents ? (
            <>
              {" · "}
              {t("traffic.keyEvents")} <SeoPeriod {...keyEvents.period} />
            </>
          ) : null}
          {keyEvents?.none ? ` · ${t("traffic.noKeyEvents")}` : null}
        </>
      }
    >
      <div className={HOLDER_ITEM_CLASS}>
        {/* Seven or eight columns fit a 1280 px window only when the long column names wrap. */}
        <Table
          className={cn(
            SEO_STACKED_TABLE_CLASS,
            "[&_th]:py-2 [&_th]:align-bottom [&_th]:whitespace-normal [&_th]:text-balance",
          )}
        >
          <TableHeader>
            <TableRow>
              <TableHead>{t("page")}</TableHead>
              <TableHead className="text-right">
                {t("queries.clicks")}
              </TableHead>
              <TableHead className="text-right">
                {t("queries.impressions")}
              </TableHead>
              <TableHead className="text-right">{t("queries.ctr")}</TableHead>
              <TableHead className="text-right">
                {t("queries.position")}
              </TableHead>
              <TableHead className="text-right">
                {t("pages.queryCount")}
              </TableHead>
              {keyEvents ? (
                <TableHead className="text-right">
                  {t("traffic.keyEvents")}
                </TableHead>
              ) : null}
              <TableHead>{t("pages.topQuery")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.pageUrl}>
                <TableCell className="min-w-48 whitespace-normal">
                  <SeoPageLink url={row.pageUrl} site={site} clamp />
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
                  {rate(row.ctr, true)}
                </TableCell>
                <TableCell
                  className="text-right tabular-nums"
                  data-label={t("queries.position")}
                >
                  {rate(row.averagePosition)}
                </TableCell>
                <TableCell
                  className="text-right tabular-nums"
                  data-label={t("pages.queryCount")}
                >
                  {format.number(row.queries)}
                </TableCell>
                {keyEvents ? (
                  <TableCell
                    className="text-right tabular-nums"
                    data-label={t("traffic.keyEvents")}
                  >
                    {keyEventsText(keyEvents.cell(row.pageUrl))}
                  </TableCell>
                ) : null}
                <TableCell
                  className="min-w-40 whitespace-normal break-words"
                  data-label={t("pages.topQuery")}
                >
                  <bdi>{row.topQuery}</bdi>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </SeoSection>
  );
}
