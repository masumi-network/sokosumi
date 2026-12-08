"use client";

import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { SEO_RESULT_LOCALE, seoResultFormat } from "@/i18n/seo-result-messages";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoActionTaskButton } from "./seo-action-finding";
import {
  seasonalIdeaTiming,
  seasonalPlanningOrder,
  seasonalPlanningSignal,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import {
  SeoFoldSummary,
  SeoPageText,
  SeoSection,
  seoMarketName,
} from "./seo-shared";
import { SeoTooltip } from "./seo-tooltip";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const SEASONAL_TIMING_TOOLTIP_KEY = {
  now: "seasonalPrepare",
  upcoming: "seasonalUpcoming",
  passed: "seasonalPassed",
} as const;

export function SeoSeasonalIdeas({ model }: { model: SeoWorkspaceModel }) {
  const tActions = useTranslations("App.Seo.actions");
  const display = useTranslations("App.Seo.keywords.seasonal");
  const tooltips = useTranslations("App.Seo.tooltips");
  const t = useSeoResultTranslations("App.Seo.keywords.seasonal");
  const locale = useLocale();
  const now = useSeasonalClock(!!model.data.seasonalIdeas?.length);
  if (!model.data.seasonalIdeas?.length) return null;
  const query = model.keywordSearch.trim().toLocaleLowerCase(locale);
  const ideas = model.data.seasonalIdeas.filter((idea) =>
    [
      idea.keyword,
      idea.event?.name,
      ...(idea.contentPlan?.experiment?.targetQueries ??
        idea.keywordIdeas ??
        []),
    ].some((label) => label?.toLocaleLowerCase(locale).includes(query)),
  );
  ideas.sort(
    (a, b) => seasonalPlanningOrder(a, now) - seasonalPlanningOrder(b, now),
  );
  if (!ideas.length) return null;
  const month = (period: string) =>
    seoResultFormat.dateTime(new Date(period + "-01T12:00:00Z"), {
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
    <SeoSection title={display("title")} strong>
      <ul className="space-y-3">
        {ideas.map((idea) => {
          const comparison = idea.comparison;
          const counts = [
            comparison?.leadMonth,
            comparison?.eventMonth,
          ].flatMap((row) =>
            row?.volume == null
              ? []
              : [t("count", { month: month(row.period), volume: row.volume })],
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
          // What to confirm before acting, as one list: separate grey lines
          // read like more evidence and hid where the checks begin.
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
          return (
            <li
              key={JSON.stringify([
                idea.url,
                idea.country,
                idea.language,
                idea.keyword,
                idea.audience,
                idea.event?.date,
              ])}
              className={cn(
                HOLDER_ITEM_CLASS,
                "space-y-2.5 p-4 text-sm wrap-anywhere",
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold">
                      <bdi lang={idea.language}>{idea.keyword}</bdi>
                    </h3>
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
                  {/* Market and audit date sit under the search they qualify. */}
                  <p lang="en" className="text-muted-foreground text-xs">
                    {t("audit", {
                      market: seoMarketName(
                        SEO_RESULT_LOCALE,
                        idea.country,
                        idea.language,
                      ),
                      date: day(idea.asOf),
                    })}
                  </p>
                </div>
                {action && (action.taskId || !timing.passed) ? (
                  <div className="shrink-0">
                    <SeoActionTaskButton action={action} model={model} />
                  </div>
                ) : null}
              </div>

              {!timing.passed && (
                <div lang="en" className="space-y-1.5">
                  <SeoPageText url={idea.url} workspace={model.data} />
                  {plan ? (
                    <>
                      <p className="font-medium">
                        {t(plan.disposition, { task: plan.readerTask })}
                      </p>
                      <p className="text-muted-foreground">{plan.nextStep}</p>
                    </>
                  ) : (
                    <p>
                      {action && idea.action === "improve_existing_page"
                        ? t("improve_existing_page", {
                            audience: idea.audience,
                          })
                        : t(signal ? "draft" : "inspectIntent", {
                            keyword: idea.keyword,
                          })}
                    </p>
                  )}
                  {queryIdeas.length > 0 && (
                    <p className="text-muted-foreground text-xs">
                      {t("keywordTest", {
                        queries: seoResultFormat.list(queryIdeas),
                      })}
                    </p>
                  )}
                </div>
              )}

              <div lang="en" className="space-y-1">
                {idea.marketBasis && (
                  <p className="text-sm">{t("marketScenario")}</p>
                )}
                {idea.event && (
                  <>
                    <p className="text-sm font-medium">
                      {t("datedEvent", {
                        event: idea.event.name,
                        date: day(idea.event.date),
                      })}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {idea.event.scope}
                    </p>
                  </>
                )}
                {timing.upcoming.length > 0 && (
                  <p className="text-sm font-medium">
                    {t(isPrepareNow ? "prepareNow" : "prepareFor", {
                      start: month(timing.prepareFrom),
                      months: seoResultFormat.list(timing.upcoming.map(month)),
                    })}
                  </p>
                )}
                {timing.passed && (
                  <p className="text-sm font-medium">
                    {t("passed", {
                      timing: idea.event
                        ? day(idea.event.date)
                        : seoResultFormat.list(timing.passedMonths.map(month)),
                    })}
                  </p>
                )}
                {action?.status === "unavailable" && (
                  <p className="text-muted-foreground text-sm">
                    {tActions("unavailable")}
                  </p>
                )}
                {signal && (
                  <p className="text-muted-foreground text-xs">
                    {t(signal.key, {
                      month: seoResultFormat.list(signal.months.map(month)),
                      count: signal.count,
                      rise: signal.rise ?? 0,
                    })}
                  </p>
                )}
                {signal?.trends.map((row) => (
                  <p
                    key={row.historicalPeriod}
                    className="text-muted-foreground text-xs"
                  >
                    {t(row.peak ? "trendsAgree" : "trendsDiffer", {
                      month: month(row.historicalPeriod),
                    })}
                  </p>
                ))}
                {(hasComparison || noWindowRise) && (
                  <p className="text-muted-foreground text-xs">
                    {t(hasComparison ? status : "noWindowRise")}
                  </p>
                )}
                {!timing.passed && !hasComparison && !idea.windows.length && (
                  <p className="text-muted-foreground text-xs">
                    {t("verifyDemand")}
                  </p>
                )}
              </div>

              <details className="border-t pt-2 text-sm">
                <SeoFoldSummary className="text-muted-foreground min-h-8 w-fit text-xs font-medium">
                  {display(plan?.experiment ? "whyTest" : "evidence")}
                </SeoFoldSummary>
                <div lang="en" className="space-y-2 pt-1.5 pb-1 text-xs">
                  {plan?.experiment && (
                    <>
                      <p>
                        {t("hypothesis", {
                          reason: plan.experiment.hypothesis,
                        })}
                      </p>
                      <p>
                        {t("checkOutcome", {
                          check: plan.experiment.successCheck,
                        })}
                      </p>
                    </>
                  )}
                  {!timing.passed && checks.length > 0 && (
                    <ul
                      lang="en"
                      className="text-muted-foreground list-disc space-y-0.5 ps-5"
                    >
                      {checks.map((check) => (
                        <li key={check}>{t(check)}</li>
                      ))}
                    </ul>
                  )}
                  {timing.passed && (
                    <SeoPageText url={idea.url} workspace={model.data} />
                  )}
                  <blockquote dir="auto" lang="" className="border-s-2 ps-3">
                    {plan?.passage ?? idea.pageQuote}
                  </blockquote>
                  {idea.windows.map((window) => (
                    <p key={window.targetPeriod}>
                      {t(window.referenceMonths ? "windowOther" : "window", {
                        months: seoResultFormat.list(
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
                            {t("earlierWindow", {
                              month: month(w.earlierCycle.historicalPeriod),
                              volume: w.earlierCycle.historicalVolume,
                              baseline: w.earlierCycle.baselineMedian,
                            })}
                          </p>,
                        ]
                      : [],
                  )}
                  {comparison?.earlierEdition && (
                    <p>
                      {t("earlierEvent", {
                        date: day(comparison.earlierEdition.previousEventDate),
                        baseline: comparison.earlierEdition.baselineMedian,
                        counts: seoResultFormat.list(
                          [
                            comparison.earlierEdition.leadMonth,
                            comparison.earlierEdition.eventMonth,
                          ].flatMap((r) =>
                            r.volume === null
                              ? []
                              : [
                                  t("count", {
                                    month: month(r.period),
                                    volume: r.volume,
                                  }),
                                ],
                          ),
                        ),
                      })}
                    </p>
                  )}
                  {counts.length > 0 && !hasComparison && (
                    <p>
                      {t("incompleteComparison", {
                        counts: seoResultFormat.list(counts),
                      })}
                    </p>
                  )}
                  {timing.observed.length > 0 && (
                    <p>
                      {t("observed", {
                        counts: seoResultFormat.list(
                          timing.observed.map((row) =>
                            t("count", {
                              month: month(row.period),
                              volume: row.volume,
                            }),
                          ),
                        ),
                      })}
                    </p>
                  )}
                  {hasComparison && comparison?.baselineMedian != null && (
                    <p>
                      {t("comparison", {
                        counts: seoResultFormat.list(counts),
                        baseline: comparison.baselineMedian,
                      })}
                    </p>
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </SeoSection>
  );
}
