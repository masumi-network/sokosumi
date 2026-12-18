import type { SeoAuditBrief } from "@sokosumi/core-client";
import { seoResultFormat } from "@/i18n/seo-result-messages";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { SeoPeriod } from "./seo-date";

type FollowUp = SeoAuditBrief["followUps"][number];
type Control = NonNullable<
  SeoAuditBrief["followUps"][number]["goalInvestigation"]
>;
const CHANNELS = ["organic", "direct"] as const;
// A whole percent shows 5 and 4 events in 20,000 sessions as 0%.
const RATE_SIGNIFICANT_DIGITS = 3;
const PERIODS = [
  ["before", "earlier"],
  ["after", "selected"],
] as const;

export function SeoGoalInvestigation({ control }: { control: Control }) {
  const t = useSeoResultTranslations("App.Seo.brief.goalControl");
  return (
    <section lang="en" className="space-y-2 border-t pt-2">
      <h4 className="font-medium">{t("title", { event: control.event })}</h4>
      <p className="font-medium">{t(`verdict.${control.assessment}`)}</p>
      <p>
        <span className="text-muted-foreground">{t("recommendation")} </span>
        {t(`recommendations.${control.assessment}`)}
      </p>
      <div className="scroll-edge-x overflow-x-auto">
        <table className="w-full text-left tabular-nums">
          <caption className="sr-only">
            {t("title", { event: control.event })}
          </caption>
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="font-normal">
                <span className="sr-only">{t("period")}</span>
              </th>
              {CHANNELS.map((channel) => (
                <th key={channel} scope="col" className="font-normal">
                  {t(channel)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERIODS.map(([key, label]) => {
              const period = control[key];
              return (
                <tr key={key} className="border-t align-top">
                  <th scope="row" className="py-1 pr-2 font-normal">
                    <div>{t(label)}</div>
                    <div className="text-muted-foreground">
                      <SeoPeriod report from={period.from} to={period.to} />
                    </div>
                  </th>
                  {CHANNELS.map((channel) => (
                    <td key={channel} className="py-1 pr-2">
                      <div className="font-medium">
                        {seoResultFormat.number(period[channel].rate, {
                          style: "percent",
                          maximumSignificantDigits: RATE_SIGNIFICANT_DIGITS,
                        })}
                      </div>
                      <div className="text-muted-foreground">
                        {t("ofSessions", {
                          // Core rounds the same way when it compares counts.
                          events: Math.round(
                            period[channel].sessions * period[channel].rate,
                          ),
                          count: period[channel].sessions,
                        })}
                      </div>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-muted-foreground">
        {t("basis", { event: control.event })}
      </p>
      {control.weekdayMix === "uneven" && (
        <p className="text-muted-foreground">{t("weekdayMix")}</p>
      )}
    </section>
  );
}

export function SeoActionOutcome({
  followUp,
  completedAt,
}: {
  followUp: FollowUp;
  completedAt: Date;
}) {
  const t = useSeoResultTranslations("App.Seo.brief.goalControl");
  const period = followUp.latestClosedGoal;
  if (!period) return null;
  const completedDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: period.timeZone,
  }).format(new Date(completedAt));
  if (period.from <= completedDay) return null;
  return (
    <section lang="en" className="space-y-1 border-t pt-2">
      <h4 className="font-medium">
        {t("afterTask", {
          date: seoResultFormat.dateTime(new Date(completedAt), {
            dateStyle: "medium",
            timeZone: period.timeZone,
          }),
        })}
      </h4>
      <p>
        <SeoPeriod report from={period.from} to={period.to} /> ·{" "}
        {t("events", { count: period.count, event: period.event })}
      </p>
      <p className="text-muted-foreground">{t("attribution")}</p>
    </section>
  );
}
