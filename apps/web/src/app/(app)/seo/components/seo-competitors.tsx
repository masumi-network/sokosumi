"use client";

import { ChevronDown } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Fragment, useState } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { SeoAgentMark } from "./seo-agent-mark";
import {
  competitorKeywordKey,
  DEFAULT_SEO_COMPETITOR_FACETS,
  deriveCompetitorView,
  isChosenCompetitor,
  nextCompetitorSort,
  orderCompetitorKeywords,
  SEO_COMPETITOR_SORT_ASCENDING,
  type SeoCompetitorFacetFilters,
  type SeoCompetitorScopeFilter,
  type SeoCompetitorSite,
  type SeoCompetitorSort,
  seoSiteOrigin,
} from "./seo-competitors-model";
import { SeoDate } from "./seo-date";
import { seoDaySpan } from "./seo-day-span";
import { SeoExportMenu } from "./seo-export-menu";
import { seoCompetitorsExport } from "./seo-export-model";
import { seoStrategyRows } from "./seo-places-model";
import { SeoRankPill } from "./seo-rank-pill";
import { SeoRowMenu } from "./seo-row-menu";
import { seoRunsNameSpan } from "./seo-runs-model";
import { SeoSearchCompetitorsFilters } from "./seo-search-competitors-filters";
import {
  SEO_COMPACT_ROWS_CLASS,
  SeoAddButton,
  SeoEmpty,
  SeoFoldSummary,
  SeoNextStepRow,
  SeoPageLink,
  SeoSection,
  SeoShowMore,
  SeoSource,
  SeoState,
  SeoTooltip,
  seoPagePath,
  seoSiteUrl,
} from "./seo-shared";
import { SeoSortHead } from "./seo-sort-head";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export function SeoCompetitors({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const [expanded, setExpanded] = useState(false);
  const [expandedHosts, setExpandedHosts] = useState<Record<string, boolean>>(
    {},
  );
  const [siteFilter, setSiteFilter] = useState<SeoCompetitorScopeFilter>("all");
  const [facets, setFacets] = useState<SeoCompetitorFacetFilters>(
    DEFAULT_SEO_COMPETITOR_FACETS,
  );
  const toggleHostPages = (host: string) =>
    setExpandedHosts((current) => ({ ...current, [host]: !current[host] }));
  // The reader's own pages sit above the table; one row per rival site, chosen first, platforms apart.
  // A search or facet filter already narrows the list; it shows every match.
  // A column no row has measured only repeats "Not available"; name it once instead.
  // The badge tells a found page from a chosen one; in a list of found pages only, the line above says it once.
  const {
    own,
    sites,
    platforms,
    confirmedSites,
    filterable,
    activeFilter,
    keywordOptions,
    pageOptions,
    effectiveFacets,
    listedSites,
    facetsActive,
    hasLinkedSites,
    visible,
    rows,
    newest,
    oldest,
    shown,
    mixed,
    hasExportSites,
    ownLead,
  } = deriveCompetitorView({
    filteredCompetitors: model.filteredCompetitors,
    allCompetitors: model.data.competitors,
    search: model.competitorSearch,
    expanded,
    siteFilter,
    facets,
  });
  const number = (value: number | null) =>
    value === null ? t("none") : format.number(value);
  const day = (value: string | Date | null) =>
    value ? format.dateTime(new Date(value), { dateStyle: "medium" }) : "";
  const firstDay = day(oldest);
  const setSortBy = (sortBy: SeoCompetitorSort) => {
    setFacets((current) => ({
      ...current,
      ...nextCompetitorSort(current, sortBy),
    }));
    setExpanded(false);
  };
  const sortHead = (
    sortBy: SeoCompetitorSort,
    label: string,
    className?: string,
  ) => (
    <SeoSortHead
      label={label}
      active={effectiveFacets.sortBy === sortBy}
      ascending={
        SEO_COMPETITOR_SORT_ASCENDING[sortBy] !==
        (effectiveFacets.sortBy === sortBy &&
          Boolean(effectiveFacets.sortReversed))
      }
      className={className}
      onSort={() => setSortBy(sortBy)}
    />
  );
  const toggleKeyword = (keyword: string, selected: boolean) =>
    setFacets((current) => ({
      ...current,
      keyword: selected ? "all" : keyword,
    }));
  const dot = (
    <span aria-hidden className="select-none">
      ·
    </span>
  );
  const namedDays = model.data.observations.find(
    (item) => item.id === newest?.observationId,
  )?.sourceTaskId
    ? seoRunsNameSpan(
        model.data,
        model.filters,
        oldest ?? newest?.observedAt,
        newest?.observedAt,
      )
    : 0;
  // The check reads no backlink count for a competitor, so the line under the table does not name that column.
  const hidden = [
    shown.rank ? null : t("competitors.rank"),
    shown.domains ? null : t("competitors.domainsShort"),
  ].filter((label): label is string => label !== null);
  const paidOff = model.data.availableActions.canUsePaidSearchData !== true;
  const caution = (page: SeoCompetitorSite["lead"]) => {
    if (!page.relevance || isChosenCompetitor(page)) return null;
    return page.relevance === "same_site"
      ? t("competitors.sameSite")
      : t("competitors.weakMatch");
  };
  // The numbers of one page, for the lines under a site and in the platform list.
  const facts = (row: SeoCompetitorSite["lead"]) =>
    [
      row.rank === null
        ? null
        : t("competitors.positionOf", { rank: row.rank }),
      row.referringDomains === null
        ? null
        : t("competitors.domainsOf", { count: row.referringDomains }),
      caution(row),
    ]
      .filter(Boolean)
      .join(" · ");
  // The actions of the keyword strategy come from these results (a list to get on, a forum to post in).
  const strategyActions = seoStrategyRows(
    model.data.strategy,
    model.reviewDismissals?.has,
  );
  const siteUrl = seoSiteUrl(model.data);
  const renderOwnMetrics = (row: SeoCompetitorSite["lead"]) => (
    <>
      {row.backlinks !== null || row.referringDomains !== null ? (
        <span className="text-muted-foreground text-xs tabular-nums">
          {/* One link number, in the words of the competitor rows: the sites that link. The link count shows only without it. */}
          {row.referringDomains === null
            ? `${t("competitors.backlinks")}: ${number(row.backlinks)}`
            : t("competitors.domainsOf", { count: row.referringDomains })}
        </span>
      ) : null}
      {row.observationId && row.observationId !== newest?.observationId ? (
        <SeoSource workspace={model.data} observationId={row.observationId} />
      ) : null}
    </>
  );

  return (
    <SeoSection
      // Clear framing beside Product competitors: these are SERP keyword-result sites.
      title={t("competitors.searchTitle")}
      description={t("competitors.help")}
      // The three lists of the switch start with a title of one size.
      strong
      actions={
        // Every site the search matches, not only the rows in view; the platforms are not rivals, so they stay out.
        <div className="flex items-center gap-1">
          {/* The action first, the menu of the rest last: the three dots close a row of controls. */}
          {model.data.availableActions.canEdit ? (
            <SeoAddButton
              label={t("competitors.add")}
              lead={!rows.length}
              onClick={() => model.setDialog("competitor")}
            />
          ) : null}
          {/* The unfiltered list: a search that matches nothing keeps the menu, so a failed copy can finish. */}
          {hasExportSites ? (
            <SeoExportMenu
              name="competitors"
              titleKey="competitors.title"
              workspace={model.data}
              table={(report) => seoCompetitorsExport(listedSites, report)}
              empty={!listedSites.length}
            />
          ) : null}
        </div>
      }
    >
      {newest?.observedAt && !namedDays ? (
        <p className="text-muted-foreground px-2 pb-1 text-sm">
          <SeoSource
            workspace={model.data}
            observationId={newest.observationId}
          >
            {firstDay === day(newest.observedAt) ? (
              <>
                {t("keywords.readOn")} <SeoDate day value={newest.observedAt} />
              </>
            ) : (
              t(
                "competitors.checkedBetween",
                seoDaySpan(
                  format,
                  oldest ?? newest.observedAt,
                  newest.observedAt,
                ),
              )
            )}
          </SeoSource>
        </p>
      ) : null}
      {own.length === 1 ? (
        // Plain lines, not a card: a card here stacked a third box on the next step and the table.
        <dl className="space-y-1 px-2 text-sm">
          <dt className="font-medium">
            {t("competitors.yourPages", { count: own.length })}
          </dt>
          {own.map((row) => (
            <dd
              key={row.id}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1"
            >
              <SeoPageLink url={row.url} />
              {renderOwnMetrics(row)}
            </dd>
          ))}
        </dl>
      ) : own.length > 1 ? (
        <details className="px-2 text-sm">
          <SeoFoldSummary className="justify-start gap-2 py-1">
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-medium">
                {t("competitors.yourPages", { count: own.length })}
              </span>
              {ownLead && ownLead.referringDomains !== null ? (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {t("competitors.yourSiteSummary", {
                    count: ownLead.referringDomains,
                    page:
                      (siteUrl ? seoPagePath(ownLead.url, siteUrl) : null) ??
                      ownLead.url,
                  })}
                </span>
              ) : null}
            </span>
          </SeoFoldSummary>
          <dl className="mt-1 space-y-1.5 pb-1 text-sm">
            {own.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"
              >
                <dt className="min-w-0">
                  <SeoPageLink url={row.url} site={siteUrl} />
                </dt>
                <dd className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  {renderOwnMetrics(row)}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
      {/* A list of sites alone had no next step. The row opens the strategy actions, as the Agent row does. */}
      {rows.length
        ? strategyActions.map(({ count, places }) => (
            <SeoNextStepRow
              key={places ? "places" : "strategy"}
              onClick={() => model.showStrategy(places)}
            >
              {t("competitors.nextActions", {
                count,
                places: places ? "yes" : "no",
              })}
            </SeoNextStepRow>
          ))
        : null}
      {/* The filters stand directly on the table they narrow. */}
      <SeoSearchCompetitorsFilters
        search={model.competitorSearch}
        onSearchChange={model.setCompetitorSearch}
        filters={effectiveFacets}
        onChange={(next) => {
          setFacets(next);
          setExpanded(false);
        }}
        siteFilter={activeFilter}
        onSiteFilterChange={(next) => {
          setSiteFilter(next);
          setExpanded(false);
        }}
        filterable={filterable}
        allCount={sites.length}
        confirmedCount={confirmedSites.length}
        keywordOptions={keywordOptions}
        pageOptions={pageOptions}
        siteUrl={siteUrl}
        hasRankData={shown.rank}
        hasLinkedSites={hasLinkedSites}
        totalCount={sites.length}
        filteredCount={listedSites.length}
      />
      {rows.length ? (
        <div className={HOLDER_ITEM_CLASS}>
          <Table className={SEO_COMPACT_ROWS_CLASS}>
            {/* A lone "Site" header names what every row already shows. */}
            <TableHeader
              className={cn(
                !(shown.rank || shown.backlinks || shown.domains) && "sr-only",
              )}
            >
              <TableRow>
                {sortHead("site", t("competitors.site"))}
                {shown.rank
                  ? sortHead("rank", t("competitors.rank"), "text-right")
                  : null}
                {shown.backlinks
                  ? sortHead(
                      "backlinks",
                      t("competitors.backlinks"),
                      "text-right",
                    )
                  : null}
                {shown.domains
                  ? sortHead(
                      "domains",
                      t("competitors.domainsShort"),
                      "text-right",
                    )
                  : null}
                <TableHead className="w-10">
                  <span className="sr-only">{t("manage")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ host, lead: row, pages, keywords, displayRank }) => {
                const compare =
                  row.role === "competitor" && Boolean(model.data.auditId);
                const toggle =
                  model.data.availableActions.canEdit &&
                  row.role === "competitor" &&
                  (row.canConfirm || row.confirmed);
                const isRootPage = seoPagePath(row.url, row.url) === "/";
                const pagesOpen = Boolean(expandedHosts[host]);
                const warning = caution(row);
                const orderedKeywords = orderCompetitorKeywords(
                  keywords,
                  effectiveFacets.keyword,
                );
                const shownKeywords = orderedKeywords.slice(0, 3);
                const extraKeywordCount = Math.max(
                  0,
                  orderedKeywords.length - shownKeywords.length,
                );
                const activeKwKey =
                  effectiveFacets.keyword === "all"
                    ? null
                    : competitorKeywordKey(effectiveFacets.keyword);
                return (
                  <TableRow key={row.id}>
                    <TableCell className="min-w-56 whitespace-normal">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-medium">
                          <SeoPageLink
                            url={isRootPage ? row.url : seoSiteOrigin(row.url)}
                            label={host}
                          />
                        </span>
                        {warning && pages.length === 1 ? (
                          <SeoState>{warning}</SeoState>
                        ) : null}
                        {mixed && !isChosenCompetitor(row) ? (
                          <SeoState tooltip={t("tooltips.serpSuggested")}>
                            {t("competitors.suggested")}
                          </SeoState>
                        ) : null}
                      </div>
                      {!isRootPage ||
                      shownKeywords.length > 0 ||
                      pages.length > 1 ? (
                        <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                          {!isRootPage ? (
                            /* The site is the line above: the exact ranking page shows as its clickable path. */
                            <SeoPageLink
                              url={row.url}
                              site={row.url}
                              clamp
                              quiet
                            />
                          ) : null}
                          {warning && pages.length > 1 ? (
                            <SeoState>{warning}</SeoState>
                          ) : null}
                          {shownKeywords.map((entry, index) => {
                            const selected =
                              activeKwKey ===
                              competitorKeywordKey(entry.keyword);
                            const kwTooltip =
                              entry.position !== null
                                ? t("tooltips.serpKeywordFilter", {
                                    position: format.number(entry.position),
                                    keyword: entry.keyword,
                                  })
                                : t("tooltips.serpKeywordFilterUnranked", {
                                    keyword: entry.keyword,
                                  });
                            return (
                              <Fragment key={entry.keyword}>
                                {!isRootPage || index > 0 ? dot : null}
                                <SeoTooltip content={kwTooltip}>
                                  <button
                                    type="button"
                                    aria-pressed={selected}
                                    onClick={() =>
                                      toggleKeyword(entry.keyword, selected)
                                    }
                                    className={cn(
                                      "focus-visible:ring-ring hover:text-foreground inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm underline-offset-4 transition-colors outline-none hover:underline focus-visible:ring-2",
                                      selected
                                        ? "text-foreground font-medium underline"
                                        : "text-muted-foreground",
                                    )}
                                  >
                                    <span className="truncate">
                                      {entry.keyword}
                                    </span>
                                    {entry.position !== null ? (
                                      <span className="shrink-0 tabular-nums">
                                        #{entry.position}
                                      </span>
                                    ) : null}
                                  </button>
                                </SeoTooltip>
                              </Fragment>
                            );
                          })}
                          {extraKeywordCount > 0 ? (
                            <span className="tabular-nums">
                              {t("competitors.filter.moreKeywords", {
                                count: extraKeywordCount,
                              })}
                            </span>
                          ) : null}
                          {pages.length > 1 ? (
                            <>
                              {!isRootPage || shownKeywords.length > 0
                                ? dot
                                : null}
                              <SeoTooltip
                                content={t("tooltips.serpPagesToggle", {
                                  count: pages.length,
                                })}
                              >
                                <button
                                  type="button"
                                  aria-expanded={pagesOpen}
                                  onClick={() => toggleHostPages(host)}
                                  className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex cursor-pointer items-center gap-0.5 rounded-sm tabular-nums transition-colors outline-none focus-visible:ring-2"
                                >
                                  <span>
                                    {t("competitors.pageCount", {
                                      count: pages.length,
                                    })}
                                  </span>
                                  <ChevronDown
                                    aria-hidden
                                    className={cn(
                                      "size-3 transition-transform duration-150 ease-out motion-reduce:transition-none",
                                      pagesOpen && "rotate-180",
                                    )}
                                  />
                                </button>
                              </SeoTooltip>
                            </>
                          ) : null}
                        </div>
                      ) : null}
                      {row.exclusionReason ? (
                        <p className="text-muted-foreground mt-2 text-sm">
                          {row.exclusionReason}
                        </p>
                      ) : null}
                      {pages.length > 1 && pagesOpen ? (
                        <ul className="border-border text-muted-foreground mt-2 space-y-1.5 border-l pl-3 text-xs">
                          {pages.slice(1).map((page) => (
                            <li key={page.id}>
                              <SeoPageLink
                                url={page.url}
                                site={page.url}
                                clamp
                                quiet
                              />
                              {facts(page) ? (
                                <p className="tabular-nums">{facts(page)}</p>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </TableCell>
                    {shown.rank ? (
                      <TableCell
                        className="text-right tabular-nums"
                        data-label={t("competitors.rank")}
                      >
                        {displayRank === null ? (
                          number(displayRank)
                        ) : (
                          <SeoRankPill position={displayRank} />
                        )}
                      </TableCell>
                    ) : null}
                    {shown.backlinks ? (
                      <TableCell
                        className={cn(
                          "text-right tabular-nums",
                          row.backlinks === 0 && "text-muted-foreground",
                        )}
                        data-label={t("competitors.backlinks")}
                      >
                        {number(row.backlinks)}
                      </TableCell>
                    ) : null}
                    {shown.domains ? (
                      <TableCell
                        className={cn(
                          "text-right tabular-nums",
                          // A measured 0 stays on a desktop, in the quiet colour: the sites with links stand out of
                          // the column. A phone row drops it: "Linking sites 0" on most rows was the most read text.
                          // Important: the compact phone row sets every value cell to flex with a stronger rule.
                          row.referringDomains === 0 &&
                            "text-muted-foreground max-sm:hidden!",
                        )}
                        // A phone row has no column head: the short name keeps both values on one line.
                        data-label={t("competitors.domainsShort")}
                      >
                        {/* A plain number: one site with many links made every other bar empty. */}
                        {number(row.referringDomains)}
                      </TableCell>
                    ) : null}
                    <TableCell className="text-right">
                      {/* One menu per row: two buttons made the table wider than its card. No action, no trigger. */}
                      {compare || toggle ? (
                        <SeoRowMenu
                          label={t("competitors.rowActions", { url: row.url })}
                        >
                          {compare ? (
                            <DropdownMenuItem
                              onSelect={() =>
                                model.openChat(
                                  t("competitors.compareDraft", {
                                    url: row.url,
                                  }),
                                )
                              }
                            >
                              <SeoAgentMark className="size-4" />
                              {t("competitors.compare")}
                            </DropdownMenuItem>
                          ) : null}
                          {toggle ? (
                            <DropdownMenuItem
                              disabled={model.pending}
                              onSelect={() => void model.toggleCompetitor(row)}
                            >
                              {t(
                                row.confirmed
                                  ? "competitors.unconfirm"
                                  : "competitors.confirm",
                              )}
                            </DropdownMenuItem>
                          ) : null}
                        </SeoRowMenu>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {(paidOff && (!shown.rank || !shown.backlinks)) || hidden.length ? (
            // Missing numbers say why: paid data off, or not measured yet.
            <p className="text-muted-foreground border-t px-4 py-2 text-xs">
              {paidOff && (!shown.rank || !shown.backlinks)
                ? t("competitors.paidOff")
                : t("unmeasuredColumns", { columns: format.list(hidden) })}
            </p>
          ) : null}
        </div>
      ) : platforms.length && !facetsActive ? null : (
        <SeoEmpty
          // A search or filter with no match does not mean there are no competitors.
          title={t(
            facetsActive
              ? "competitors.filter.noFilterMatch"
              : model.competitorSearch
                ? "competitors.noMatch"
                : "competitors.empty",
          )}
          description={
            model.competitorSearch || facetsActive
              ? undefined
              : t(
                  model.data.availableActions.canRequestAnalysis
                    ? "competitors.emptyBody"
                    : "competitors.emptyBodyOff",
                )
          }
        />
      )}
      {listedSites.length > visible &&
      !model.competitorSearch &&
      !facetsActive ? (
        <SeoShowMore
          more={t("competitors.more", {
            count: listedSites.length - visible,
          })}
          expanded={expanded}
          onToggle={() => setExpanded((open) => !open)}
        />
      ) : null}
      {platforms.length ? (
        // In the results, but no rival: closed, grouped by domain so repeat YouTube/forum URLs stay scannable.
        <details className={cn(HOLDER_ITEM_CLASS, "px-4 py-2 text-sm")}>
          {/* The help shows while closed: next to "Show N more competitors" the count alone read as more of the same. */}
          <SeoFoldSummary className="gap-3 py-1">
            <span className="min-w-0 flex-1">
              <span className="block font-medium">
                {t("competitors.platforms", { count: platforms.length })}
              </span>
              <span className="text-muted-foreground block text-xs">
                {t("competitors.platformsHelp")}
              </span>
            </span>
          </SeoFoldSummary>
          <div className="mt-2 border-t pt-2.5 pb-1">
            <ul className="divide-y rounded-md border">
              {[...platforms]
                .sort((a, b) => b.pages.length - a.pages.length)
                .map((site) => {
                  const positions = site.pages
                    .map((page) => page.rank)
                    .filter((pos): pos is number => pos !== null);
                  const bestPosition = positions.length
                    ? Math.min(...positions)
                    : null;
                  if (site.pages.length === 1) {
                    const [onlyPage] = site.pages;
                    return (
                      <li key={site.host} className="px-3 py-2">
                        <SeoPageLink url={onlyPage.url} />
                        {facts(onlyPage) ? (
                          <p className="text-muted-foreground text-xs tabular-nums">
                            {facts(onlyPage)}
                          </p>
                        ) : null}
                      </li>
                    );
                  }
                  return (
                    <li key={site.host} className="px-3 py-2">
                      <details>
                        <SeoFoldSummary className="min-h-8 gap-3 py-0.5 text-sm">
                          <span className="flex min-w-0 flex-1 items-baseline justify-between gap-3">
                            <span className="min-w-0 truncate font-medium">
                              {site.host}
                            </span>
                            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                              {[
                                t("pages.count", { count: site.pages.length }),
                                bestPosition !== null
                                  ? t("competitors.positionOf", {
                                      rank: format.number(bestPosition, {
                                        maximumFractionDigits: 0,
                                      }),
                                    })
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </span>
                        </SeoFoldSummary>
                        <ul className="mt-2 space-y-1.5 border-t pt-2">
                          {site.pages.map((page) => (
                            <li key={page.id}>
                              <SeoPageLink url={page.url} />
                              {facts(page) ? (
                                <p className="text-muted-foreground text-xs tabular-nums">
                                  {facts(page)}
                                </p>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </details>
                    </li>
                  );
                })}
            </ul>
          </div>
        </details>
      ) : null}
    </SeoSection>
  );
}
