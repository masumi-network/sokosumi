"use client";

import { RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
  SEGMENTED_CONTROL_ON_PANEL_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SEO_RESULT_LOCALE } from "@/i18n/seo-result-messages";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoDate } from "./seo-date";
import { seoDaySpan } from "./seo-day-span";
import { SeoExportMenu } from "./seo-export-menu";
import { seoKeywordsExport, seoKeywordsTableExport } from "./seo-export-model";
import {
  SEO_FILTER_COUNT_CLASS,
  SEO_FILTER_ROW_CLASS,
  SeoFilterField,
} from "./seo-filter-field";
import { SeoSelect } from "./seo-form-fields";
import { SeoConversionNote } from "./seo-keyword-conversion";
import { SeoKeywordIdeas } from "./seo-keyword-ideas";
import { SeoKeywordReach } from "./seo-keyword-reach";
import { SeoKeywordRow } from "./seo-keyword-row";
import {
  keywordPage,
  keywordSummary,
  workspaceKeywordGroups,
} from "./seo-keyword-rows-model";
import type { SeoIdeaFilter } from "./seo-keyword-shortlist";
import {
  defaultKeywordStatusFilter,
  filterKeywordsByStatus,
  formatKeywordSort,
  keywordStatusCounts,
  nextKeywordSort,
  orderKeywords,
  parseKeywordSort,
  SEO_KEYWORD_SORT_VALUES,
  SEO_KEYWORD_STATUS_FILTERS,
  type SeoKeywordSortKey,
  type SeoKeywordStatusFilter,
} from "./seo-keyword-sort";
import { SeoKeywordSuggestions } from "./seo-keyword-suggestions";
import { SEO_LIST_PAGE_SIZE } from "./seo-list-model";
import { seoOpenFixes, seoOverviewModel } from "./seo-overview-model";
import { SeoQueryFilter } from "./seo-query-filter";
import { seoRunsNameSpan } from "./seo-runs-model";
import {
  keywordSuggestions,
  normalizeQuery,
  searchConsoleIndex,
} from "./seo-search-model";
import {
  SEO_COMPACT_ROWS_CLASS,
  SEO_SEARCH_MIN_ROWS,
  SeoAddButton,
  SeoEmpty,
  SeoMetaLine,
  SeoNextStepRow,
  type SeoRankingsSection,
  SeoSection,
  SeoShowMore,
  SeoSource,
  seoMarketName,
  seoSectionClass,
} from "./seo-shared";
import { SeoSortHead } from "./seo-sort-head";
import { SeoStrategyFold } from "./seo-strategy";
import { seoStrategyGroupOf } from "./seo-strategy-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export function SeoKeywords({
  model,
  section = "keywords",
  ideaFilter,
  onIdeaFilterChange,
  onArticleIdeas,
}: {
  model: SeoWorkspaceModel;
  /** The list of the Rankings tab that shows. */
  section?: SeoRankingsSection;
  /** Controlled Ideas bucket filter shared with the Opportunity map. */
  ideaFilter?: SeoIdeaFilter;
  onIdeaFilterChange?: (next: SeoIdeaFilter) => void;
  /** Shows the Keywords list with the article ideas open. */
  onArticleIdeas?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  const sortId = useId();
  const dayOf = (value: string | Date | null) =>
    value ? format.dateTime(new Date(value), { dateStyle: "medium" }) : "";

  const { checked, ideas } = workspaceKeywordGroups(
    model.data,
    model.filteredKeywords,
  );
  const all = workspaceKeywordGroups(model.data);
  const summary = keywordSummary(all.checked);
  const [expanded, setExpanded] = useState(false);
  const [sortParam, setSortParam] = useQueryState(
    "keywordSort",
    parseAsStringLiteral(SEO_KEYWORD_SORT_VALUES).withOptions({
      history: "push",
    }),
  );
  const sort = parseKeywordSort(sortParam);
  const statusCounts = keywordStatusCounts(checked);
  const offeredStatuses = SEO_KEYWORD_STATUS_FILTERS.filter(
    (key) =>
      key === "all" ||
      (statusCounts[key] > 0 && statusCounts[key] < statusCounts.all),
  );
  const searching = Boolean(model.keywordSearch.trim());
  const chosenStatus =
    model.filters.keywordStatus ?? defaultKeywordStatusFilter(statusCounts);
  // Active search scans every tracked keyword so unranked matches are never hidden behind the Ranked default.
  const effectiveStatus: SeoKeywordStatusFilter = searching
    ? "all"
    : offeredStatuses.includes(chosenStatus)
      ? chosenStatus
      : "all";
  const showStatusFilter = !searching && offeredStatuses.length > 1;
  const statusFiltered = filterKeywordsByStatus(checked, effectiveStatus);
  const ordered = orderKeywords(statusFiltered, sort);
  const page = keywordPage(ordered, SEO_LIST_PAGE_SIZE);
  const rows =
    expanded || model.keywordSearch || effectiveStatus !== "all" || sort
      ? ordered.slice(
          0,
          expanded || model.keywordSearch ? ordered.length : SEO_LIST_PAGE_SIZE,
        )
      : page.rows;
  const remainingCount =
    expanded || model.keywordSearch
      ? 0
      : effectiveStatus !== "all" || sort
        ? Math.max(0, ordered.length - rows.length)
        : page.more;

  const queries = model.data.searchQueries;
  const averages = queries ? searchConsoleIndex(queries.rows) : null;
  const suggestions =
    model.data.keywords.length === 0 && model.data.availableActions.canEdit
      ? keywordSuggestions(model.filteredQueries)
      : [];
  const markets = new Set(
    model.data.keywords.map((row) => `${row.countryCode}:${row.languageCode}`),
  );
  const shown = {
    volume: checked.some((group) => group.volume !== null),
    difficulty: checked.some((group) => group.difficulty !== null),
    conversion: checked.some((group) => group.conversion !== null),
    position: !(
      all.checked.length > 0 &&
      all.checked.every(
        (group) => group.reads.length > 0 && group.best === null,
      )
    ),
    market: markets.size > 1 || !summary.read,
    priority: new Set(model.data.keywords.map((row) => row.priority)).size > 1,
  };
  const checkDays =
    !shown.position &&
    summary.oldest?.observedAt &&
    summary.newest?.observedAt &&
    dayOf(summary.oldest.observedAt) !== dayOf(summary.newest.observedAt)
      ? seoDaySpan(format, summary.oldest.observedAt, summary.newest.observedAt)
      : null;
  const strategy = model.data.strategy;
  const taskOf = (observationId: string | null) =>
    model.data.observations.find((item) => item.id === observationId)
      ?.sourceTaskId ?? null;
  const namedDays = taskOf(summary.newest?.observationId ?? null)
    ? seoRunsNameSpan(
        model.data,
        model.filters,
        summary.oldest?.observedAt ?? summary.newest?.observedAt,
        summary.newest?.observedAt,
      )
    : 0;
  const hidden = [shown.volume ? null : result("keywords.volume")].filter(
    (label): label is string => label !== null,
  );
  const paidOff = model.data.availableActions.canUsePaidSearchData !== true;
  const manyPages = model.data.scope.pageIds.length > 1;
  const [trendOpen, setTrendOpen] = useState<string | null>(null);
  const columns =
    2 +
    Number(shown.position) +
    Number(shown.market) +
    Number(shown.volume) +
    Number(shown.difficulty) +
    Number(shown.conversion) +
    Number(shown.priority);
  const first = model.data.keywords[0];
  // Scale volume bars against visible rows so small values aren't flattened into 1px slivers by a hidden outlier.
  const mostSearched = Math.max(0, ...rows.map((group) => group.volume ?? 0));
  const groupOf = seoStrategyGroupOf(model.data.strategy);
  const nameOf = (row: (typeof checked)[number]["lead"]) =>
    JSON.stringify([
      normalizeQuery(row.keyword),
      row.countryCode,
      row.languageCode,
    ]);
  const names = checked.map((group) => nameOf(group.lead));
  const repeated = new Set(
    names.filter((name, index) => names.indexOf(name) !== index),
  );
  const fixes =
    summary.read > 0 && summary.found === 0
      ? seoOpenFixes(seoOverviewModel(model.data)).length
      : 0;
  const bothLists = Boolean(model.keywordSearch) && section !== "competitors";
  const headSort = (key: SeoKeywordSortKey) => ({
    active: sort?.key === key,
    ascending: sort?.ascending ?? false,
    onSort: () =>
      void setSortParam(formatKeywordSort(nextKeywordSort(sort, key))),
  });
  const keywordColumnLabel = t(
    manyPages ? "keywords.keywordAndPage" : "keywords.keyword",
  );
  const mobileSortOptions = [
    { value: "default", label: t("keywords.sort.recommended") },
    {
      value: "keyword:asc",
      label: t("keywords.sort.az", { column: keywordColumnLabel }),
    },
    {
      value: "keyword:desc",
      label: t("keywords.sort.za", { column: keywordColumnLabel }),
    },
    ...(shown.position
      ? [
          {
            value: "position:asc",
            label: t("queries.sortBest", { column: t("keywords.position") }),
          },
          {
            value: "position:desc",
            label: t("queries.sortWorst", { column: t("keywords.position") }),
          },
        ]
      : []),
    ...(shown.volume
      ? [
          {
            value: "volume:desc",
            label: t("queries.sortHighest", { column: t("keywords.volume") }),
          },
          {
            value: "volume:asc",
            label: t("queries.sortLowest", { column: t("keywords.volume") }),
          },
        ]
      : []),
    ...(shown.difficulty
      ? [
          {
            value: "difficulty:asc",
            label: t("keywords.sort.easiest", {
              column: t("keywords.difficulty.title"),
            }),
          },
          {
            value: "difficulty:desc",
            label: t("keywords.sort.hardest", {
              column: t("keywords.difficulty.title"),
            }),
          },
        ]
      : []),
    ...(shown.conversion
      ? [
          {
            value: "conversion:desc",
            label: t("queries.sortHighest", {
              column: t("keywords.conversion.short"),
            }),
          },
          {
            value: "conversion:asc",
            label: t("queries.sortLowest", {
              column: t("keywords.conversion.short"),
            }),
          },
        ]
      : []),
  ];
  const newestObservationId = summary.newest?.observationId ?? null;
  const newestObservedDay = dayOf(summary.newest?.observedAt ?? null);
  const newestObservedYear = summary.newest?.observedAt
    ? new Date(summary.newest.observedAt).getFullYear()
    : null;
  const hasSearchBox =
    section === "keywords" &&
    (checked.length >= SEO_SEARCH_MIN_ROWS || Boolean(model.keywordSearch));

  return (
    <div className="space-y-5">
      <div className={seoSectionClass(bothLists || section === "keywords")}>
        <SeoSection
          title={
            // Out of every tracked keyword, as the Tracked tab and the All chip count; the meta line names the unread ones.
            summary.read
              ? result("keywords.summary", {
                  found: summary.found,
                  read: all.checked.length,
                })
              : t("keywords.title")
          }
          strong={summary.read > 0}
          actions={
            <div className="flex items-center gap-1">
              {/* The named action first, the menu of the table last: every header keeps the three dots at the right edge. */}
              {model.data.availableActions.canEdit ? (
                <SeoAddButton
                  label={t("keywords.addButton")}
                  lead={!rows.length}
                  onClick={() => model.setDialog("keyword")}
                />
              ) : null}
              {all.checked.length ? (
                <SeoExportMenu
                  name="keywords"
                  titleKey="keywords.title"
                  workspace={model.data}
                  table={(report) => seoKeywordsExport(ordered, report)}
                  tableCopy={(report) =>
                    seoKeywordsTableExport(ordered, report)
                  }
                  empty={!ordered.length}
                />
              ) : null}
            </div>
          }
        >
          {summary.read ? (
            <SeoMetaLine
              className="px-2 pb-1 text-sm"
              items={[
                [
                  "notChecked",
                  all.checked.length > summary.read
                    ? result("keywords.notCheckedYet", {
                        count: all.checked.length - summary.read,
                      })
                    : null,
                ],
                [
                  "firstPage",
                  summary.found
                    ? result("keywords.firstPage", { count: summary.firstPage })
                    : null,
                ],
                [
                  "market",
                  !shown.market && first
                    ? seoMarketName(
                        SEO_RESULT_LOCALE,
                        first.countryCode,
                        first.languageCode,
                      )
                    : null,
                ],
                [
                  "check",
                  summary.newest ? (
                    <SeoSource
                      workspace={model.data}
                      observationId={summary.newest.observationId}
                      named={Boolean(namedDays)}
                    >
                      {namedDays ? (
                        result("keywords.checks", { count: namedDays })
                      ) : checkDays ? (
                        result("competitors.checkedBetween", checkDays)
                      ) : (
                        <>
                          {result("keywords.readOn")}{" "}
                          <SeoDate
                            report
                            day
                            value={summary.newest.observedAt}
                          />
                        </>
                      )}
                    </SeoSource>
                  ) : null,
                ],
              ]}
            />
          ) : null}
          {fixes ? (
            <SeoNextStepRow
              onClick={() => {
                void model.setFilters({ tab: "actions" });
              }}
            >
              {t("keywords.nextFixes", { count: fixes })}
            </SeoNextStepRow>
          ) : null}
          {showStatusFilter || sort || hasSearchBox ? (
            <div
              className={cn(SEO_FILTER_ROW_CLASS, "pb-1 sm:justify-between")}
            >
              {showStatusFilter ? (
                <SeoFilterField
                  label={t("filterLabels.status")}
                  className="max-w-full items-start"
                >
                  <fieldset
                    className={cn(
                      SEGMENTED_CONTROL_CLASS_NAME,
                      SEGMENTED_CONTROL_ON_PANEL_CLASS_NAME,
                      "scroll-edge-x max-w-full min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
                    )}
                  >
                    <legend className="sr-only">
                      {t("keywords.statusFilter.label")}
                    </legend>
                    {offeredStatuses.map((key) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={effectiveStatus === key}
                        data-state={effectiveStatus === key ? "on" : "off"}
                        className={cn(
                          SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                          "flex-none max-sm:h-10",
                        )}
                        onClick={() => {
                          void model.setFilters({
                            tab: "keywords",
                            keywords: "tracked",
                            keywordStatus: key,
                          });
                          setExpanded(false);
                        }}
                      >
                        {t(`keywords.statusFilter.${key}`)}
                        <span className={SEO_FILTER_COUNT_CLASS}>
                          {statusCounts[key]}
                        </span>
                      </button>
                    ))}
                  </fieldset>
                </SeoFilterField>
              ) : (
                <span />
              )}
              <div className="flex flex-wrap items-center gap-2 sm:min-h-10">
                {hasSearchBox ? (
                  <SeoQueryFilter
                    model={model}
                    rows={checked.length}
                    mode="keywords"
                  />
                ) : null}
                {sort ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0"
                    onClick={() => void setSortParam(null)}
                  >
                    <RotateCcw />
                    {t("keywords.sort.reset")}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {rows.length ? (
            <>
              {/* Stacked rows hide the sortable header on a phone; sort from here instead. */}
              {ordered.length > 1 ? (
                <div className="flex items-center gap-2 px-2 pb-1 sm:hidden">
                  <label
                    htmlFor={sortId}
                    className="text-muted-foreground shrink-0 text-xs font-medium"
                  >
                    {t("queries.sortBy")}
                  </label>
                  <div className="min-w-0 flex-1">
                    <SeoSelect
                      id={sortId}
                      value={sortParam ?? "default"}
                      onValueChange={(value) => {
                        const matched = SEO_KEYWORD_SORT_VALUES.find(
                          (option) => option === value,
                        );
                        void setSortParam(matched ?? null);
                      }}
                      options={mobileSortOptions}
                      triggerClassName="bg-background border-control-border h-10 rounded-lg px-2.5 text-xs font-medium shadow-none"
                    />
                  </div>
                </div>
              ) : null}
              <div className={HOLDER_ITEM_CLASS}>
                <Table
                  className={cn(
                    SEO_COMPACT_ROWS_CLASS,
                    "sm:[&_th]:px-2.5 sm:[&_td]:px-2.5 [&_th]:py-2 [&_th]:align-bottom [&_th]:text-xs [&_th]:whitespace-normal [&_th]:text-balance [&_th>button]:[text-align:inherit]",
                  )}
                >
                  <TableHeader>
                    <TableRow>
                      <SeoSortHead
                        className="sm:w-auto"
                        label={t(
                          manyPages
                            ? "keywords.keywordAndPage"
                            : "keywords.keyword",
                        )}
                        {...headSort("keyword")}
                      />
                      {shown.market ? (
                        <TableHead>{t("keywords.market")}</TableHead>
                      ) : null}
                      {shown.position ? (
                        <SeoSortHead
                          className="sm:w-36"
                          label={t("keywords.position")}
                          {...headSort("position")}
                        />
                      ) : null}
                      {shown.volume ? (
                        <SeoSortHead
                          className="text-right sm:w-20"
                          label={t("keywords.volume")}
                          {...headSort("volume")}
                        />
                      ) : null}
                      {shown.difficulty ? (
                        <SeoSortHead
                          className="sm:w-20"
                          label={t("keywords.difficulty.title")}
                          {...headSort("difficulty")}
                        />
                      ) : null}
                      {shown.conversion ? (
                        <SeoSortHead
                          // The table lets heads wrap; this one keeps its words on one line.
                          className="whitespace-nowrap!"
                          label={t("keywords.conversion.short")}
                          {...headSort("conversion")}
                        />
                      ) : null}
                      {shown.priority ? (
                        <TableHead>{t("keywords.priority")}</TableHead>
                      ) : null}
                      <TableHead className="w-10">
                        <span className="sr-only">
                          {t("queries.rowActions")}
                        </span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((group) => (
                      <SeoKeywordRow
                        key={group.lead.id}
                        group={group}
                        model={model}
                        shown={shown}
                        columns={columns}
                        manyPages={manyPages}
                        mostSearched={mostSearched}
                        skipPrimary={!repeated.has(nameOf(group.lead))}
                        newestObservationId={newestObservationId}
                        newestObservedDay={newestObservedDay}
                        newestObservedYear={newestObservedYear}
                        dayOf={dayOf}
                        queries={queries}
                        averages={averages}
                        strategyGroup={groupOf(group.lead)}
                        isOpen={trendOpen === group.lead.id}
                        onToggleOpen={() =>
                          setTrendOpen((open) =>
                            open === group.lead.id ? null : group.lead.id,
                          )
                        }
                      />
                    ))}
                  </TableBody>
                </Table>
                {shown.conversion ? <SeoConversionNote /> : null}
                {hidden.length && !paidOff ? (
                  <p className="text-muted-foreground border-t px-4 py-2 text-xs">
                    {result("unmeasuredColumns", {
                      columns: format.list(hidden),
                    })}
                  </p>
                ) : null}
              </div>
            </>
          ) : suggestions.length ? (
            <SeoKeywordSuggestions model={model} rows={suggestions} />
          ) : model.keywordSearch ? (
            <SeoEmpty title={t("keywords.noMatch")} />
          ) : ideas.length ? null : (
            <SeoEmpty
              title={t("keywords.empty")}
              description={t(
                model.data.availableActions.canRequestAnalysis
                  ? "keywords.emptyBody"
                  : "keywords.emptyBodyOff",
              )}
            />
          )}
          {remainingCount > 0 ? (
            <SeoShowMore
              more={t("keywords.more", { count: remainingCount })}
              expanded={expanded}
              onToggle={() => setExpanded((open) => !open)}
            />
          ) : null}
          <SeoStrategyFold
            model={model}
            dated={Boolean(
              strategy &&
                summary.newest &&
                (strategy.observationId === summary.newest.observationId ||
                  (taskOf(strategy.observationId) !== null &&
                    taskOf(strategy.observationId) ===
                      taskOf(summary.newest.observationId))),
            )}
          >
            <div className="-mx-2">
              <SeoKeywordReach strategy={strategy ?? null} />
            </div>
          </SeoStrategyFold>
        </SeoSection>
      </div>
      <div
        className={`space-y-6 ${seoSectionClass(bothLists || section === "ideas") ?? ""}`}
      >
        <SeoKeywordIdeas
          model={model}
          ideas={ideas}
          comparisonIdeas={all.ideas}
          filter={ideaFilter}
          onFilterChange={onIdeaFilterChange}
          onArticleIdeas={onArticleIdeas}
          showSearch={section === "ideas"}
        />
      </div>
    </div>
  );
}
