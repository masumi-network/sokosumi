"use client";

import { ChevronDown, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { parseAsStringLiteral, useQueryStates } from "nuqs";
import { useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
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
import { SEO_RESULT_LOCALE } from "@/i18n/seo-result-messages";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoContentPlanning } from "./seo-content-planning";
import { SeoExportMenu } from "./seo-export-menu";
import { seoKeywordIdeasExport } from "./seo-export-model";
import { SeoField, SeoSelect } from "./seo-form-fields";
import {
  SEO_DIFFICULTY_COLUMN_CLASS,
  SeoDifficultyCell,
} from "./seo-keyword-difficulty";
import { SeoKeywordDraftDetails } from "./seo-keyword-draft-details";
import {
  nextIdeaSort,
  orderKeywordIdeas,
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
  assessKeywordIdeas,
  type IdeaAssessment,
  MIN_GAIN_AT_3,
  type ShortlistCause,
  shortlistCause,
} from "./seo-keyword-shortlist";
import { SEO_LIST_PAGE_SIZE } from "./seo-list-model";
import {
  SEO_COMPACT_ROWS_CLASS,
  SEO_RANKINGS_SECTIONS,
  SeoBarNumber,
  SeoPageText,
  SeoSection,
  SeoShowMore,
  seoIsOnlyPrimary,
  seoMarketName,
} from "./seo-shared";
import { SeoSortHead } from "./seo-sort-head";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** The table's views: every idea, the recommended ones, or those with no conversion estimate yet. */
const IDEA_FILTERS = ["all", "recommended", "needsAssessment"] as const;
type IdeaFilter = (typeof IDEA_FILTERS)[number];
const FILTER_REASON = {
  recommended: "priority",
  needsAssessment: "needsAssessment",
} as const satisfies Record<Exclude<IdeaFilter, "all">, string>;

/**
 * The column sort lives in the URL, so a shared link opens the same order. A sort also names the Ideas section:
 * an ideas-only audit opens on Ideas without a link, but a tracked idea makes Keywords the default.
 */
const IDEA_SORT_QUERY = {
  ideaSort: parseAsStringLiteral(
    SEO_IDEA_SORT_OPTIONS.map(({ value }) => value),
  ),
  rankings: parseAsStringLiteral(SEO_RANKINGS_SECTIONS),
};

// A table of fixed columns keeps every width while rows swap on a sort. From md the fixed columns take 33rem, so
// the minimum leaves the keyword column 10rem; long German headings and actions wrap inside their column. From
// 640 to 767 px the box is about 36rem wide, less a classic scrollbar: 12 px of cell padding and narrower columns
// (28rem) fit a 35rem table without a sideways scroll; headings wrap to more lines there.
const SEO_IDEA_TABLE_CLASS = cn(
  "sm:table-fixed sm:min-w-[35rem] md:min-w-[43rem] sm:max-md:[&_th]:px-3 sm:max-md:[&_td]:px-3",
  // Headings of one and two lines stand on one line at the foot of the header, small, so the rows lead. A button
  // centres wrapped text: the heading takes its column's side instead.
  "[&_th]:py-2 [&_th]:align-bottom [&_th]:text-xs [&_th]:text-balance [&_th>button]:[text-align:inherit]",
  // The sort arrow of a number heading stands in the cell padding after the label, out of the flow: the label
  // keeps the full column and ends where the numbers end, and "Suchen pro Monat" takes two lines, not three, from
  // 640 to 767 px. The arrow takes the last line, the one over the numbers.
  "[&_th.text-right>button]:relative [&_th.text-right>button>span]:absolute [&_th.text-right>button>span]:-end-3.5 [&_th.text-right>button>span]:bottom-0.5",
);
const SEO_IDEA_NUMBER_CLASS = "text-right sm:w-24 md:w-32 sm:whitespace-normal";
// The gain reads "+2 Klicks/Monat" beside the action: it keeps its width, so the two never touch. From lg it
// takes 2rem more, so "Geschätztes Plus auf Platz 10" wraps to two lines, like the other headings.
const SEO_IDEA_GAIN_CLASS = "text-right sm:w-32 lg:w-40 sm:whitespace-normal";
// A smaller indent there leaves "Schwierigkeit", one word, room inside its column. Heading and cells take the same
// indent, so the word stands over its values.
const SEO_IDEA_DIFFICULTY_INDENT = "sm:max-md:ps-8!";
const SEO_IDEA_DIFFICULTY_CLASS = cn(
  SEO_DIFFICULTY_COLUMN_CLASS,
  SEO_IDEA_DIFFICULTY_INDENT,
  "sm:w-32 md:w-40 sm:whitespace-normal",
);
// The bar under a count hangs below the line, so the count reads on one line with the keyword and the values.
const SEO_IDEA_BAR_CELL_CLASS =
  "text-right tabular-nums [&>span]:relative [&>span>span]:absolute [&>span>span]:end-0 [&>span>span]:top-full [&>span>span]:mt-1";
const SEO_IDEA_ACTIONS_CLASS = "sm:w-24 md:w-28";

/**
 * Keywords a check found but read no position for: one row each, recommended ideas first, then the most extra
 * clicks at position 3. A column header sorts the whole matching list; the fold applies after the sort.
 */
export function SeoKeywordIdeas({
  model,
  ideas,
  comparisonIdeas = ideas,
  onArticleIdeas,
}: {
  model: SeoWorkspaceModel;
  ideas: SeoKeywordGroup[];
  comparisonIdeas?: SeoKeywordGroup[];
  /** Shows the audit's article ideas, the topics it found for a difficult keyword topic. */
  onArticleIdeas?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<IdeaFilter>("all");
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
            rankings: "ideas",
          }
        : { ideaSort: null },
    );
  const sortId = useId();
  const keywordHeader = useRef<HTMLButtonElement>(null);
  if (!ideas.length) return null;
  // A search already narrows the list; it shows every match of the chosen filter.
  const assessments = assessKeywordIdeas(ideas);
  const assess = (group: SeoKeywordGroup) => assessments.get(group.lead.id)!;
  const ordered = orderKeywordIdeas(ideas, assessments, sort);
  const priorityCount = ordered.filter(
    (group) => assess(group).reason === "priority",
  ).length;
  const counts: Record<IdeaFilter, number> = {
    all: ordered.length,
    recommended: priorityCount,
    needsAssessment: ordered.filter(
      (group) => assess(group).reason === "needsAssessment",
    ).length,
  };
  // A view is offered only when it splits the list: some ideas, not all, fall in it.
  const offered = IDEA_FILTERS.filter(
    (key) => key === "all" || (counts[key] > 0 && counts[key] < counts.all),
  );
  const filterable = offered.length > 1;
  // A view that no longer splits the list falls back to every idea.
  if (!offered.includes(filter)) {
    setFilter("all");
    setExpanded(false);
  }
  const listed =
    filter === "all" || !offered.includes(filter)
      ? ordered
      : ordered.filter(
          (group) => assess(group).reason === FILTER_REASON[filter],
        );
  // The recommended ideas lead the full list; the filtered list holds none of them. The fold counts rows, not
  // which rows: a sort or a reset swaps the rows and keeps how many show.
  const visible = (listed === ordered && priorityCount) || SEO_LIST_PAGE_SIZE;
  const rows =
    expanded || model.keywordSearch ? listed : listed.slice(0, visible);
  // The cause comes from the ideas the heading counts: a search's matches, before the filter (which can hide the
  // recommended ideas). Most ideas without an estimate is no difficult topic: the sentence says so, and the filter
  // lists them.
  const cause = priorityCount ? null : shortlistCause(assessments);
  // The label and the way to article ideas speak for the whole audit: a search can hide its recommended idea.
  const audit = priorityCount
    ? null
    : shortlistCause(assessKeywordIdeas(comparisonIdeas));
  const difficult = Boolean(
    cause &&
      cause !== "needsAssessment" &&
      audit &&
      audit !== "needsAssessment",
  );
  // Too few clicks rests on the ideas that pass fit and competition: none of them has a click estimate.
  const unmeasured =
    cause === "demand" &&
    ![...assessments.values()].some(
      ({ reason }) => reason === "noGain" || reason === "smallGain",
    );
  const shown = {
    volume:
      sort?.key === "volume" ||
      comparisonIdeas.some((group) => group.volume !== null),
    // Only a check that reads keyword difficulty fills the column.
    difficulty:
      sort?.key === "difficulty" ||
      comparisonIdeas.some((group) => group.difficulty !== null),
    // Only a check that estimates conversion fills the column.
    gain:
      sort?.key === "gain" ||
      comparisonIdeas.some((group) => group.clicks != null),
    // One reason on every row in view tells no idea from another: "Related search" stood on ten of ten rows.
  };
  // A row names its page only when it is not the primary page: the header says "and its page" only when a row
  // names one. It reads every idea, so a sort does not rename the heading.
  const manyPages = model.data.scope.pageIds.length > 1;
  const pageNamed =
    manyPages &&
    comparisonIdeas.some(
      ({ lead }) => lead.pageUrl && !seoIsOnlyPrimary(model.data, lead.pageUrl),
    );
  // The bars set each idea against the most searched row in view: the list leads with the best ideas, not the
  // most searched, so a scale from beyond the fold left the bars in view near empty.
  const mostSearched = Math.max(0, ...rows.map((group) => group.volume ?? 0));
  const headSort = (key: SeoIdeaSortKey) => ({
    active: sort?.key === key,
    ascending: sort?.ascending ?? false,
    onSort: () => setSort(nextIdeaSort(sort, key)),
  });
  const sortColumns: Record<SeoIdeaSortKey, string | null> = {
    keyword: t("keywords.keyword"),
    volume: shown.volume ? t("keywords.volume") : null,
    difficulty: shown.difficulty ? t("keywords.difficulty.title") : null,
    gain: shown.gain ? t("keywords.shortlist.gain") : null,
  };
  const sortOptions = [
    {
      value: SEO_IDEA_RECOMMENDED_VALUE,
      label: t("keywords.sort.recommended"),
    },
    ...SEO_IDEA_SORT_OPTIONS.flatMap(({ value, sort: option, order }) => {
      const column = sortColumns[option.key];
      if (column === null) return [];
      const key =
        order === "highest"
          ? "queries.sortHighest"
          : order === "lowest"
            ? "queries.sortLowest"
            : (`keywords.sort.${order}` as const);
      return [{ value, label: t(key, { column }) }];
    }),
  ];
  // "Track" saves the row's market: with several, each row names its own.
  const manyMarkets =
    new Set(ideas.map(({ lead }) => `${lead.countryCode}:${lead.languageCode}`))
      .size > 1;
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
          name={
            listed === ordered
              ? "keyword-ideas"
              : filter === "recommended"
                ? "keyword-ideas-recommended"
                : "keyword-ideas-needs-assessment"
          }
          titleKey="keywords.ideas.name"
          workspace={model.data}
          table={(report) => seoKeywordIdeasExport(listed, assessments, report)}
        />
      }
      // The one Track sentence: it names the next position check, so it has no place where none can run.
      // The Keywords list has none, because a check tracks its keywords from the start.
      description={
        <>
          {/* The label of an empty shortlist, so it reads at a glance; the sentence gives the reason. */}
          {difficult ? (
            <>
              <Badge variant="outline" className="align-text-bottom">
                {result("keywords.shortlist.badge")}
              </Badge>{" "}
            </>
          ) : null}
          {seoShortlistSentence(result, priorityCount, cause, unmeasured)}
          {/* A difficult topic sent the audit to look for article topics: the way to them. */}
          {difficult &&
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
      <SeoContentPlanning groups={ideas} model={model} />
      {filterable ? (
        // The worklist's segmented control. On a phone the parts keep one line and the track scrolls.
        <div className="flex px-2">
          <fieldset
            className={cn(
              SEGMENTED_CONTROL_CLASS_NAME,
              "min-w-0 overflow-x-auto",
            )}
          >
            <legend className="sr-only">
              {t("keywords.ideas.filter.label")}
            </legend>
            {offered.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                data-state={filter === key ? "on" : "off"}
                className={cn(
                  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                  "flex-none max-sm:h-10",
                )}
                onClick={() => {
                  if (key === filter) return;
                  setFilter(key);
                  setExpanded(false);
                }}
              >
                {t(`keywords.ideas.filter.${key}`)}
                <span className="tabular-nums">{counts[key]}</span>
              </button>
            ))}
          </fieldset>
        </div>
      ) : null}
      {listed === ordered || filter !== "needsAssessment" ? null : (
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
              {shown.volume ? (
                <SeoSortHead
                  className={SEO_IDEA_NUMBER_CLASS}
                  label={t("keywords.volume")}
                  {...headSort("volume")}
                />
              ) : null}
              {shown.difficulty ? (
                <SeoSortHead
                  className={SEO_IDEA_DIFFICULTY_CLASS}
                  label={t("keywords.difficulty.title")}
                  {...headSort("difficulty")}
                />
              ) : null}
              {shown.gain ? (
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
            {rows.map((group) => (
              <SeoIdeaRow
                key={group.lead.id}
                assessment={assess(group)}
                group={group}
                model={model}
                shown={shown}
                manyMarkets={manyMarkets}
                manyPages={manyPages}
                mostSearched={mostSearched}
              />
            ))}
          </TableBody>
        </Table>
      </div>
      {model.data.availableActions.canEdit &&
        model.data.availableActions.canUsePaidSearchData && (
          <p className="text-muted-foreground px-2 text-xs">
            {result("keywords.help")}
          </p>
        )}
      {listed.length > visible && !model.keywordSearch ? (
        <SeoShowMore
          more={t("keywords.ideas.more", {
            count: listed.length - visible,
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
}: {
  group: SeoKeywordGroup;
  model: SeoWorkspaceModel;
  assessment: IdeaAssessment;
  shown: { volume: boolean; difficulty: boolean; gain: boolean };
  manyMarkets: boolean;
  manyPages: boolean;
  mostSearched: number;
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
        className="cursor-pointer"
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
        <TableCell className="min-w-48 whitespace-normal break-words">
          {/* A hanging indent: the chevron stands in the margin, so a wrapped badge, market or page starts under
              the keyword, not under the chevron. 1.375rem is the chevron and its gap. */}
          <div className="ps-[1.375rem]">
            {/* The gap stands between the keyword and its badge only on one line: a wrapped badge starts flush. */}
            <div className="flex flex-wrap items-center gap-x-2">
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
            {assessment.extra !== null
              ? result("keywords.shortlist.clicks", { count: assessment.extra })
              : result("none")}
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
