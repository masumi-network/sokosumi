import type { ProjectSeoAction } from "@sokosumi/core-client";
import { seasonalUpdateHasPassed, seoSeasonalTiming } from "@sokosumi/utils";
import { useNow } from "next-intl";
import { normalizeQuery } from "./seo-search-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export type SeasonalIdea = NonNullable<
  SeoWorkspaceModel["data"]["seasonalIdeas"]
>[number];

/** One year of the query's monthly estimates is enough to read its pattern. */
export const SEASONAL_SHOWN_MONTHS = 12;

const MARKET_CLOCK_REFRESH_MS = 60_000;

export function useSeasonalClock(hasSeasonalDates: boolean) {
  return useNow({
    updateInterval: hasSeasonalDates ? MARKET_CLOCK_REFRESH_MS : undefined,
  });
}

/** The generated client revives instants as Dates; a plain JSON copy keeps the string. */
const instant = (value: Date | string) => new Date(value).getTime();

/** An idea seo-bot planned carries `passedAt`, even as null. */
function isPlannedSeasonalIdea(idea: SeasonalIdea) {
  return idea.passedAt !== undefined;
}

/** seo-bot states each window as instants on the market clock; the viewer's clock only compares them. */
export function seasonalIdeaTiming(idea: SeasonalIdea, now: Date) {
  const observed = (idea.observedMonths ?? []).slice(-SEASONAL_SHOWN_MONTHS);
  if (isPlannedSeasonalIdea(idea)) {
    const at = now.getTime();
    // A planned window without an end cannot be timed: neither upcoming nor passed.
    const ended = (w: SeasonalIdea["windows"][number]) =>
      !!w.endsAt && at >= instant(w.endsAt);
    const upcoming = idea.windows.filter((w) => !!w.endsAt && !ended(w));
    const first = upcoming[0];
    const isNow = !!first?.startsAt && at >= instant(first.startsAt);
    return {
      upcoming: upcoming.map((w) => w.targetPeriod),
      passedMonths: idea.windows.filter(ended).map((w) => w.targetPeriod),
      passed: idea.passedAt != null && at >= instant(idea.passedAt),
      isNow,
      // Shown only beside an upcoming window.
      prepareFrom:
        (first && isNow ? first.targetPeriod : first?.prepareFrom) ?? "",
      signal: first?.planningSignal ?? null,
      observed,
    };
  }
  // Legacy: reports from before seo-bot passedAt (masumi-network/seo-bot#678). Remove when no shown report predates it.
  const timing = seoSeasonalTiming(idea, now);
  const target = timing.upcoming.toSorted()[0];
  const preparation = target && new Date(target + "-01T12:00:00Z");
  if (preparation) preparation.setUTCMonth(preparation.getUTCMonth() - 1);
  const previous = preparation ? preparation.toISOString().slice(0, 7) : null;
  return {
    upcoming: timing.upcoming,
    passedMonths: timing.passedMonths,
    passed: timing.passed,
    isNow: timing.upcoming.includes(timing.currentMonth),
    prepareFrom:
      previous && previous > timing.currentMonth
        ? previous
        : timing.currentMonth,
    signal: seasonalPlanningSignal(idea, timing.upcoming),
    observed,
  };
}

/** The seasonal idea behind a keyword's Ideas pill: not passed, and one whose preparation starts this month wins. */
export function activeSeasonalIdea(
  ideas: readonly SeasonalIdea[] | null | undefined,
  keyword: string,
  now: Date,
) {
  const key = normalizeQuery(keyword);
  let upcoming: {
    idea: SeasonalIdea;
    timing: ReturnType<typeof seasonalIdeaTiming>;
    isNow: boolean;
  } | null = null;
  for (const idea of ideas ?? []) {
    if (normalizeQuery(idea.keyword) !== key) continue;
    const timing = seasonalIdeaTiming(idea, now);
    if (timing.passed) continue;
    if (timing.isNow) return { idea, timing, isNow: true };
    upcoming ??= { idea, timing, isNow: false };
  }
  return upcoming;
}

// Legacy: reports from before seo-bot passedAt (masumi-network/seo-bot#678). Remove when no shown report predates it.
/** Summarize identical comparisons once. A zero baseline supports an absolute count only. */
function seasonalPlanningSignal(idea: SeasonalIdea, upcoming: string[]) {
  const windows = idea.windows.filter((w) => upcoming.includes(w.targetPeriod));
  const first = windows[0];
  if (!first) return null;
  const matching = windows.filter(
    (w) =>
      w.historicalVolume === first.historicalVolume &&
      w.baselineMedian === first.baselineMedian &&
      !!w.earlierCycle === !!first.earlierCycle,
  );
  const rise =
    first.baselineMedian > 0
      ? Math.round(
          (100 * (first.historicalVolume - first.baselineMedian)) /
            first.baselineMedian,
        )
      : null;
  const key =
    rise === null
      ? "zeroSignal"
      : first.earlierCycle
        ? "repeatSignal"
        : "singleSignal";
  return {
    key,
    rise,
    count: first.historicalVolume,
    months: matching.map((w) => w.historicalPeriod),
    trends:
      idea.trendComparison?.filter((row) =>
        windows.some((w) => w.historicalPeriod === row.historicalPeriod),
      ) ?? [],
  } as const;
}

/** Surface a usable editorial plan first. Repeated evidence breaks ties between equally actionable ideas. */
export function seasonalPlanningOrder(idea: SeasonalIdea, now: Date) {
  if (seasonalIdeaTiming(idea, now).passed) return 4;
  if (idea.marketBasis) return 3;
  if (idea.contentPlan?.experiment || idea.actionId) return 0;
  if (
    idea.windows.some((w) => w.earlierCycle) ||
    idea.comparison?.earlierEdition
  )
    return 1;
  return 2;
}

export function canDraftSeoAction(
  data: SeoWorkspaceModel["data"],
  action: Pick<ProjectSeoAction, "id" | "status">,
  now: Date,
) {
  if (!data.availableActions.canEdit || action.status !== "recommended")
    return false;
  if (!action.id.startsWith("seasonal:")) return true;
  const idea = data.seasonalIdeas?.find((row) => row.actionId === action.id);
  if (!idea) return false;
  if (isPlannedSeasonalIdea(idea))
    return (
      idea.draftableUntil == null ||
      now.getTime() < instant(idea.draftableUntil)
    );
  // Legacy: reports from before seo-bot passedAt (masumi-network/seo-bot#678). Remove when no shown report predates it.
  return !seasonalUpdateHasPassed(idea, now);
}
