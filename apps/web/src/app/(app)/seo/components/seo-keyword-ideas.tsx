"use client";

import { ArrowUpRight, ChevronDown, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { parseAsStringLiteral, useQueryStates } from "nuqs";
import { useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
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
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SEO_RESULT_LOCALE } from "@/i18n/seo-result-messages";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoExportMenu } from "./seo-export-menu";
import { seoKeywordIdeasExport } from "./seo-export-model";
import {
  SEO_FILTER_COUNT_CLASS,
  SEO_FILTER_ROW_CLASS,
  SEO_FILTER_SLOT_CLASS,
  SeoFilterField,
} from "./seo-filter-field";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { SeoIdeaMovesStrip } from "./seo-idea-moves-strip";
import {
  SEO_DIFFICULTY_COLUMN_CLASS,
  SeoDifficultyCell,
} from "./seo-keyword-difficulty";
import { SeoKeywordDraftDetails } from "./seo-keyword-draft-details";
import {
  nextIdeaSort,
  SEO_IDEA_RECOMMENDED_VALUE,
  SEO_IDEA_SORT_OPTIONS,
  type SeoIdeaSort,
  type SeoIdeaSortKey,
} from "./seo-keyword-idea-sort";
import {
  SeoKeywordRecommendationHelp,
  SeoRecommendedBadge,
} from "./seo-keyword-recommendation-help";
import { type SeoKeywordGroup } from "./seo-keyword-rows-model";
import {
  type ActiveSeasonalStatus,
  type IdeaAssessment,
  MIN_GAIN_AT_3,
  type SeoIdeaFilter,
  type ShortlistCause,
  scrollToSeoContentMoves,
  seoIdeaExportName,
  seoIdeaMovesSummary,
  seoIdeaRowMovePills,
  seoIdeaSortEntries,
  seoIdeaTableView,
} from "./seo-keyword-shortlist";
import { SeoQueryFilter } from "./seo-query-filter";
import { normalizeQuery } from "./seo-search-model";
import { useSeasonalClock } from "./seo-seasonal-ideas-model";
import {
  SEO_COMPACT_ROWS_CLASS,
  SEO_KEYWORD_SECTIONS,
  SEO_RANKINGS_SECTIONS,
  SEO_SEARCH_MIN_ROWS,
  SeoBarNumber,
  SeoEmpty,
  SeoPageText,
  SeoSection,
  SeoShowMore,
  seoIsOnlyPrimary,
  seoMarketName,
} from "./seo-shared";
import { SeoSortHead } from "./seo-sort-head";
import { SeoTooltip } from "./seo-tooltip";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The column sort lives in the URL, so a shared link opens the same order. A sort also names the Ideas section:
 * an ideas-only audit opens on Ideas without a link, but a tracked idea makes Keywords the default.
 */
const IDEA_SORT_QUERY = {
  ideaSort: parseAsStringLiteral(
    SEO_IDEA_SORT_OPTIONS.map(({ value }) => value),
  ),
  keywords: parseAsStringLiteral(SEO_KEYWORD_SECTIONS),
  rankings: parseAsStringLiteral(SEO_RANKINGS_SECTIONS),
};

// Give the keyword column generous flexible width while keeping metric columns compact and aligned.
const SEO_IDEA_TABLE_CLASS = cn(
  "sm:max-md:[&_th]:px-3 sm:max-md:[&_td]:px-3",
  // Headings of one and two lines stand on one line at the foot of the header, small, so the rows lead. A button
  // centres wrapped text: the heading takes its column's side instead.
  "[&_th]:py-2 [&_th]:align-bottom [&_th]:text-xs [&_th]:text-balance [&_th>button]:[text-align:inherit]",
  // The sort arrow of a number heading stands in the cell padding after the label, out of the flow.
  "[&_th.text-right>button]:relative [&_th.text-right>button>span]:absolute [&_th.text-right>button>span]:-end-3.5 [&_th.text-right>button>span]:bottom-0.5",
);
const SEO_IDEA_NUMBER_CLASS = "text-right sm:w-24 sm:whitespace-normal";
const SEO_IDEA_GAIN_CLASS = "text-right sm:w-28 lg:w-32 sm:whitespace-normal";
const SEO_IDEA_DIFFICULTY_INDENT = "sm:ps-4!";
const SEO_IDEA_DIFFICULTY_CLASS = cn(
  SEO_DIFFICULTY_COLUMN_CLASS,
  SEO_IDEA_DIFFICULTY_INDENT,
  "sm:w-28 sm:whitespace-normal",
);
// The bar under a count hangs below the line, so the count reads on one line with the keyword and the values.
const SEO_IDEA_BAR_CELL_CLASS =
  "text-right tabular-nums [&>span]:relative [&>span>span]:absolute [&>span>span]:end-0 [&>span>span]:top-full [&>span>span]:mt-1";
