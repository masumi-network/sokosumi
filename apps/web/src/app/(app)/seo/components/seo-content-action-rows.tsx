"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { PencilLine } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { useOptionalNewTaskWizard } from "@/app/components/new-task-wizard-provider";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SeoActionTaskButton } from "./seo-action-finding";
import { WORKLIST_RAIL } from "./seo-action-worklist-rows";
import {
  seoQueueRowBucket,
  seoSeasonalStatus,
} from "./seo-actions-queue-model";
import { SeoAgentButton } from "./seo-agent-button";
import type { contentPlanningIdeas } from "./seo-content-planning-model";
import { seoKeywordBriefSite } from "./seo-keyword-map-model";
import { keywordPromptKeys } from "./seo-keyword-recommendations";
import { seoDifficultyBand } from "./seo-keyword-rows-model";
import { seasonalIdeaTiming } from "./seo-seasonal-ideas-model";
import {
  SeoFoldSummary,
  SeoPageLink,
  seoMarketName,
  seoPageName,
  seoSiteUrl,
} from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type ContentPlan = ReturnType<typeof contentPlanningIdeas>[number];
type SeasonalIdea = NonNullable<ProjectSeoWorkspace["seasonalIdeas"]>[number];

const SEASONAL_BAR_MAX_PX = 32;
const SEASONAL_BAR_MIN_PX = 4;
const SEASONAL_BAR_ZERO_PX = 2;
const SEASONAL_YEAR_MONTHS = 12;

function buildSyntheticYearBars(
  windows: readonly {
    historicalPeriod: string;
    historicalVolume: number;
    baselineMedian: number;
  }[],
) {
  const sortedPeriods = windows
    .map((window) => window.historicalPeriod)
    .toSorted();
  const latest = sortedPeriods[sortedPeriods.length - 1];
  if (!latest) return [];
  const [year, monthNum] = latest.split("-").map(Number);
  if (!year || !monthNum) return [];
  const baseline = windows[0]?.baselineMedian ?? 0;
  return Array.from({ length: SEASONAL_YEAR_MONTHS }, (_, index) => {
    const date = new Date(
      Date.UTC(year, monthNum - 1 - (SEASONAL_YEAR_MONTHS - 1 - index), 1),
    );
    const period = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    const matched = windows.find(
      (window) => window.historicalPeriod === period,
    );
    return {
      period,
      volume: matched ? matched.historicalVolume : baseline,
      peak: Boolean(matched),
    };
  });
}

function seasonalDemandBars(
  observed: readonly { period: string; volume: number }[],
  windows: readonly {
    historicalPeriod: string;
    historicalVolume: number;
    baselineMedian: number;
  }[],
) {
  const peakPeriods = new Set(windows.map((window) => window.historicalPeriod));
  const series =
    observed.length > 0
      ? observed.map((row) => ({
          period: row.period,
          volume: row.volume,
          peak: peakPeriods.has(row.period),
        }))
      : windows.length > 0
        ? buildSyntheticYearBars(windows)
        : [];
  if (!series.length) return [];
  const max = Math.max(1, ...series.map((row) => row.volume));
  return series.map((row) => ({
    ...row,
    heightPx:
      row.volume > 0
        ? Math.max(
            SEASONAL_BAR_MIN_PX,
            Math.round((row.volume / max) * SEASONAL_BAR_MAX_PX),
          )
        : SEASONAL_BAR_ZERO_PX,
  }));
}

