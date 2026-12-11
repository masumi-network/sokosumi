import { seoResultFormat } from "@/i18n/seo-result-messages";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import {
  activeSeasonalIdea,
  type SeasonalIdea,
  seasonalIdeaTiming,
  seasonalPlanningSignal,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** A `YYYY-MM` period as its month and year, in the result locale. */
export const seoSeasonalMonth = (period: string) =>
  seoResultFormat.dateTime(new Date(period + "-01T12:00:00Z"), {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** Why the audit calls a keyword seasonal: last year's rise, Google Trends, or the demand check still due. */
export function SeoSeasonalEvidence({
  idea,
  timing,
}: {
  idea: SeasonalIdea;
  timing: ReturnType<typeof seasonalIdeaTiming>;
}) {
  const t = useSeoResultTranslations("App.Seo.keywords.seasonal");
  const signal = seasonalPlanningSignal(idea, timing.upcoming);
  const status = idea.comparison?.status;
  const hasComparison =
    status === "above_baseline" || status === "no_observed_rise";
  const noWindowRise =
    !idea.event && !idea.windows.length && timing.observed.length > 0;
  return (
    <>
      {signal && (
        <p className="text-muted-foreground text-xs">
          {t(signal.key, {
            month: seoResultFormat.list(signal.months.map(seoSeasonalMonth)),
            count: signal.count,
            rise: signal.rise ?? 0,
          })}
        </p>
      )}
      {signal?.trends.map((row) => (
        <p key={row.historicalPeriod} className="text-muted-foreground text-xs">
          {t(row.peak ? "trendsAgree" : "trendsDiffer", {
            month: seoSeasonalMonth(row.historicalPeriod),
          })}
        </p>
      ))}
      {(hasComparison || noWindowRise) && (
        <p className="text-muted-foreground text-xs">
          {t(hasComparison ? status : "noWindowRise")}
        </p>
      )}
      {!timing.passed && !hasComparison && !idea.windows.length && (
        <p className="text-muted-foreground text-xs">{t("verifyDemand")}</p>
      )}
    </>
  );
}

/** The seasonal reason under an Ideas row: its pill said "prepare now" or "upcoming" without saying why. */
export function SeoKeywordSeasonalReason({
  keyword,
  model,
}: {
  keyword: string;
  model: SeoWorkspaceModel;
}) {
  const result = useSeoResultTranslations("App.Seo");
  const t = useSeoResultTranslations("App.Seo.keywords.seasonal");
  const now = useSeasonalClock(Boolean(model.data.seasonalIdeas?.length));
  const match = activeSeasonalIdea(model.data.seasonalIdeas, keyword, now);
  if (!match) return null;
  const { idea, timing, isNow } = match;
  return (
    <div lang="en" className="space-y-1">
      <p className="text-muted-foreground text-xs">
        {result("keywords.shortlist.why.seasonal")}
      </p>
      {idea.event && (
        <p className="font-medium">
          {t("datedEvent", {
            event: idea.event.name,
            date: seoResultFormat.dateTime(new Date(idea.event.date), {
              dateStyle: "medium",
              timeZone: "UTC",
            }),
          })}
        </p>
      )}
      {/* An event or no-rise idea has no window months: "Prepare in … for ." would end on nothing. */}
      {timing.upcoming.length > 0 && (
        <p className="font-medium">
          {t(isNow ? "prepareNow" : "prepareFor", {
            start: seoSeasonalMonth(timing.prepareFrom),
            months: seoResultFormat.list(timing.upcoming.map(seoSeasonalMonth)),
          })}
        </p>
      )}
      <SeoSeasonalEvidence idea={idea} timing={timing} />
    </div>
  );
}