const SEO_IDEA_ACTIONS_CLASS = "sm:w-20";
const SEO_IDEA_MOVE_PILL_CLASS =
  "hover:bg-accent focus-visible:ring-ring inline-flex min-h-6 items-center gap-1 rounded-full px-2 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none";

/**
 * Keywords a check found but read no position for: one row each, recommended ideas first, then the most extra
 * clicks at position 3. A column header sorts the whole matching list; the fold applies after the sort.
 */
export function SeoKeywordIdeas({
  model,
  ideas,
  comparisonIdeas = ideas,
  filter: controlledFilter,
  onFilterChange,
  onArticleIdeas,
  showSearch = true,
}: {
  model: SeoWorkspaceModel;
  ideas: SeoKeywordGroup[];
  comparisonIdeas?: SeoKeywordGroup[];
  filter?: SeoIdeaFilter;
  onFilterChange?: (next: SeoIdeaFilter) => void;
  /** Shows the audit's article ideas, the topics it found for a difficult keyword topic. */
  onArticleIdeas?: () => void;
  /** Whether to embed the toolbar search box (suppressed when hidden beside another section). */
  showSearch?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const [expanded, setExpanded] = useState(false);
  const [localFilter, setLocalFilter] = useState<SeoIdeaFilter | null>(null);
  const now = useSeasonalClock(Boolean(model.data.seasonalIdeas?.length));
  // `null` is the recommended order; a search keeps the sort, and the sort keeps the search.
  const [{ ideaSort }, setQuery] = useQueryStates(IDEA_SORT_QUERY, {
    history: "push",
  });
  const sort =
    SEO_IDEA_SORT_OPTIONS.find(({ value }) => value === ideaSort)?.sort ?? null;
  const setSort = (next: SeoIdeaSort | null) =>
    void setQuery(
      next
        ? {
            ideaSort: `${next.key}:${next.ascending ? "asc" : "desc"}`,
            keywords: "ideas",
            rankings: null,
          }
        : { ideaSort: null, rankings: null },
    );
  const sortId = useId();
  const keywordHeader = useRef<HTMLButtonElement>(null);
  const moves = seoIdeaMovesSummary(ideas, model.data.seasonalIdeas, now);
  function openContentMoves() {
    void model.setFilters?.({ tab: "actions", actions: "content" });
    scrollToSeoContentMoves();
  }
  if (!ideas.length) {
    if (Boolean(model.keywordSearch) && showSearch) {
      return (
        <SeoSection title={t("keywords.ideas.title", { count: 0 })} strong>
          <div className="flex justify-end px-2">
            <SeoQueryFilter
              model={model}
              rows={comparisonIdeas.length}
              mode="ideas"
            />
          </div>
          <SeoEmpty title={t("keywords.noMatch")} />
        </SeoSection>
      );
    }
    return moves.activeSeasonalCount > 0 ? (
      <SeoIdeaMovesStrip
        count={moves.activeSeasonalCount}
        seasonalOnly={moves.seasonalOnly}
        onOpen={openContentMoves}
      />
    ) : null;
  }
  // A search already narrows the list; it shows every match of the chosen filter.
  const view = seoIdeaTableView({
    ideas,
    comparisonIdeas,
    seasonalKeywords: moves.seasonalKeywords,
    actionLeadIds: moves.actionLeadIds,
    sort,
    requestedFilter: controlledFilter ?? localFilter ?? "all",
    expanded,
    keywordSearch: model.keywordSearch,
  });
  const assess = (group: SeoKeywordGroup) =>
    view.assessments.get(group.lead.id)!;
  if (
    !controlledFilter &&
    localFilter !== null &&
    !view.offered.includes(localFilter)
  ) {
    setLocalFilter("all");
    setExpanded(false);
  }
  const applyFilter = (next: SeoIdeaFilter) => {
    if (onFilterChange) onFilterChange(next);
    else setLocalFilter(next);
  };
  // A row names its page only when it is not the primary page: the header says "and its page" only when a row
  // names one. It reads every idea, so a sort does not rename the heading.
  const manyPages = model.data.scope.pageIds.length > 1;
  const pageNamed =
    manyPages &&
    comparisonIdeas.some(
      ({ lead }) => lead.pageUrl && !seoIsOnlyPrimary(model.data, lead.pageUrl),
    );
  const headSort = (key: SeoIdeaSortKey) => ({
    active: sort?.key === key,
    ascending: sort?.ascending ?? false,
    onSort: () => setSort(nextIdeaSort(sort, key)),
  });
  const sortOptions = [
    {
      value: SEO_IDEA_RECOMMENDED_VALUE,
      label: t("keywords.sort.recommended"),
    },
    ...seoIdeaSortEntries({
      keyword: t("keywords.keyword"),
      volume: view.shown.volume ? t("keywords.volume") : null,
      difficulty: view.shown.difficulty ? t("keywords.difficulty.title") : null,
      gain: view.shown.gain ? t("keywords.shortlist.gain") : null,
    }).map(({ value, key, column }) => ({
      value,
      label: t(key, { column }),
    })),
  ];
  const hasSearchBox =
    showSearch &&
    (comparisonIdeas.length >= SEO_SEARCH_MIN_ROWS ||
      Boolean(model.keywordSearch));
  const showSeasonalCount =
    moves.activeSeasonalIdeaCount > 0 &&
    (view.filter === "recommended" || view.filter === "all");
  return (
    <SeoSection
      title={t("keywords.ideas.title", { count: ideas.length })}
      // The three lists of the switch start with a title of one size.
      strong
      actions={
        // Every idea the search and the filter match, not only the rows in view, with the difficulty of each. The
        // file keeps the order on screen, so a column sort sorts the export too.
        <SeoExportMenu
          // The file of a filtered list says which ideas it holds.
          name={seoIdeaExportName(view.filter)}
          titleKey="keywords.ideas.name"
          workspace={model.data}
          table={(report) =>
            seoKeywordIdeasExport(view.listed, view.assessments, report)
          }
        />
      }
      // The one Track sentence: it names the next position check, so it has no place where none can run.
      // The Keywords list has none, because a check tracks its keywords from the start.
      description={
        <>
          {/* The label of an empty shortlist, so it reads at a glance; the sentence gives the reason. */}
          {view.difficult ? (
            <>
              <SeoTooltip content={t("tooltips.difficultTopic")}>
                <Badge
                  data-slot="badge"
                  variant="outline"
                  className="cursor-default align-text-bottom"
                >
                  {result("keywords.shortlist.badge")}
                </Badge>
              </SeoTooltip>{" "}
            </>
          ) : null}
          {seoShortlistSentence(
            result,
            view.priorityCount,
            view.cause,
            view.unmeasured,
          )}
          {/* A difficult topic sent the audit to look for article topics: the way to them. */}
          {view.difficult &&
          onArticleIdeas &&
          model.data.strategy?.articleIdeas?.length ? (
            <>
              {" "}
              <Button
                type="button"
                size="sm"
                variant="link"
                className="h-auto p-0 align-baseline"
                onClick={onArticleIdeas}
              >
                {/* A control: it follows the app language, like the filter. */}
                {t("keywords.shortlist.articleIdeas")}
              </Button>
            </>
          ) : null}
        </>
      }
    >
      {view.filterable || hasSearchBox || showSeasonalCount ? (
        // The worklist's segmented control and attached search box. On a phone the parts wrap cleanly.
        <div className={cn(SEO_FILTER_ROW_CLASS, "sm:justify-between")}>
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            {view.filterable ? (
              <SeoFilterField
                label={t("filterLabels.show")}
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
                    {t("keywords.ideas.filter.label")}
                  </legend>
                  {view.offered.map((key) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={view.filter === key}
                      data-state={view.filter === key ? "on" : "off"}
                      className={cn(
                        SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                        "flex-none max-sm:h-10",
                      )}
                      onClick={() => {
                        if (key === view.filter) return;
                        applyFilter(key);
                        setExpanded(false);
                      }}
                    >
                      {t(`keywords.ideas.filter.${key}`)}
                      <span className={SEO_FILTER_COUNT_CLASS}>
                        {view.counts[key]}
                      </span>
                    </button>
                  ))}
                </fieldset>
              </SeoFilterField>
            ) : null}
            {showSeasonalCount ? (
              <span
                className={cn(
                  SEO_FILTER_SLOT_CLASS,
                  "text-muted-foreground text-xs tabular-nums",
                )}
              >
                {t("keywords.ideas.includesSeasonal", {
                  count: moves.activeSeasonalIdeaCount,
                })}
              </span>
            ) : null}
          </div>
          {hasSearchBox ? (
            <div className={SEO_FILTER_SLOT_CLASS}>
              <SeoQueryFilter
                model={model}
                rows={comparisonIdeas.length}
                mode="ideas"
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {view.listed === view.ordered ||
      view.filter !== "needsAssessment" ? null : (
        <p className="text-muted-foreground px-2 text-sm">
          {t("keywords.ideas.filter.hint")}
        </p>
      )}
      <div className="flex items-start justify-between gap-2 px-2">
        <SeoKeywordRecommendationHelp />
        {/* Always in the layout, so the toolbar keeps its height; hidden and out of the tab order without a sort. */}
        <Button
          variant="ghost"
          size="sm"
          className={cn("hidden shrink-0 sm:inline-flex", !sort && "invisible")}
          disabled={!sort}
          aria-hidden={!sort || undefined}
          tabIndex={sort ? undefined : -1}
          onClick={() => {
            keywordHeader.current?.focus();
            setSort(null);
          }}
        >
          <RotateCcw />
          {t("keywords.sort.reset")}
        </Button>
      </div>
      {/* Stacked rows hide the sortable header on a phone; sort from here instead. */}
      <div className="px-2 sm:hidden">
        <SeoField id={sortId} label={t("queries.sortBy")}>
          <SeoSelect
            id={sortId}
            value={
              sort
                ? `${sort.key}:${sort.ascending ? "asc" : "desc"}`
                : SEO_IDEA_RECOMMENDED_VALUE
            }
            onValueChange={(value) =>
              setSort(
                SEO_IDEA_SORT_OPTIONS.find((option) => option.value === value)
                  ?.sort ?? null,
              )
            }
            options={sortOptions}
          />
        </SeoField>
      </div>
      <div className={HOLDER_ITEM_CLASS}>
        <Table className={cn(SEO_COMPACT_ROWS_CLASS, SEO_IDEA_TABLE_CLASS)}>
          <TableHeader>
            <TableRow>
              <SeoSortHead
                // The heading stands over the keyword, not over the chevron in its margin: the cell padding and
                // the 1.375rem indent of the rows.
                className="sm:ps-[2.375rem]! sm:whitespace-normal sm:max-md:ps-[2.125rem]!"
                label={t(
                  pageNamed ? "keywords.keywordAndPage" : "keywords.keyword",
                )}
                ref={keywordHeader}
                {...headSort("keyword")}
              />
              {view.shown.volume ? (
                <SeoSortHead
                  className={SEO_IDEA_NUMBER_CLASS}
                  label={t("keywords.volume")}
                  {...headSort("volume")}
                />
              ) : null}
              {view.shown.difficulty ? (
                <SeoSortHead
                  className={SEO_IDEA_DIFFICULTY_CLASS}
                  label={t("keywords.difficulty.title")}
                  {...headSort("difficulty")}
                />
              ) : null}
              {view.shown.gain ? (
                <SeoSortHead
                  className={SEO_IDEA_GAIN_CLASS}
                  label={t("keywords.shortlist.gain")}
                  {...headSort("gain")}
                />
              ) : null}
              <TableHead className={SEO_IDEA_ACTIONS_CLASS}>
                <span className="sr-only">{t("queries.rowActions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.rows.map((group) => (
              <SeoIdeaRow
                key={group.lead.id}
                assessment={assess(group)}
                group={group}
                model={model}
                shown={view.shown}
                manyMarkets={view.manyMarkets}
                manyPages={manyPages}
                mostSearched={view.mostSearched}
                hasContentMove={group.rows.some((row) =>
                  moves.contentMoveIds.has(row.id),
                )}
                seasonalStatus={
                  group.guidance
                    ? null
                    : (moves.seasonalByKeyword.get(
                        normalizeQuery(group.lead.keyword),
                      ) ?? null)
                }
                onOpenContentMoves={openContentMoves}
              />
            ))}
          </TableBody>
        </Table>
      </div>
      {moves.totalMovesCount > 0 ? (
        <SeoIdeaMovesStrip
          count={moves.totalMovesCount}
          seasonalOnly={moves.seasonalOnly}
          onOpen={openContentMoves}
        />
      ) : null}
      {model.data.availableActions.canEdit &&
        model.data.availableActions.canUsePaidSearchData && (
          <p className="text-muted-foreground px-2 text-xs">
            {result("keywords.help")}
          </p>
        )}
      {view.listed.length > view.visible && !model.keywordSearch ? (
        <SeoShowMore
          more={t("keywords.ideas.more", {
            count: view.listed.length - view.visible,
          })}
          expanded={expanded}
          onToggle={() => setExpanded((open) => !open)}
        />
      ) : null}
    </SeoSection>
  );
}

/**
 * The keyword with a small info button: a click opens why the idea is listed under it, a second click closes it.
 * A line on every row made the list busy (owner, 2026-11-13).
 */
function SeoIdeaRow({
  assessment,
  group,
  model,
  shown,
  manyMarkets,
  manyPages,
  mostSearched,
  hasContentMove,
  seasonalStatus,
  onOpenContentMoves,
}: {
  group: SeoKeywordGroup;
  model: SeoWorkspaceModel;
  assessment: IdeaAssessment;
  shown: { volume: boolean; difficulty: boolean; gain: boolean };
  manyMarkets: boolean;
  manyPages: boolean;
  mostSearched: number;
  hasContentMove: boolean;
  seasonalStatus: ActiveSeasonalStatus | null;
  onOpenContentMoves: () => void;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { lead, volume, difficulty } = group;
  return (
    <>
      <TableRow
        data-state={open ? "selected" : undefined}
        data-seasonal={seasonalStatus ?? undefined}
        data-content-move={hasContentMove || undefined}
        className={cn(
          "cursor-pointer",
          // A move in Actions marks its row, in the colour of its dot on the map.
          seasonalStatus
            ? "bg-card-background border-s-chart-2 border-s-2"
            : hasContentMove &&
                "bg-card-background border-s-chart-3 border-s-2",
        )}
        onClick={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest("button, a")
          )
            return;
          if (window.getSelection()?.toString()) return;
          setOpen((value) => !value);
        }}
      >
        <TableCell className="w-full min-w-52 whitespace-normal break-words">
          {/* A hanging indent: the chevron stands in the margin, so a wrapped badge, market or page starts under
              the keyword, not under the chevron. 1.375rem is the chevron and its gap. */}
          <div className="ps-[1.375rem]">
            {/* The gap stands between the keyword and its badge only on one line: a wrapped badge starts flush. */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <button
                ref={toggle}
                type="button"
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                onClick={() => setOpen((value) => !value)}
                // 32 px to hit around a 14 px icon, pulled back so the row keeps its height.
                className="focus-visible:ring-ring -ms-[1.375rem] inline-flex min-h-8 max-w-[calc(100%+1.375rem)] min-w-0 items-center gap-2 rounded-sm text-start font-medium [overflow-wrap:anywhere] focus-visible:ring-2"
              >
                <ChevronDown
                  aria-hidden
                  className={
                    open ? "size-3.5 shrink-0" : "size-3.5 shrink-0 -rotate-90"
                  }
                />
                <bdi lang={lead.languageCode ?? ""}>{lead.keyword}</bdi>
              </button>
              {assessment.reason === "priority" && <SeoRecommendedBadge />}
              {group.guidance && (
                <span lang="en" className="text-muted-foreground text-xs">
                  {result(`keywords.guidance.${group.guidance}`)}
                </span>
              )}
              {seoIdeaRowMovePills(hasContentMove, seasonalStatus).map(
                (pill) => (
                  <SeoTooltip key={pill.key} content={t(pill.tooltipKey)}>
                    <button
                      type="button"
                      onClick={onOpenContentMoves}
                      className={cn(SEO_IDEA_MOVE_PILL_CLASS, pill.className)}
                    >
                      {pill.dot ? (
                        <span
                          aria-hidden
                          className="bg-chart-2 size-1.5 rounded-full"
                        />
                      ) : null}
                      {t(pill.labelKey)}
                      <ArrowUpRight aria-hidden className="size-3 shrink-0" />
                    </button>
                  </SeoTooltip>
                ),
              )}
            </div>
            {manyMarkets ? (
              <p className="text-muted-foreground text-xs">
                {seoMarketName(
                  SEO_RESULT_LOCALE,
                  lead.countryCode,
                  lead.languageCode,
                )}
              </p>
            ) : null}
            {manyPages && lead.pageUrl ? (
              <SeoPageText
                url={lead.pageUrl}
                workspace={model.data}
                skipPrimary
                oneLine
              />
            ) : null}
          </div>
        </TableCell>
        {shown.volume ? (
          <TableCell
            className={SEO_IDEA_BAR_CELL_CLASS}
            data-label={t("keywords.volume")}
          >
            {volume === null ? (
              <span className="text-muted-foreground">{result("none")}</span>
            ) : (
              <SeoBarNumber value={volume} max={mostSearched} />
            )}
          </TableCell>
        ) : null}
        {shown.difficulty ? (
          <SeoDifficultyCell
            difficulty={difficulty}
            className={SEO_IDEA_DIFFICULTY_INDENT}
          />
        ) : null}
        {shown.gain ? (
          <TableCell
            className="text-right tabular-nums"
            data-label={t("keywords.shortlist.gain")}
          >
            {assessment.extra !== null ? (
              <SeoTooltip content={t("tooltips.estimatedGain")}>
                <span className="cursor-default">
                  {result("keywords.shortlist.clicks", {
                    count: assessment.extra,
                  })}
                </span>
              </SeoTooltip>
            ) : (
              result("none")
            )}
          </TableCell>
        ) : null}
        <TableCell>
          {model.data.availableActions.canEdit ? (
            <div className="flex justify-end">
              <Button
                variant="ghost"
                size="sm"
                // "Nicht mehr verfolgen" is wider than the fixed column: capped at the cell, it wraps instead of spilling over. A row
                // action on every row: muted until the pointer or focus reaches it, so the keywords lead.
                className="text-muted-foreground hover:text-foreground focus-visible:text-foreground h-auto min-h-8 max-w-full text-right whitespace-normal"
                disabled={model.pending}
                onClick={() => {
                  void model.toggleKeyword(lead);
                }}
              >
                {t(lead.saved ? "keywords.unsave" : "keywords.save")}
              </Button>
            </div>
          ) : null}
        </TableCell>
      </TableRow>
      {open && (
        <TableRow className="bg-muted hover:bg-muted">
          <TableCell
            id={id}
            colSpan={
              2 +
              Number(shown.volume) +
              Number(shown.difficulty) +
              Number(shown.gain)
            }
            className="whitespace-normal"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setOpen(false);
                toggle.current?.focus();
              }
            }}
          >
            <SeoKeywordDraftDetails
              assessment={assessment}
              group={group}
              model={model}
            />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

function seoShortlistSentence(
  result: ReturnType<typeof useSeoResultTranslations>,
  count: number,
  cause: ShortlistCause | null,
  unmeasured: boolean,
) {
  if (count)
    return result("keywords.shortlist.summary", { count, min: MIN_GAIN_AT_3 });
  // Too few clicks needs a click estimate: without one, the sentence says the estimates are missing.
  if (unmeasured) return result("keywords.shortlist.noEstimates");
  return cause
    ? result("keywords.shortlist.difficult", { cause, min: MIN_GAIN_AT_3 })
    : result("keywords.shortlist.none", { min: MIN_GAIN_AT_3 });
}