/** One queue row that opens in place: a severity rail, the title, one short meta line and a chevron. */
function SeoQueueRowFold({
  startOpen,
  rail,
  title,
  meta,
  children,
}: {
  startOpen?: boolean;
  rail: string;
  title: ReactNode;
  meta: string;
  children: ReactNode;
}) {
  return (
    <details open={startOpen}>
      <SeoFoldSummary className="hover:bg-senary items-stretch gap-3 rounded-none px-3 py-2.5 text-sm [overflow-wrap:anywhere] focus-visible:ring-inset [&>svg]:text-muted-foreground [&>svg]:self-center">
        <span
          aria-hidden
          className={cn(
            "w-1 shrink-0 rounded-full forced-colors:bg-[CanvasText]",
            rail,
          )}
        />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block font-medium break-words">{title}</span>
          {/* One line in the order of every row of the list: the page, the state, the kind last. */}
          <span className="text-muted-foreground block text-xs tabular-nums break-words">
            {meta}
          </span>
        </span>
      </SeoFoldSummary>
      <div className="space-y-3 px-3 pb-3 ps-7 text-xs">{children}</div>
    </details>
  );
}

const metaLine = (parts: (string | null | false | undefined)[]) =>
  parts.filter(Boolean).join(" · ");

/** The words and formats both kinds of content row read. */
function useRowHelpers(model: SeoWorkspaceModel) {
  const ui = useTranslations("App.Seo");
  return {
    ui,
    locale: useLocale(),
    format: useFormatter(),
    site: seoSiteUrl(model.data),
    homeLabel: ui("pages.home"),
  };
}

/**
 * One content idea of the Fixes & actions list: a competitor gap or a related search, with its page link, its
 * task and agent buttons and its basis in a fold.
 */
export function SeoContentPlanRow({
  startOpen,
  model,
  plan: { idea, gap, related },
}: {
  startOpen?: boolean;
  model: SeoWorkspaceModel;
  plan: ContentPlan;
}) {
  const { ui, locale, format, site, homeLabel } = useRowHelpers(model);
  const wizard = useOptionalNewTaskWizard();
  const { brief, question } = keywordPromptKeys(idea.keyword);
  const band = seoDifficultyBand(idea.difficulty);
  const facts = {
    measured: idea.volume !== null && band ? "yes" : "no",
    keyword: idea.keyword,
    volume: idea.volume ?? "",
    market: seoMarketName(locale, idea.countryCode, idea.languageCode),
    difficulty: band
      ? ui(`keywords.difficulty.${band}`).toLocaleLowerCase(locale)
      : "",
    value: idea.difficulty === null ? "" : Math.round(idea.difficulty),
    site: seoKeywordBriefSite(idea.pageUrl, model.data),
    feature: idea.feature ?? "none",
  };
  const title =
    idea.editorial?.angle?.nextStep ??
    ui(gap ? "keywords.planning.gap" : "keywords.planning.idea", {
      keyword: idea.keyword,
      feature: idea.feature!,
    });

  return (
    <li key={`plan:${idea.id}`} lang={locale}>
      <SeoQueueRowFold
        startOpen={startOpen}
        rail={WORKLIST_RAIL[seoQueueRowBucket.contentPlan(gap)]}
        title={title}
        meta={metaLine([
          idea.pageUrl && seoPageName(idea.pageUrl, site, homeLabel),
          ui(
            gap
              ? "keywords.planning.badge.gap"
              : "keywords.planning.badge.idea",
          ),
        ])}
      >
        {/* The demand behind the idea is a sentence: it opens with the row, the line above stays short. */}
        {idea.volume !== null ? (
          <p className="text-muted-foreground">
            {ui("keywords.planning.basis", {
              volume: idea.volume,
              market: facts.market,
            })}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {wizard && brief ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                wizard.openNewTaskWizard({
                  prompt: ui(brief, facts),
                  projectId: model.data.projectId ?? null,
                });
              }}
            >
              <PencilLine aria-hidden />
              {ui("keywords.map.contentTask")}
            </Button>
          ) : null}
          <SeoAgentButton
            onClick={() => {
              model.openChat(ui(question, facts));
            }}
          >
            {ui("keywords.map.ask")}
          </SeoAgentButton>
        </div>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1">
          {idea.pageUrl ? (
            <SeoPageLink
              url={idea.pageUrl}
              site={site}
              label={seoPageName(idea.pageUrl, site, homeLabel)}
              quiet
            />
          ) : null}
          {idea.editorial?.angle ? (
            <bdi
              lang={idea.languageCode}
              className="text-foreground font-medium"
            >
              {idea.keyword}
            </bdi>
          ) : null}
          <span>
            {ui(gap ? "tooltips.contentGap" : "tooltips.contentRelated")}
          </span>
        </div>
        {related.length > 0 ? (
          <p className="text-muted-foreground">
            {ui("keywords.planning.related", {
              queries: format.list(related),
            })}
          </p>
        ) : null}
      </SeoQueueRowFold>
    </li>
  );
}

