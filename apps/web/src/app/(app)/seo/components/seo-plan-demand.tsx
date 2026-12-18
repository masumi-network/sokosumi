"use client";

import { MessageSquare, TrendingUp } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { SEO_FIRST_PAGE_RANK } from "./seo-keyword-rows-model";
import type { SeoPlanMessageStep } from "./seo-plan-message-model";
import { normalizeQuery, searchConsoleIndex } from "./seo-search-model";
import { seoMarketName } from "./seo-shared";
import type { seoKeywordDemand } from "./seo-summary-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** The keywords the plan's demand signal lists. */
export const SEO_PLAN_DEMAND_ROWS = 5;

/**
 * The search demand behind the plan, as the last Key signal: the most searched tracked keywords,
 * each with where the site shows for it. A rank check looks for one page only, so a miss there
 * falls back to the site's Search Console position before it says the checked page was not found.
 * Search Console's position counts every country, so the fallback says it is for all countries, and with
 * rows in several markets each row names its market.
 * A row links to the first plan step that names its keyword among the step's queries or ideas, else
 * to the first one that cites a record of it: a step may cite another page's keyword only as context.
 */
export function SeoPlanDemandSignal({
  model,
  demand,
  onSelectKeyword,
  onAskQuestion,
  steps = [],
  onOpenStep,
}: {
  model: SeoWorkspaceModel;
  demand: ReturnType<typeof seoKeywordDemand>;
  onSelectKeyword?: () => void;
  onAskQuestion?: (question: string) => void;
  /** The plan's steps, in the order the plan lists them. */
  steps?: readonly SeoPlanMessageStep[];
  onOpenStep?: (step: SeoPlanMessageStep, trigger: HTMLElement) => void;
}) {
  const ui = useTranslations("App.Seo");
  const format = useFormatter();
  const locale = useLocale();
  const queries = model.data.searchQueries;
  const averages = queries ? searchConsoleIndex(queries.rows) : null;
  type Row = (typeof demand.rows)[number];
  const average = (row: Row) =>
    averages?.get(normalizeQuery(row.keyword))?.averagePosition || null;
  const standing = (row: Row) => {
    if (row.best !== null)
      return {
        found: true,
        text: ui("planMessage.demand.rank", { rank: row.best }),
      };
    const position = average(row);
    if (position)
      return {
        found: true,
        text: ui("planMessage.demand.searchConsole", {
          position: format.number(position, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
        }),
      };
    return {
      found: false,
      text:
        row.checkedDepth === null
          ? ui("planMessage.demand.pageNotFound")
          : ui("planMessage.demand.pageNotInTop", { depth: row.checkedDepth }),
    };
  };
  const stepFor = (keyword: string) => {
    const key = normalizeQuery(keyword);
    const names = (words: readonly string[] | undefined) =>
      (words ?? []).some((word) => normalizeQuery(word) === key);
    const targeted = steps.findIndex(
      (step) => names(step.queries) || names(step.ideas),
    );
    const position =
      targeted < 0 ? steps.findIndex((step) => names(step.keywords)) : targeted;
    return position < 0
      ? null
      : { step: steps[position], number: position + 1 };
  };
  // The question goes to the most searched keyword the site does not reach on the first page, by the rank
  // check or else by the Search Console position the row shows. A row with neither counts only when its
  // rank check looked through the whole first page: an unknown position is not off it.
  const gap = demand.rows.find((row) => {
    const position = row.best ?? average(row);
    return position === null
      ? (row.checkedDepth ?? 0) >= SEO_FIRST_PAGE_RANK
      : position > SEO_FIRST_PAGE_RANK;
  });
  return (
    <div data-testid="seo-plan-demand" className="min-w-0 space-y-3">
      <p className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
        <TrendingUp aria-hidden className="size-3.5 shrink-0" />
        <span>{ui("planMessage.demand.title")}</span>
      </p>
      <p className="text-foreground max-w-prose text-sm leading-relaxed">
        {ui("planMessage.demand.context", { count: demand.rows.length })}
      </p>
      <ul role="list" className="max-w-xl space-y-2.5 tabular-nums">
        {demand.rows.map((row) => {
          const { found, text } = standing(row);
          const linked = onOpenStep ? stepFor(row.keyword) : null;
          return (
            <li
              key={JSON.stringify([
                row.keyword,
                row.countryCode,
                row.languageCode,
              ])}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-2 text-xs"
            >
              <button
                type="button"
                lang="en"
                onClick={() => {
                  model.setKeywordSearch(row.keyword);
                  void model.setFilters({ tab: "keywords" });
                  onSelectKeyword?.();
                }}
                className="text-foreground focus-visible:ring-ring inline-flex min-h-10 min-w-0 items-center rounded-sm text-start text-sm font-medium break-words underline-offset-4 outline-none hover:underline focus-visible:ring-2 md:min-h-8"
              >
                {row.keyword}
              </button>
              <span className="text-muted-foreground whitespace-nowrap">
                {ui("planMessage.demand.volumePerMonth", {
                  volume: format.number(row.volume),
                })}
              </span>
              <span
                className={
                  found
                    ? "text-foreground col-span-2"
                    : "text-muted-foreground col-span-2"
                }
              >
                {demand.manyMarkets
                  ? `${seoMarketName(locale, row.countryCode, row.languageCode)} · ${text}`
                  : text}
                {linked && onOpenStep ? (
                  <>
                    {" · "}
                    <button
                      type="button"
                      title={linked.step.action}
                      onClick={(event) =>
                        onOpenStep(linked.step, event.currentTarget)
                      }
                      className="text-foreground focus-visible:ring-ring inline-flex min-h-10 items-center rounded-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-2 md:min-h-8"
                    >
                      {ui("planMessage.demand.planStep", {
                        number: linked.number,
                      })}
                    </button>
                  </>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {gap && onAskQuestion ? (
        <button
          type="button"
          onClick={() =>
            onAskQuestion(
              ui("planMessage.posture.questions.contentQuery", {
                query: gap.keyword,
              }),
            )
          }
          className="bg-background border-border text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring press inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-left text-xs transition-colors outline-none focus-visible:ring-2 max-sm:min-h-10"
        >
          <MessageSquare aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {ui("planMessage.posture.questions.contentQuery", {
              query: gap.keyword,
            })}
          </span>
        </button>
      ) : null}
    </div>
  );
}
