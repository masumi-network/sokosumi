import { useFormatter, useTranslations } from "next-intl";
import { seoResultFormat } from "@/i18n/seo-result-messages";
import {
  activeSeasonalIdea,
  type SeasonalIdea,
  seasonalIdeaTiming,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** A `YYYY-MM` period as its month and year, in the result locale. */
const monthLabel = (
  period: string,
  format: Pick<typeof seoResultFormat, "dateTime">,
) =>
  format.dateTime(new Date(period + "-01T12:00:00Z"), {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

export const seoSeasonalMonth = (period: string) =>
  monthLabel(period, seoResultFormat);

/** Why the audit calls a keyword seasonal: last year's rise, Google Trends, or the demand check still due. */
export function SeoSeasonalEvidence({
  idea,
  timing,
}: {
  idea: SeasonalIdea;
  timing: ReturnType<typeof seasonalIdeaTiming>;
}) {
  const format = useFormatter();
  const t = useTranslations("App.Seo.keywords.seasonal");
  const signal = timing.signal;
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
            month: format.list(
              signal.months.map((period) => monthLabel(period, format)),
            ),
            count: signal.count,
            rise: signal.rise ?? 0,
          })}
        </p>
      )}
      {signal?.trends.map((row) => (
        <p key={row.historicalPeriod} className="text-muted-foreground text-xs">
          {t(row.peak ? "trendsAgree" : "trendsDiffer", {
            month: monthLabel(row.historicalPeriod, format),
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
  const result = useTranslations("App.Seo");
  const format = useFormatter();
  const t = useTranslations("App.Seo.keywords.seasonal");
  const now = useSeasonalClock(Boolean(model.data.seasonalIdeas?.length));
  const match = activeSeasonalIdea(model.data.seasonalIdeas, keyword, now);
  if (!match) return null;
  const { idea, timing, isNow } = match;
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground text-xs">
        {result("keywords.shortlist.why.seasonal")}
      </p>
      {idea.event && (
        <p className="font-medium">
          {t("datedEvent", {
            event: idea.event.name,
            date: format.dateTime(new Date(idea.event.date), {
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
            start: monthLabel(timing.prepareFrom, format),
            months: format.list(
              timing.upcoming.map((period) => monthLabel(period, format)),
            ),
          })}
        </p>
      )}
      <SeoSeasonalEvidence idea={idea} timing={timing} />
    </div>
  );
}
