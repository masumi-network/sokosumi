"use client";
import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { SeoPeriod } from "./seo-date";
import {
  countryName,
  marketName,
  seoCountryRegion,
  type seoMarketEvidence,
} from "./seo-markets-model";
import { SEO_STACKED_TABLE_CLASS } from "./seo-shared";

export function CountryRankings({
  result,
  market,
}: {
  result: NonNullable<
    NonNullable<ProjectSeoWorkspace["strategy"]>["rankingMarkets"]
  >[number];
  market: ReturnType<typeof seoMarketEvidence>;
}) {
  const t = useSeoResultTranslations("App.Seo.markets");
  const format = useSeoResultFormatter();
  const { countryCode, languageCode, rows, visibility, targeting } = result;
  const country = countryName(countryCode);
  const heading = t("rankingTitle", {
    market: marketName(countryCode, languageCode),
  });
  const summary = [
    visibility?.top10 != null &&
      t("rankingTop", { count: format.number(visibility.top10) }),
    visibility?.next10 != null &&
      t("rankingNear", { count: format.number(visibility.next10) }),
    visibility?.visits != null &&
      t("rankingVisits", {
        count: format.number(Math.round(visibility.visits)),
      }),
  ]
    .filter(Boolean)
    .join(" · ");
  const google = market.rankingSearch;
  const actual = google?.countries?.rows.find(
    (r) => seoCountryRegion(r.key) === countryCode,
  );
  const rivals = market.site?.markets?.rows.find(
    (r) => r.country === countryCode && r.language === languageCode,
  );
  const percent = (value: number) =>
    format.number(value, { style: "percent", maximumFractionDigits: 1 });
  return (
    <details className="space-y-3 border-b pb-4">
      <summary className="cursor-pointer font-medium">{heading}</summary>
      {targeting && (
        <p>
          {targeting === "regional"
            ? t("rankingRegional", { tag: languageCode + "-" + countryCode })
            : targeting === "language"
              ? t("rankingLanguage", { country })
              : t("rankingUnconfirmed")}
        </p>
      )}
      {actual && google && (
        <div className="space-y-1">
          <p className="text-muted-foreground text-xs">
            {t("rankingGoogle")} ·{" "}
            <SeoPeriod
              report
              from={new Date(google.from).toISOString().slice(0, 10)}
              to={new Date(google.to).toISOString().slice(0, 10)}
            />
          </p>
          <p className="font-medium tabular-nums">
            {t("rankingClicks", {
              clicks: format.number(actual.clicks),
              impressions: format.number(actual.impressions),
            })}
            {actual.impressions > 0 && (
              <> · {percent(actual.clicks / actual.impressions)} CTR</>
            )}
          </p>
          {google.coverage === "partial" && (
            <p className="text-muted-foreground text-xs">{t("partial")}</p>
          )}
        </div>
      )}
      {rivals?.of && rivals.ownShare != null ? (
        <p>
          {t("rankingBenchmark", {
            country,
            own: percent(rivals.ownShare),
            count: rivals.of,
            share: percent(rivals.share),
          })}
        </p>
      ) : null}
      {!rows.length ? (
        <p className="text-muted-foreground text-xs">{t("rankingMissing")}</p>
      ) : (
        <>
          <div className="space-y-1">
            <p className="text-muted-foreground text-xs">
              {t("rankingSource")}
            </p>
            {summary && <p className="font-medium tabular-nums">{summary}</p>}
          </div>
          {rows.some((r) => r.intent === "navigational") && (
            <p className="text-muted-foreground text-sm">
              {t("rankingCaution")}
            </p>
          )}
          <Table
            className={`${SEO_STACKED_TABLE_CLASS} max-sm:[&_tbody_tr]:px-0`}
          >
            <caption className="sr-only">{heading}</caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t("rankingQuery")}</TableHead>
                <TableHead scope="col" className="text-right">
                  {t("rankingPosition")}
                </TableHead>
                <TableHead scope="col" className="text-right">
                  {t("rankingVolume")}
                </TableHead>
                <TableHead scope="col" className="sm:ps-6">
                  {t("rankingLocal")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(
                ({
                  keyword,
                  url,
                  position,
                  volume,
                  intent,
                  otherLanguage,
                  difficulty,
                  demand,
                  primary,
                  formats,
                }) => {
                  const description = [
                    intent && t(`intent_${intent}`),
                    difficulty != null &&
                      t("rankingDifficulty", {
                        score: format.number(difficulty),
                      }),
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <TableRow key={JSON.stringify([keyword, url, position])}>
                      <TableCell
                        data-label={t("rankingQuery")}
                        className="max-w-60 align-top whitespace-normal wrap-anywhere"
                      >
                        <strong className="font-medium">{keyword}</strong>
                        <span className="text-muted-foreground block text-xs">
                          {url}
                        </span>
                      </TableCell>
                      <TableCell
                        data-label={t("rankingPosition")}
                        className="text-right align-top tabular-nums"
                      >
                        {format.number(position)}
                      </TableCell>
                      <TableCell
                        data-label={t("rankingVolume")}
                        className="text-right align-top tabular-nums"
                      >
                        {volume === null ? t("unknown") : format.number(volume)}
                      </TableCell>
                      <TableCell
                        data-label={t("rankingLocal")}
                        className="max-w-sm space-y-1 align-top whitespace-normal sm:ps-6"
                      >
                        {description && <p>{description}</p>}
                        {otherLanguage && <p>{t("rankingOtherLanguage")}</p>}
                        {formats?.length ? (
                          <p className="text-muted-foreground text-xs">
                            {t("rankingFeatures")} ·{" "}
                            {formats.map((f) => t(`feature_${f}`)).join(", ")}
                          </p>
                        ) : null}
                        {demand && (
                          <p>
                            {t("rankingDemand", {
                              recent: format.number(demand.recent),
                              previous: format.number(demand.previous),
                              month: demand.through,
                            })}
                          </p>
                        )}
                        {primary && (
                          <p>
                            {t("rankingSame", {
                              country: countryName(primary.countryCode),
                              rank: format.number(primary.position),
                            })}
                            {primary.volume != null && (
                              <>
                                {" "}
                                ·{" "}
                                {t("rankingMonthly", {
                                  volume: format.number(primary.volume),
                                })}
                              </>
                            )}
                          </p>
                        )}
                        {!otherLanguage &&
                          !description &&
                          !formats?.length &&
                          !demand &&
                          !primary &&
                          t("unknown")}
                      </TableCell>
                    </TableRow>
                  );
                },
              )}
            </TableBody>
          </Table>
        </>
      )}
    </details>
  );
}
