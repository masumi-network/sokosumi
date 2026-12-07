"use client";

import { ChevronDown } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import {
  competitorKeywordOptions,
  competitorPageOptions,
  competitorSites,
  DEFAULT_SEO_COMPETITOR_FACETS,
  filterAndSortCompetitorSites,
  hasActiveCompetitorFacets,
  type SeoCompetitorFacetFilters,
  type SeoCompetitorSite,
  seoSiteOrigin,
} from "./seo-competitors-model";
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
  SeoDate,
  SeoEmpty,
  SeoFoldSummary,
  SeoNextStepRow,
  SeoPageLink,
  SeoSection,
  SeoShowMore,
  SeoSource,
  SeoState,
  seoFoldCount,
  seoPagePath,
  seoSiteUrl,
} from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const COMPETITOR_FILTERS = ["all", "confirmed"] as const;
type CompetitorFilter = (typeof COMPETITOR_FILTERS)[number];

export function SeoCompetitors({
  model,
  hideInlineSearch = false,
}: {
  model: SeoWorkspaceModel;
  hideInlineSearch?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  // The reader's own pages are not competitors: they sit in a compact summary above the table.
  const own = model.filteredCompetitors.filter((row) => row.role === "page");
  const all = model.filteredCompetitors.filter((row) => row.role !== "page");
  // One row per site, the sites the reader chose first; video sites, forums and help pages are apart.
  const { sites, platforms } = competitorSites(all);
  const [expanded, setExpanded] = useState(false);
  const [expandedHosts, setExpandedHosts] = useState<Record<string, boolean>>(
    {},
  );
  const [siteFilter, setSiteFilter] = useState<CompetitorFilter>("all");
  const [facets, setFacets] = useState<SeoCompetitorFacetFilters>(
    DEFAULT_SEO_COMPETITOR_FACETS,
  );
  const toggleHostPages = (host: string) =>
    setExpandedHosts((current) => ({ ...current, [host]: !current[host] }));
  // A page the reader added and then stopped tracking came from no check.
  const chosen = (row: SeoCompetitorSite["lead"]) =>
    row.confirmed || row.source === "saved";
  const confirmedSites = sites.filter((site) => chosen(site.lead));
  const filterable =
    confirmedSites.length > 0 && confirmedSites.length < sites.length;
  const activeFilter: CompetitorFilter = filterable ? siteFilter : "all";
  const scopeSites = activeFilter === "confirmed" ? confirmedSites : sites;
  const keywordOptions = competitorKeywordOptions(scopeSites);
  const pageOptions = competitorPageOptions(scopeSites);
  const effectiveFacets: SeoCompetitorFacetFilters = {
    ...facets,
    keyword:
      facets.keyword !== "all" &&
      keywordOptions.some(
        (option) =>
          option.keyword.normalize("NFKC").toLowerCase() ===
          facets.keyword.normalize("NFKC").toLowerCase(),
      )
        ? facets.keyword
        : "all",
    pageUrl:
      facets.pageUrl !== "all" &&
      pageOptions.some((option) => option.pageUrl === facets.pageUrl)
        ? facets.pageUrl
        : "all",
  };
  const listedSites = filterAndSortCompetitorSites(scopeSites, effectiveFacets);
  const facetsActive = hasActiveCompetitorFacets(effectiveFacets);
  const hasLinkedSites = scopeSites.some(
    (site) => (site.lead.referringDomains ?? 0) > 0,
  );
  // A search or facet filter already narrows the list; it shows every match.
  const visible = seoFoldCount(listedSites.length);
  const rows =
    expanded || model.competitorSearch || facetsActive
      ? listedSites
      : listedSites.slice(0, visible);
  const number = (value: number | null) =>
    value === null ? t("none") : format.number(value);
  const time = (value: string | Date | null) =>
    value ? new Date(value).getTime() : 0;
  const dated = model.data.competitors
    .filter((row) => row.role !== "page" && row.observationId && row.observedAt)
    .sort((a, b) => time(b.observedAt) - time(a.observedAt));
  const newest = dated.at(0);
  const day = (value: string | Date | null) =>
    value ? format.dateTime(new Date(value), { dateStyle: "medium" }) : "";
  const oldest = dated.at(-1)?.observedAt ?? null;
  const firstDay = day(oldest);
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
  // A column no row has measured only repeats "Not available"; name it once instead.
  const shown = {
    rank: all.some((row) => row.rank !== null),
    backlinks: all.some((row) => row.backlinks !== null),
    domains: all.some((row) => row.referringDomains !== null),
  };
  // The check reads no backlink count for a competitor, so the line under the table does not name that column.
  const hidden = [
    shown.rank ? null : t("competitors.rank"),
    shown.domains ? null : t("competitors.domainsShort"),
  ].filter((label): label is string => label !== null);
  const paidOff = model.data.availableActions.canUsePaidSearchData !== true;
  // The badge tells a found page from a chosen one; in a list of found pages only, the line above says it once.
  const mixed =
    activeFilter === "all" && all.some(chosen) && !all.every(chosen);
  // The numbers of one page, for the lines under a site and in the platform list.
  const facts = (row: SeoCompetitorSite["lead"]) =>
    [
      row.rank === null
        ? null
        : t("competitors.positionOf", { rank: row.rank }),
      row.referringDomains === null
        ? null
        : t("competitors.domainsOf", { count: row.referringDomains }),
    ]
      .filter(Boolean)
      .join(" · ");
  // The actions of the keyword strategy come from these results (a list to get on, a forum to post in).
  const strategyActions = seoStrategyRows(model.data.strategy);
  const siteUrl = seoSiteUrl(model.data);
  const ownLead = own.reduce<SeoCompetitorSite["lead"] | null>((best, row) => {
    if (!best) return row;
    return (row.referringDomains ?? -1) > (best.referringDomains ?? -1)
      ? row
      : best;
  }, null);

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
          {/* The unfiltered list: a search that matches nothing keeps the menu, so a failed copy can finish. */}
          {competitorSites(
            model.data.competitors.filter((row) => row.role !== "page"),
          ).sites.length ? (
            <SeoExportMenu
              name="competitors"
              titleKey="competitors.title"
              workspace={model.data}
              table={(report) => seoCompetitorsExport(listedSites, report)}
              empty={!listedSites.length}
            />
          ) : null}
          {model.data.availableActions.canEdit ? (
            <SeoAddButton
              label={t("competitors.add")}
              lead={!rows.length}
              onClick={() => model.setDialog("competitor")}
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
      {/* A list that shows every site needs no filter. Suppressed when the parent tab renders a unified search bar. */}
      {!hideInlineSearch &&
      (sites.length > visible || model.competitorSearch) ? (
        <div className="px-2 pb-3">
          <Label htmlFor="seo-competitor-search" className="sr-only">
            {t("search")}
          </Label>
          <Input
            id="seo-competitor-search"
            type="search"
            value={model.competitorSearch}
            onChange={(event) => model.setCompetitorSearch(event.target.value)}
            placeholder={t("competitors.searchPlaceholder")}
          />
        </div>
      ) : null}
      {own.length === 1 ? (
        <dl className={cn(HOLDER_ITEM_CLASS, "space-y-1 px-4 py-3 text-sm")}>
          <dt className="font-medium">
            {t("competitors.yourPages", { count: own.length })}
          </dt>
          {own.map((row) => (
            <dd
              key={row.id}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1"
            >
              <SeoPageLink url={row.url} />
              {row.backlinks !== null || row.referringDomains !== null ? (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {row.referringDomains === null
                    ? `${t("competitors.backlinks")}: ${number(row.backlinks)}`
                    : t("competitors.domainsOf", {
                        count: row.referringDomains,
                      })}
                </span>
              ) : null}
              {row.observationId &&
              row.observationId !== newest?.observationId ? (
                <SeoSource
                  workspace={model.data}
                  observationId={row.observationId}
                />
              ) : null}
            </dd>
          ))}
        </dl>
      ) : own.length > 1 ? (
        <details className={cn(HOLDER_ITEM_CLASS, "px-4 py-2 text-sm")}>
          <SeoFoldSummary className="justify-between gap-2 py-1">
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
          <dl className="mt-2 space-y-1.5 border-t pt-2.5 pb-1 text-sm">
            {own.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"
              >
                <dt className="min-w-0">
                  <SeoPageLink url={row.url} site={siteUrl} />
                </dt>
                <dd className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  {row.backlinks !== null || row.referringDomains !== null ? (
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {/* One link number, in the words of the competitor rows: the sites that link. The link count shows only without it. */}
                      {row.referringDomains === null
                        ? `${t("competitors.backlinks")}: ${number(row.backlinks)}`
                        : t("competitors.domainsOf", {
                            count: row.referringDomains,
                          })}
                    </span>
                  ) : null}
                  {row.observationId &&
                  row.observationId !== newest?.observationId ? (
                    <SeoSource
                      workspace={model.data}
                      observationId={row.observationId}
                    />
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
      {filterable ? (
        <div className="flex px-2">
          <fieldset
            className={cn(
              SEGMENTED_CONTROL_CLASS_NAME,
              "min-w-0 overflow-x-auto",
            )}
          >
            <legend className="sr-only">{t("competitors.filter.label")}</legend>
            {COMPETITOR_FILTERS.map((key) => {
              const count =
                key === "confirmed" ? confirmedSites.length : sites.length;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={activeFilter === key}
                  data-state={activeFilter === key ? "on" : "off"}
                  className={cn(
                    SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                    "flex-none max-sm:h-10",
                  )}
                  onClick={() => {
                    if (key === activeFilter) return;
                    setSiteFilter(key);
                    setExpanded(false);
                  }}
                >
                  {t(`competitors.filter.${key}`)}
                  <span className="tabular-nums">{count}</span>
                </button>
              );
            })}
          </fieldset>
        </div>
      ) : null}
      <SeoSearchCompetitorsFilters
        filters={effectiveFacets}
        onChange={(next) => {
          setFacets(next);
          setExpanded(false);
        }}
        keywordOptions={keywordOptions}
        pageOptions={pageOptions}
        siteUrl={siteUrl}
        hasRankData={shown.rank}
        hasLinkedSites={hasLinkedSites}
        totalCount={scopeSites.length}
        filteredCount={listedSites.length}
      />
      {/* A list of sites alone had no next step. The row opens the strategy actions, as the Agent row does. */}
      {rows.length && strategyActions.count ? (
        <SeoNextStepRow onClick={model.showStrategy}>
          {t("competitors.nextActions", {
            count: strategyActions.count,
            places: strategyActions.places ? "yes" : "no",
          })}
        </SeoNextStepRow>
      ) : null}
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
                <TableHead>{t("competitors.site")}</TableHead>
                {shown.rank ? (
                  <TableHead className="text-right">
                    {t("competitors.rank")}
                  </TableHead>
                ) : null}
                {shown.backlinks ? (
                  <TableHead className="text-right">
                    {t("competitors.backlinks")}
                  </TableHead>
                ) : null}
                {shown.domains ? (
                  <TableHead className="text-right">
                    {t("competitors.domainsShort")}
                  </TableHead>
                ) : null}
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
                const activeKeywordKey =
                  effectiveFacets.keyword === "all"
                    ? null
                    : effectiveFacets.keyword.normalize("NFKC").toLowerCase();
                const orderedKeywords = activeKeywordKey
                  ? [
                      ...keywords.filter(
                        (entry) =>
                          entry.keyword.normalize("NFKC").toLowerCase() ===
                          activeKeywordKey,
                      ),
                      ...keywords.filter(
                        (entry) =>
                          entry.keyword.normalize("NFKC").toLowerCase() !==
                          activeKeywordKey,
                      ),
                    ]
                  : keywords;
                const shownKeywords = orderedKeywords.slice(0, 3);
                const extraKeywordCount = Math.max(
                  0,
                  orderedKeywords.length - shownKeywords.length,
                );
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
                        {pages.length > 1 ? (
                          <button
                            type="button"
                            aria-expanded={pagesOpen}
                            onClick={() => toggleHostPages(host)}
                            className="border-border text-muted-foreground hover:border-control-border hover:text-foreground focus-visible:ring-ring inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums transition-colors outline-none focus-visible:ring-2"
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
                        ) : null}
                      </div>
                      {!isRootPage ? (
                        <div className="mt-0.5">
                          {/* The site is the line above: the exact ranking page shows as its clickable path. */}
                          <SeoPageLink
                            url={row.url}
                            site={row.url}
                            clamp
                            quiet
                          />
                        </div>
                      ) : null}
                      {shownKeywords.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {shownKeywords.map((entry) => {
                            const selected =
                              effectiveFacets.keyword
                                .normalize("NFKC")
                                .toLowerCase() ===
                              entry.keyword.normalize("NFKC").toLowerCase();
                            return (
                              <button
                                key={entry.keyword}
                                type="button"
                                aria-pressed={selected}
                                onClick={() =>
                                  setFacets((current) => ({
                                    ...current,
                                    keyword: selected ? "all" : entry.keyword,
                                  }))
                                }
                                className={cn(
                                  "border-border focus-visible:ring-ring inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded-full border px-2 py-0.5 text-xs transition-colors outline-none focus-visible:ring-2",
                                  selected
                                    ? "border-transparent bg-secondary text-secondary-foreground font-medium"
                                    : "text-muted-foreground hover:border-control-border hover:text-foreground",
                                )}
                              >
                                <span className="truncate">
                                  {entry.keyword}
                                </span>
                                {entry.position !== null ? (
                                  <span className="shrink-0 tabular-nums opacity-75">
                                    #{entry.position}
                                  </span>
                                ) : null}
                              </button>
                            );
                          })}
                          {extraKeywordCount > 0 ? (
                            <span className="text-muted-foreground text-xs tabular-nums">
                              {t("competitors.filter.moreKeywords", {
                                count: extraKeywordCount,
                              })}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                      {mixed && !chosen(row) ? (
                        <div className="mt-1">
                          <SeoState>{t("competitors.suggested")}</SeoState>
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
                              {t("competitors.compare")}
                            </DropdownMenuItem>
                          ) : null}
                          {toggle ? (
                            <DropdownMenuItem
                              disabled={model.pending}
                              onSelect={() => {
                                void model.toggleCompetitor(row);
                              }}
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
          {shown.rank && (
            <details className="border-t px-4 text-xs">
              <SeoFoldSummary className="text-muted-foreground py-3">
                {t("competitors.about")}
              </SeoFoldSummary>
              {/* Under the rows, on every width: a hint on the column head reaches no phone and no keyboard. */}
              <p className="text-muted-foreground pb-3">
                {t("competitors.rankHint")}
              </p>
            </details>
          )}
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
        // In the results, but no rival: closed, so the list above stays the list of competitors.
        <details className={cn(HOLDER_ITEM_CLASS, "px-4 py-2 text-sm")}>
          <SeoFoldSummary className="py-1 font-medium">
            {t("competitors.platforms", { count: platforms.length })}
          </SeoFoldSummary>
          <div className="mt-2 space-y-2 border-t pt-2.5 pb-1">
            <p className="text-muted-foreground text-xs">
              {t("competitors.platformsHelp")}
            </p>
            <ul className="space-y-2">
              {platforms.flatMap((site) =>
                site.pages.map((page) => (
                  <li key={page.id}>
                    <SeoPageLink url={page.url} />
                    {facts(page) ? (
                      <p className="text-muted-foreground text-xs tabular-nums">
                        {facts(page)}
                      </p>
                    ) : null}
                  </li>
                )),
              )}
            </ul>
          </div>
        </details>
      ) : null}
    </SeoSection>
  );
}