/** One seasonal idea of the Fixes & actions list: when to prepare the page, and the demand that says why. */
export function SeoSeasonalRow({
  startOpen,
  model,
  idea,
  now,
}: {
  startOpen?: boolean;
  model: SeoWorkspaceModel;
  idea: SeasonalIdea;
  now: Date;
}) {
  const { site, homeLabel, locale, format } = useRowHelpers(model);
  const month = (period: string) =>
    format.dateTime(new Date(`${period}-01T12:00:00Z`), {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  const day = (value: Date | string) =>
    format.dateTime(new Date(value), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  const tActions = useTranslations("App.Seo.actions");
  const display = useTranslations("App.Seo.keywords.seasonal");

  const comparison = idea.comparison;
  const counts = [comparison?.leadMonth, comparison?.eventMonth].flatMap(
    (row) =>
      row?.volume == null
        ? []
        : [
            display("count", {
              month: month(row.period),
              volume: row.volume,
            }),
          ],
  );
  const status = comparison?.status;
  const hasComparison =
    status === "above_baseline" || status === "no_observed_rise";
  const timing = seasonalIdeaTiming(idea, now);
  const timingStatus = seoSeasonalStatus(timing);
  const isPrepareNow = timingStatus === "now";
  const action = model.data.actions.find((row) => row.id === idea.actionId);
  const plan =
    idea.contentPlan?.disposition === "clarify" && !action
      ? undefined
      : idea.contentPlan;
  const queryIdeas = plan?.experiment?.targetQueries ?? idea.keywordIdeas ?? [];
  const signal = timing.signal;
  const noWindowRise =
    !idea.event && !idea.windows.length && timing.observed.length > 0;
  const firstWindow = idea.windows[0];
  const bars = seasonalDemandBars(timing.observed, idea.windows);
  const checks = [
    ...((hasComparison || idea.windows.length > 0) &&
    idea.limitations.includes("demand_unverified")
      ? (["verifyDemand"] as const)
      : []),
    ...idea.limitations.filter(
      (limit) =>
        (limit !== "existing_page_may_cover" ||
          plan?.disposition === "clarify") &&
        limit !== "timing_uncertain" &&
        limit !== "demand_unverified",
    ),
  ];

  const rail = WORKLIST_RAIL[seoQueueRowBucket.seasonal(idea, now)];

  return (
    <li
      key={`seasonal:${JSON.stringify([
        idea.url,
        idea.country,
        idea.language,
        idea.keyword,
        idea.audience,
        idea.event?.date,
      ])}`}
    >
      <SeoQueueRowFold
        startOpen={startOpen}
        rail={rail}
        title={
          timing.upcoming.length > 0 && !timing.passed ? (
            <span lang={locale}>
              {display.rich("rowTitle", {
                keyword: idea.keyword,
                phrase: (words) => <bdi lang={idea.language}>{words}</bdi>,
              })}
            </span>
          ) : (
            <bdi lang={idea.language}>{idea.keyword}</bdi>
          )
        }
        meta={metaLine([
          seoPageName(idea.url, site, homeLabel),
          timingStatus && display(`badge.${timingStatus}`),
        ])}
      >
        {/* When to start is a sentence with its months: it opens with the row, the line above stays short. */}
        {timing.upcoming.length > 0 || timing.passed ? (
          <p lang={locale} className="text-muted-foreground">
            {timing.upcoming.length > 0
              ? display(isPrepareNow ? "prepareNow" : "prepareFor", {
                  start: month(timing.prepareFrom),
                  months: format.list(timing.upcoming.map(month)),
                })
              : display("passed", {
                  timing: idea.event
                    ? day(idea.event.date)
                    : format.list(timing.passedMonths.map(month)),
                })}
          </p>
        ) : null}
        {action && (action.taskId || !timing.passed) ? (
          <SeoActionTaskButton action={action} model={model} />
        ) : null}
        <div
          lang={locale}
          className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1"
        >
          <SeoPageLink
            url={idea.url}
            site={site}
            label={seoPageName(idea.url, site, homeLabel)}
            quiet
          />
          <span>
            {display("audit", {
              market: seoMarketName(locale, idea.country, idea.language),
              date: day(idea.asOf),
            })}
          </span>
        </div>
        {!timing.passed ? (
          <p lang={locale} className="text-muted-foreground">
            {plan
              ? `${display(plan.disposition, { task: plan.readerTask })} ${plan.nextStep}`
              : action && idea.action === "improve_existing_page"
                ? display("improve_existing_page", {
                    audience: idea.audience,
                  })
                : display(signal ? "draft" : "inspectIntent", {
                    keyword: idea.keyword,
                  })}
          </p>
        ) : null}
        {action?.status === "unavailable" ? (
          <p className="text-muted-foreground">{tActions("unavailable")}</p>
        ) : null}
        <div className="grid gap-3 pt-1 sm:grid-cols-2">
          <div className="space-y-2">
            <p className="text-muted-foreground font-medium">
              {display("whyThisPage")}
            </p>
            <div lang={locale} className="space-y-2">
              {idea.marketBasis ? <p>{display("marketScenario")}</p> : null}
              {idea.event ? (
                <div>
                  <p className="font-medium">
                    {display("datedEvent", {
                      event: idea.event.name,
                      date: day(idea.event.date),
                    })}
                  </p>
                  <p className="text-muted-foreground">{idea.event.scope}</p>
                </div>
              ) : null}
              <blockquote dir="auto" lang="" className="border-s-2 ps-3">
                {plan?.passage ?? idea.pageQuote}
              </blockquote>
              {queryIdeas.length > 0 ? (
                <p className="text-muted-foreground">
                  {display("keywordTest", {
                    queries: format.list(queryIdeas),
                  })}
                </p>
              ) : null}
              {plan?.experiment ? (
                <ul className="text-muted-foreground list-disc space-y-1 ps-4">
                  <li>
                    {display("hypothesis", {
                      reason: plan.experiment.hypothesis,
                    })}
                  </li>
                  <li>
                    {display("checkOutcome", {
                      check: plan.experiment.successCheck,
                    })}
                  </li>
                </ul>
              ) : null}
              {!timing.passed && checks.length > 0 ? (
                <ul className="text-muted-foreground list-disc space-y-0.5 ps-4">
                  {checks.map((check) => (
                    <li key={check}>{display(check)}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-muted-foreground font-medium">
              {display("lastYearsDemand")}
            </p>
            <div lang={locale} className="space-y-2">
              {firstWindow ? (
                <p className="text-foreground font-medium tabular-nums">
                  {display("peakVsTypical", {
                    peak: firstWindow.historicalVolume,
                    typical: firstWindow.baselineMedian,
                  })}
                </p>
              ) : null}
              {bars.length > 0 ? (
                <div
                  aria-hidden
                  data-testid="seo-seasonal-bars"
                  className="flex h-9 items-end gap-1 pt-1"
                >
                  {bars.map((bar) => (
                    <span
                      key={bar.period}
                      title={display("count", {
                        month: month(bar.period),
                        volume: bar.volume,
                      })}
                      data-peak={bar.peak ? true : undefined}
                      className={cn(
                        "block min-w-0 flex-1 rounded-t-xs",
                        bar.peak ? "bg-chart-2" : "bg-chart-5",
                      )}
                      style={{ height: `${bar.heightPx}px` }}
                    />
                  ))}
                </div>
              ) : null}
              {bars.length > 1 ? (
                // The bars have no axis: their first and last month say which time they show.
                <div className="text-muted-foreground flex justify-between gap-2">
                  <span>{month(bars[0].period)}</span>
                  <span>{month(bars[bars.length - 1].period)}</span>
                </div>
              ) : null}
              {signal ? (
                <p className="text-muted-foreground">
                  {display(signal.key, {
                    month: format.list(signal.months.map(month)),
                    count: signal.count,
                    rise: signal.rise ?? 0,
                  })}
                </p>
              ) : null}
              {signal?.trends.map((row) => (
                <p key={row.historicalPeriod} className="text-muted-foreground">
                  {display(row.peak ? "trendsAgree" : "trendsDiffer", {
                    month: month(row.historicalPeriod),
                  })}
                </p>
              ))}
              {hasComparison || noWindowRise ? (
                <p className="text-muted-foreground">
                  {display(hasComparison ? status : "noWindowRise")}
                </p>
              ) : null}
              {!timing.passed && !hasComparison && !idea.windows.length ? (
                <p className="text-muted-foreground">
                  {display("verifyDemand")}
                </p>
              ) : null}
              {/* One month with its rise said above needs no second sentence with the same numbers. */}
              {(signal &&
              idea.windows.length === 1 &&
              !firstWindow?.referenceMonths
                ? []
                : idea.windows
              ).map((window) => (
                <p key={window.targetPeriod}>
                  {display(window.referenceMonths ? "windowOther" : "window", {
                    months: format.list(
                      (window.referenceMonths ?? []).map(month),
                    ),
                    target: month(window.targetPeriod),
                    prior: month(window.historicalPeriod),
                    volume: window.historicalVolume,
                    baseline: window.baselineMedian,
                  })}
                </p>
              ))}
              {idea.windows.flatMap((w) =>
                w.earlierCycle
                  ? [
                      <p key={w.earlierCycle.historicalPeriod}>
                        {display("earlierWindow", {
                          month: month(w.earlierCycle.historicalPeriod),
                          volume: w.earlierCycle.historicalVolume,
                          baseline: w.earlierCycle.baselineMedian,
                        })}
                      </p>,
                    ]
                  : [],
              )}
              {comparison?.earlierEdition ? (
                <p>
                  {display("earlierEvent", {
                    date: day(comparison.earlierEdition.previousEventDate),
                    baseline: comparison.earlierEdition.baselineMedian,
                    counts: format.list(
                      [
                        comparison.earlierEdition.leadMonth,
                        comparison.earlierEdition.eventMonth,
                      ].flatMap((r) =>
                        r.volume === null
                          ? []
                          : [
                              display("count", {
                                month: month(r.period),
                                volume: r.volume,
                              }),
                            ],
                      ),
                    ),
                  })}
                </p>
              ) : null}
              {counts.length > 0 && !hasComparison ? (
                <p>
                  {display("incompleteComparison", {
                    counts: format.list(counts),
                  })}
                </p>
              ) : null}
              {timing.observed.length > 0 ? (
                <p>
                  {display("observed", {
                    counts: format.list(
                      timing.observed.map((row) =>
                        display("count", {
                          month: month(row.period),
                          volume: row.volume,
                        }),
                      ),
                    ),
                  })}
                </p>
              ) : null}
              {hasComparison && comparison?.baselineMedian != null ? (
                <p>
                  {display("comparison", {
                    counts: format.list(counts),
                    baseline: comparison.baselineMedian,
                  })}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </SeoQueueRowFold>
    </li>
  );
}
