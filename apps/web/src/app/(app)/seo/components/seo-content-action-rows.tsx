"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { Bot, PencilLine } from "lucide-react";
import { useTranslations } from "next-intl";
import { useOptionalNewTaskWizard } from "@/app/components/new-task-wizard-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SEO_RESULT_LOCALE, seoResultFormat } from "@/i18n/seo-result-messages";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoActionTaskButton } from "./seo-action-finding";
import type { contentPlanningIdeas } from "./seo-content-planning-model";
import { seoKeywordBriefSite } from "./seo-keyword-map-model";
import { seoDifficultyBand } from "./seo-keyword-rows-model";
import {
  seasonalIdeaTiming,
  seasonalPlanningOrder,
  seasonalPlanningSignal,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import {
  SEO_ROW_LIST_CLASS,
  SEO_SEVERITY_MARK_CLASS,
  SeoFoldSummary,
  SeoPageLink,
  seoMarketName,
  seoPageName,
  seoSiteUrl,
} from "./seo-shared";
import { SeoTooltip } from "./seo-tooltip";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type ContentPlan = ReturnType<typeof contentPlanningIdeas>[number];
type SeasonalIdea = NonNullable<ProjectSeoWorkspace["seasonalIdeas"]>[number];

const SEASONAL_TIMING_TOOLTIP_KEY = {
  now: "seasonalPrepare",
  upcoming: "seasonalUpcoming",
  passed: "seasonalPassed",
} as const;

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

export interface SeoContentActionRowsProps {
  model: SeoWorkspaceModel;
  contentPlans: ContentPlan[];
  seasonalIdeas: SeasonalIdea[];
  embedded?: boolean;
}

/**
 * Slim unified action rows for Content & seasonal moves inside Fixes & actions.
 * Keeps clickable page links, direct task/agent buttons, and compact expandable details.
 */
export function SeoContentActionRows({
  model,
  contentPlans,
  seasonalIdeas,
  embedded = false,
}: SeoContentActionRowsProps) {
  const ui = useTranslations("App.Seo");
  const tActions = useTranslations("App.Seo.actions");
  const display = useTranslations("App.Seo.keywords.seasonal");
  const tooltips = useTranslations("App.Seo.tooltips");
  const result = useSeoResultTranslations("App.Seo");
  const seasonalT = useSeoResultTranslations("App.Seo.keywords.seasonal");
  const wizard = useOptionalNewTaskWizard();
  const now = useSeasonalClock(seasonalIdeas.length > 0);

  if (!contentPlans.length && !seasonalIdeas.length) return null;

  const site = seoSiteUrl(model.data);
  const homeLabel = ui("pages.home");
  const sortedSeasonal = [...seasonalIdeas].sort(
    (a, b) => seasonalPlanningOrder(a, now) - seasonalPlanningOrder(b, now),
  );
  const month = (period: string) =>
    seoResultFormat.dateTime(new Date(`${period}-01T12:00:00Z`), {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  const day = (value: Date | string) =>
    seoResultFormat.dateTime(new Date(value), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  return (
    <ul
      role="list"
      data-testid="seo-content-action-rows"
      aria-label={ui("actions.contentMovesTitle")}
      className={cn(embedded ? "divide-y" : SEO_ROW_LIST_CLASS)}
    >
      {contentPlans.map(({ idea, gap, related }) => {
        const band = seoDifficultyBand(idea.difficulty);
        const facts = {
          measured: idea.volume !== null && band ? "yes" : "no",
          keyword: idea.keyword,
          volume: idea.volume ?? "",
          market: seoMarketName(
            SEO_RESULT_LOCALE,
            idea.countryCode,
            idea.languageCode,
          ),
          difficulty: band
            ? result(`keywords.difficulty.${band}`).toLocaleLowerCase(
                SEO_RESULT_LOCALE,
              )
            : "",
          value: idea.difficulty === null ? "" : Math.round(idea.difficulty),
          site: seoKeywordBriefSite(idea.pageUrl, model.data),
          feature: idea.feature ?? "none",
        };
        const title =
          idea.editorial?.angle?.nextStep ??
          result(gap ? "keywords.planning.gap" : "keywords.planning.idea", {
            keyword: idea.keyword,
            feature: idea.feature!,
          });

        return (
          <li
            key={`plan:${idea.id}`}
            lang="en"
            className="flex items-stretch gap-3 px-3 py-3 text-sm [overflow-wrap:anywhere]"
          >
            <span
              aria-hidden
              className={cn(
                "w-1 shrink-0 rounded-full forced-colors:bg-[CanvasText]",
                gap
                  ? SEO_SEVERITY_MARK_CLASS.major
                  : SEO_SEVERITY_MARK_CLASS.minor,
              )}
            />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium break-words">{title}</p>
                    <SeoTooltip
                      content={ui(
                        gap ? "tooltips.contentGap" : "tooltips.contentRelated",
                      )}
                    >
                      <Badge
                        data-slot="badge"
                        variant={gap ? "secondary" : "outline"}
                        className="cursor-default text-xs"
                      >
                        {ui(
                          gap
                            ? "keywords.planning.badge.gap"
                            : "keywords.planning.badge.idea",
                        )}
                      </Badge>
                    </SeoTooltip>
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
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
                    {idea.volume !== null ? (
                      <span className="tabular-nums">
                        {result("keywords.planning.basis", {
                          volume: idea.volume,
                          market: seoMarketName(
                            SEO_RESULT_LOCALE,
                            idea.countryCode,
                            idea.languageCode,
                          ),
                        })}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {wizard ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        wizard.openNewTaskWizard({
                          prompt: result("keywords.map.brief", facts),
                          projectId: model.data.projectId ?? null,
                        });
                      }}
                    >
                      <PencilLine aria-hidden />
                      {ui("keywords.map.contentTask")}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      model.openChat(result("keywords.map.question", facts));
                    }}
                  >
                    <Bot aria-hidden />
                    {ui("keywords.map.ask")}
                  </Button>
                </div>
              </div>
              {related.length > 0 ? (
                <details className="text-xs">
                  <SeoFoldSummary className="text-muted-foreground min-h-8 w-fit text-xs font-medium">
                    {ui("actions.queue.details")}
                  </SeoFoldSummary>
                  <p className="text-muted-foreground pt-1.5">
                    {result("keywords.planning.related", {
                      queries: seoResultFormat.list(related),
                    })}
                  </p>
                </details>
              ) : null}
            </div>
          </li>
        );
      })}

      {sortedSeasonal.map((idea) => {
        const comparison = idea.comparison;
        const counts = [comparison?.leadMonth, comparison?.eventMonth].flatMap(
          (row) =>
            row?.volume == null
              ? []
              : [
                  seasonalT("count", {
                    month: month(row.period),
                    volume: row.volume,
                  }),
                ],
        );
        const status = comparison?.status;
        const hasComparison =
          status === "above_baseline" || status === "no_observed_rise";
        const timing = seasonalIdeaTiming(idea, now);
        const isPrepareNow = timing.upcoming.includes(timing.currentMonth);
        const timingStatus = timing.passed
          ? "passed"
          : isPrepareNow
            ? "now"
            : timing.upcoming.length > 0
              ? "upcoming"
              : null;
        const action = model.data.actions.find(
          (row) => row.id === idea.actionId,
        );
        const plan =
          idea.contentPlan?.disposition === "clarify" && !action
            ? undefined
            : idea.contentPlan;
        const queryIdeas =
          plan?.experiment?.targetQueries ?? idea.keywordIdeas ?? [];
        const signal = seasonalPlanningSignal(idea, timing.upcoming);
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

        const rail =
          timingStatus === "now"
            ? SEO_SEVERITY_MARK_CLASS.major
            : timingStatus === "upcoming"
              ? SEO_SEVERITY_MARK_CLASS.minor
              : "bg-border";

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
            className="flex items-stretch gap-3 px-3 py-3 text-sm [overflow-wrap:anywhere]"
          >
            <span
              aria-hidden
              className={cn(
                "w-1 shrink-0 rounded-full forced-colors:bg-[CanvasText]",
                rail,
              )}
            />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium break-words">
                      <bdi lang={idea.language}>{idea.keyword}</bdi>
                    </p>
                    {timingStatus ? (
                      <SeoTooltip
                        content={tooltips(
                          SEASONAL_TIMING_TOOLTIP_KEY[timingStatus],
                        )}
                      >
                        <Badge
                          data-slot="badge"
                          variant={
                            timingStatus === "now" ? "secondary" : "outline"
                          }
                          className="cursor-default text-xs"
                        >
                          {display(`badge.${timingStatus}`)}
                        </Badge>
                      </SeoTooltip>
                    ) : null}
                  </div>
                  <div
                    lang="en"
                    className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs"
                  >
                    <SeoPageLink
                      url={idea.url}
                      site={site}
                      label={seoPageName(idea.url, site, homeLabel)}
                      quiet
                    />
                    <span>
                      {seasonalT("audit", {
                        market: seoMarketName(
                          SEO_RESULT_LOCALE,
                          idea.country,
                          idea.language,
                        ),
                        date: day(idea.asOf),
                      })}
                    </span>
                    {timing.upcoming.length > 0 ? (
                      <span className="text-foreground font-medium">
                        {seasonalT(isPrepareNow ? "prepareNow" : "prepareFor", {
                          start: month(timing.prepareFrom),
                          months: seoResultFormat.list(
                            timing.upcoming.map(month),
                          ),
                        })}
                      </span>
                    ) : timing.passed ? (
                      <span>
                        {seasonalT("passed", {
                          timing: idea.event
                            ? day(idea.event.date)
                            : seoResultFormat.list(
                                timing.passedMonths.map(month),
                              ),
                        })}
                      </span>
                    ) : null}
                  </div>
                  {!timing.passed ? (
                    <p lang="en" className="text-muted-foreground text-xs">
                      {plan
                        ? `${seasonalT(plan.disposition, { task: plan.readerTask })} ${plan.nextStep}`
                        : action && idea.action === "improve_existing_page"
                          ? seasonalT("improve_existing_page", {
                              audience: idea.audience,
                            })
                          : seasonalT(signal ? "draft" : "inspectIntent", {
                              keyword: idea.keyword,
                            })}
                    </p>
                  ) : null}
                  {action?.status === "unavailable" ? (
                    <p className="text-muted-foreground text-xs">
                      {tActions("unavailable")}
                    </p>
                  ) : null}
                </div>
                {action && (action.taskId || !timing.passed) ? (
                  <div className="shrink-0">
                    <SeoActionTaskButton action={action} model={model} />
                  </div>
                ) : null}
              </div>

              <details className="text-xs">
                <SeoFoldSummary className="text-muted-foreground min-h-8 w-fit text-xs font-medium">
                  {ui("actions.queue.details")}
                </SeoFoldSummary>
                <div className="grid gap-3 pt-2 pb-1 text-xs sm:grid-cols-2">
                  <div className="space-y-2">
                    <p className="text-muted-foreground font-medium">
                      {display("whyThisPage")}
                    </p>
                    <div lang="en" className="space-y-2">
                      {idea.marketBasis ? (
                        <p>{seasonalT("marketScenario")}</p>
                      ) : null}
                      {idea.event ? (
                        <div>
                          <p className="font-medium">
                            {seasonalT("datedEvent", {
                              event: idea.event.name,
                              date: day(idea.event.date),
                            })}
                          </p>
                          <p className="text-muted-foreground">
                            {idea.event.scope}
                          </p>
                        </div>
                      ) : null}
                      <blockquote
                        dir="auto"
                        lang=""
                        className="border-s-2 ps-3"
                      >
                        {plan?.passage ?? idea.pageQuote}
                      </blockquote>
                      {queryIdeas.length > 0 ? (
                        <p className="text-muted-foreground">
                          {seasonalT("keywordTest", {
                            queries: seoResultFormat.list(queryIdeas),
                          })}
                        </p>
                      ) : null}
                      {plan?.experiment ? (
                        <ul className="text-muted-foreground list-disc space-y-1 ps-4">
                          <li>
                            {seasonalT("hypothesis", {
                              reason: plan.experiment.hypothesis,
                            })}
                          </li>
                          <li>
                            {seasonalT("checkOutcome", {
                              check: plan.experiment.successCheck,
                            })}
                          </li>
                        </ul>
                      ) : null}
                      {!timing.passed && checks.length > 0 ? (
                        <ul className="text-muted-foreground list-disc space-y-0.5 ps-4">
                          {checks.map((check) => (
                            <li key={check}>{seasonalT(check)}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <p className="text-muted-foreground font-medium">
                      {display("lastYearsDemand")}
                    </p>
                    <div lang="en" className="space-y-2">
                      {firstWindow ? (
                        <p className="text-foreground font-medium tabular-nums">
                          {seasonalT("peakVsTypical", {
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
                              title={seasonalT("count", {
                                month: month(bar.period),
                                volume: bar.volume,
                              })}
                              data-peak={bar.peak ? true : undefined}
                              className={cn(
                                "block min-w-0 flex-1 rounded-t-xs",
                                bar.peak ? "bg-chart-2" : "bg-muted",
                              )}
                              style={{ height: `${bar.heightPx}px` }}
                            />
                          ))}
                        </div>
                      ) : null}
                      {signal ? (
                        <p className="text-muted-foreground">
                          {seasonalT(signal.key, {
                            month: seoResultFormat.list(
                              signal.months.map(month),
                            ),
                            count: signal.count,
                            rise: signal.rise ?? 0,
                          })}
                        </p>
                      ) : null}
                      {signal?.trends.map((row) => (
                        <p
                          key={row.historicalPeriod}
                          className="text-muted-foreground"
                        >
                          {seasonalT(
                            row.peak ? "trendsAgree" : "trendsDiffer",
                            {
                              month: month(row.historicalPeriod),
                            },
                          )}
                        </p>
                      ))}
                      {hasComparison || noWindowRise ? (
                        <p className="text-muted-foreground">
                          {seasonalT(hasComparison ? status : "noWindowRise")}
                        </p>
                      ) : null}
                      {!timing.passed &&
                      !hasComparison &&
                      !idea.windows.length ? (
                        <p className="text-muted-foreground">
                          {seasonalT("verifyDemand")}
                        </p>
                      ) : null}
                      {idea.windows.map((window) => (
                        <p key={window.targetPeriod}>
                          {seasonalT(
                            window.referenceMonths ? "windowOther" : "window",
                            {
                              months: seoResultFormat.list(
                                (window.referenceMonths ?? []).map(month),
                              ),
                              target: month(window.targetPeriod),
                              prior: month(window.historicalPeriod),
                              volume: window.historicalVolume,
                              baseline: window.baselineMedian,
                            },
                          )}
                        </p>
                      ))}
                      {idea.windows.flatMap((w) =>
                        w.earlierCycle
                          ? [
                              <p key={w.earlierCycle.historicalPeriod}>
                                {seasonalT("earlierWindow", {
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
                          {seasonalT("earlierEvent", {
                            date: day(
                              comparison.earlierEdition.previousEventDate,
                            ),
                            baseline: comparison.earlierEdition.baselineMedian,
                            counts: seoResultFormat.list(
                              [
                                comparison.earlierEdition.leadMonth,
                                comparison.earlierEdition.eventMonth,
                              ].flatMap((r) =>
                                r.volume === null
                                  ? []
                                  : [
                                      seasonalT("count", {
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
                          {seasonalT("incompleteComparison", {
                            counts: seoResultFormat.list(counts),
                          })}
                        </p>
                      ) : null}
                      {timing.observed.length > 0 ? (
                        <p>
                          {seasonalT("observed", {
                            counts: seoResultFormat.list(
                              timing.observed.map((row) =>
                                seasonalT("count", {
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
                          {seasonalT("comparison", {
                            counts: seoResultFormat.list(counts),
                            baseline: comparison.baselineMedian,
                          })}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </div>
              </details>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
