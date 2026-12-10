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

export function SeoSeasonalIdeas({
  model,
  embedded = false,
}: {
  model: SeoWorkspaceModel;
  /** When embedded inside Actions' Content & seasonal moves section, omit the outer SeoSection wrapper. */
  embedded?: boolean;
}) {
  const tActions = useTranslations("App.Seo.actions");
  const display = useTranslations("App.Seo.keywords.seasonal");
  const tooltips = useTranslations("App.Seo.tooltips");
  const t = useSeoResultTranslations("App.Seo.keywords.seasonal");
  const locale = useLocale();
  const now = useSeasonalClock(!!model.data.seasonalIdeas?.length);
  if (!model.data.seasonalIdeas?.length) return null;
  const query = embedded
    ? ""
    : model.keywordSearch.trim().toLocaleLowerCase(locale);
  const ideas = query
    ? model.data.seasonalIdeas.filter((idea) =>
        [
          idea.keyword,
          idea.event?.name,
          ...(idea.contentPlan?.experiment?.targetQueries ??
            idea.keywordIdeas ??
            []),
        ].some((label) => label?.toLocaleLowerCase(locale).includes(query)),
      )
    : [...model.data.seasonalIdeas];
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
  const list = (
    <ul className="space-y-3">
      {ideas.map((idea) => {
        const comparison = idea.comparison;
        const counts = [comparison?.leadMonth, comparison?.eventMonth].flatMap(
          (row) =>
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
        const firstWindow = idea.windows[0];
        const bars = seasonalDemandBars(timing.observed, idea.windows);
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
              <div className="grid gap-3 pt-2 pb-1 text-xs sm:grid-cols-2">
                <div className="space-y-2">
                  <p className="text-muted-foreground font-medium">
                    {display("whyThisPage")}
                  </p>
                  <div lang="en" className="space-y-2">
                    <SeoPageText url={idea.url} workspace={model.data} />
                    <blockquote dir="auto" lang="" className="border-s-2 ps-3">
                      {plan?.passage ?? idea.pageQuote}
                    </blockquote>
                    {plan?.experiment && (
                      <ul className="text-muted-foreground list-disc space-y-1 ps-4">
                        <li>
                          {t("hypothesis", {
                            reason: plan.experiment.hypothesis,
                          })}
                        </li>
                        <li>
                          {t("checkOutcome", {
                            check: plan.experiment.successCheck,
                          })}
                        </li>
                      </ul>
                    )}
                    {!timing.passed && checks.length > 0 && (
                      <ul className="text-muted-foreground list-disc space-y-0.5 ps-4">
                        {checks.map((check) => (
                          <li key={check}>{t(check)}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-muted-foreground font-medium">
                    {display("lastYearsDemand")}
                  </p>
                  <div lang="en" className="space-y-2">
                    {firstWindow && (
                      <p className="text-foreground font-medium tabular-nums">
                        {t("peakVsTypical", {
                          peak: firstWindow.historicalVolume,
                          typical: firstWindow.baselineMedian,
                        })}
                      </p>
                    )}
                    {bars.length > 0 && (
                      <div
                        aria-hidden
                        data-testid="seo-seasonal-bars"
                        className="flex h-9 items-end gap-1 pt-1"
                      >
                        {bars.map((bar) => (
                          <span
                            key={bar.period}
                            title={t("count", {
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
                    )}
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
                </div>
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
  if (embedded) return list;
  return (
    <SeoSection title={display("title")} strong>
      {list}
    </SeoSection>
  );
}
