"use client";

import { MessageSquare, TrendingUp } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { SEO_FIRST_PAGE_RANK } from "./seo-keyword-rows-model";
import { normalizeQuery, searchConsoleIndex } from "./seo-search-model";
import type { seoKeywordDemand } from "./seo-summary-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** The keywords the plan's demand signal lists. */
export const SEO_PLAN_DEMAND_ROWS = 5;

/**
 * The search demand behind the plan, as the last Key signal: the most searched tracked keywords,
 * each with where the site shows for it. A rank check looks for one page only, so a miss there
 * falls back to the site's Search Console position before it says the checked page was not found.
 */
export function SeoPlanDemandSignal({
  model,
  demand,
  onSelectKeyword,
  onAskQuestion,
}: {
  model: SeoWorkspaceModel;
  demand: ReturnType<typeof seoKeywordDemand>;
  onSelectKeyword?: () => void;
  onAskQuestion?: (question: string) => void;
}) {
  const ui = useTranslations("App.Seo");
  const format = useFormatter();
  const queries = model.data.searchQueries;
  const averages = queries ? searchConsoleIndex(queries.rows) : null;
  const standing = (row: (typeof demand.rows)[number]) => {
    if (row.best !== null)
      return {
        found: true,
        text: ui("planMessage.demand.rank", { rank: row.best }),
      };
    const average = averages?.get(normalizeQuery(row.keyword))?.averagePosition;
    if (average)
      return {
        found: true,
        text: ui("planMessage.demand.searchConsole", {
          position: format.number(average, {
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
  // The question goes to the most searched keyword the site does not reach on the first page.
  const gap = demand.rows.find(
    (row) => row.best === null || row.best > SEO_FIRST_PAGE_RANK,
  );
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
          return (
            <li
              key={JSON.stringify([
                row.keyword,
                row.countryCode,
                row.languageCode,
              ])}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 text-xs"
            >
              <button
                type="button"
                lang="en"
                title={row.keyword}
                onClick={() => {
                  model.setKeywordSearch(row.keyword);
                  void model.setFilters({ tab: "keywords" });
                  onSelectKeyword?.();
                }}
                className="text-foreground focus-visible:ring-ring hit-area min-w-0 truncate rounded-sm text-left text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2"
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
                {text}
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
