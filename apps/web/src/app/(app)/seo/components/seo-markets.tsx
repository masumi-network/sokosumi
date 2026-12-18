"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { ArrowRight, Globe2, MessageSquare } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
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
import { cn } from "@/lib/utils";
import { SeoDate, SeoPeriod } from "./seo-date";
import {
  seoCountryRegion,
  seoMarketEvidence,
  seoMarketsShown,
} from "./seo-markets-model";
import {
  SEO_STACKED_TABLE_CLASS,
  SeoFoldSummary,
  SeoSection,
  SeoShowMore,
  seoPagePath,
  seoSiteUrl,
} from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const COUNTRIES_SHOWN = 5;
const regions = new Intl.DisplayNames(["en"], { type: "region" });
const languages = new Intl.DisplayNames(["en"], { type: "language" });
const countryName = (code: string) => {
  const region = seoCountryRegion(code);
  return /^[A-Z]{2}$/.test(region) ? (regions.of(region) ?? code) : code;
};
const marketName = (country: string, language: string) =>
  [
    countryName(country),
    /^[a-z]{2,3}$/i.test(language)
      ? (languages.of(language) ?? language)
      : language,
  ].join(" · ");

export function SeoMarkets({
  data,
  pageId,
  onAsk,
}: {
  data: ProjectSeoWorkspace;
  pageId?: string | null;
  onAsk?: (prompt: string) => void;
}) {
  const t = useSeoResultTranslations("App.Seo.markets");
  const format = useSeoResultFormatter();
  const [showAllCountries, setShowAllCountries] = useState(false);
  const market = seoMarketEvidence(data, pageId);
  const {
    site,
    page,
    pageUrl,
    evidence,
    foreign,
    primaryCountryCode,
    primaryShare,
    internationalShare,
    unidentifiedImpressions,
    candidates,
    others,
    versions,
  } = market;
  const comparison = site?.markets;
  const note = site?.marketNote;
  const countries = evidence?.countries;
  if (!seoMarketsShown(market)) return null;
  const siteUrl = seoSiteUrl(data);
  const percent = (value: number) =>
    format.number(value, { style: "percent", maximumFractionDigits: 1 });
  const wholePercent = (value: number) =>
    format.number(value, { style: "percent", maximumFractionDigits: 0 });
  const columns = [
    "market",
    "siteShare",
    "rivalShare",
    "products",
    "monthlyVisits",
  ] as const;
  const comparisonTable = (
    rows: NonNullable<typeof comparison>["rows"],
    caption: string,
  ) => (
    <Table className={SEO_STACKED_TABLE_CLASS}>
      <caption className="sr-only">{caption}</caption>
      <TableHeader>
        <TableRow>
          {columns.map((key) => (
            <TableHead
              key={key}
              scope="col"
              className={key === "market" ? undefined : "text-right"}
            >
              {t(key)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={`${row.country}-${row.language}`}>
            <TableCell data-label={t("market")}>
              <strong>{marketName(row.country, row.language)}</strong>
              {row.start && <> · {t("baseline")}</>}
              {row.regionVersion && (
                <small className="text-muted-foreground block">
                  {t("regionalVersion", { tag: row.regionVersion })}
                </small>
              )}
            </TableCell>
            <TableCell
              data-label={t("siteShare")}
              className="text-right tabular-nums"
            >
              {row.ownShare === null ? t("unknown") : percent(row.ownShare)}
            </TableCell>
            <TableCell
              data-label={t("rivalShare")}
              className="text-right tabular-nums"
            >
              {percent(row.share)}
            </TableCell>
            <TableCell
              data-label={t("products")}
              className="text-right tabular-nums"
            >
              {t("rivalCount", { count: row.rivals, total: row.of })}
            </TableCell>
            <TableCell
              data-label={t("monthlyVisits")}
              className="text-right tabular-nums"
            >
              {format.number(row.etv)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  const primaryCountry = primaryCountryCode
    ? countryName(primaryCountryCode)
    : null;
  const summaryBadge = candidates.length
    ? t("summaryCandidates", { count: candidates.length })
    : internationalShare !== null && primaryCountry
      ? t("summaryInternationalShare", {
          share: wholePercent(internationalShare),
          country: primaryCountry,
        })
      : foreign.length
        ? t("summaryCountries", { count: foreign.length })
        : null;
  const candidateLabels = format.list(
    candidates.map((row) => marketName(row.country, row.language)),
  );
  const visibleForeign = showAllCountries
    ? foreign
    : foreign.slice(0, COUNTRIES_SHOWN);
  const topForeignCountry = foreign[0] ? countryName(foreign[0].key) : null;
  const primaryBarPct =
    primaryShare !== null ? Math.max(0, Math.min(100, primaryShare * 100)) : 0;
  const intlBarPct =
    internationalShare !== null
      ? Math.max(0, Math.min(100, internationalShare * 100))
      : 0;
  const hasSecondaryDetails = Boolean(
    comparison && (others.length > 0 || comparison.hosts.length > 0),
  );

  return (
    <SeoSection
      title={t("title")}
      description={
        candidates.length
          ? t("verdictCandidates", { markets: candidateLabels })
          : foreign.length
            ? t("verdictPassive")
            : undefined
      }
      actions={
        summaryBadge ? (
          <Badge variant="outline" className="text-xs font-normal">
            {summaryBadge}
          </Badge>
        ) : undefined
      }
    >
      <div
        lang="en"
        data-testid="seo-markets-card"
        className={cn(HOLDER_ITEM_CLASS, "min-w-0 space-y-5 p-4 text-sm")}
      >
        {internationalShare !== null &&
        primaryShare !== null &&
        primaryCountry ? (
          <div className="space-y-2" data-testid="seo-markets-split">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
              <span className="text-foreground font-medium tabular-nums">
                {t("primarySplit", {
                  country: primaryCountry,
                  share: wholePercent(primaryShare),
                })}
              </span>
              <span className="text-muted-foreground tabular-nums">
                {t("internationalSplit", {
                  share: wholePercent(internationalShare),
                  count: foreign.length,
                })}
              </span>
            </div>
            <div
              aria-hidden
              className="bg-muted flex h-2 w-full overflow-hidden rounded-full"
            >
              <div
                className="bg-foreground h-full"
                style={{ width: `${primaryBarPct}%` }}
              />
              <div
                className="bg-border h-full"
                style={{ width: `${intlBarPct}%` }}
              />
            </div>
          </div>
        ) : null}
        {unidentifiedImpressions > 0 ? (
          <p className="text-muted-foreground text-xs">
            {t("unidentifiedImpressions", {
              count: unidentifiedImpressions,
              impressions: format.number(unidentifiedImpressions),
            })}
          </p>
        ) : null}

        {comparison ? (
          <div className="space-y-3">
            {candidates.length ? (
              <>
                {comparisonTable(candidates, t("title"))}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <p className="text-sm font-medium">
                    {t("next", { markets: candidateLabels })}
                  </p>
                  {onAsk ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        onAsk(t("askDraft", { markets: candidateLabels }))
                      }
                    >
                      <MessageSquare className="size-3.5" aria-hidden />
                      {t("askButton")}
                    </Button>
                  ) : null}
                </div>
              </>
            ) : (
              <p className="text-muted-foreground text-sm">
                {t(
                  comparison.outside === null
                    ? "noRivals"
                    : !comparison.siteVisits
                      ? "noSite"
                      : "noCandidates",
                )}
              </p>
            )}
          </div>
        ) : note ? (
          <p className="text-muted-foreground text-sm">
            {t(`note.${note}`)} · <SeoDate day report value={site.observedAt} />
          </p>
        ) : (
          <p className="text-muted-foreground text-sm">{t("missing")}</p>
        )}

        {countries && evidence ? (
          <div className="space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="text-sm font-medium">{t("observed")}</h4>
              <p className="text-muted-foreground text-xs">
                <SeoPeriod
                  report
                  from={new Date(evidence.from).toISOString().slice(0, 10)}
                  to={new Date(evidence.to).toISOString().slice(0, 10)}
                />{" "}
                · {t("selectedPages")}
              </p>
            </div>
            {evidence.coverage === "partial" ? (
              <p className="text-muted-foreground text-xs">{t("partial")}</p>
            ) : null}
            {foreign.length ? (
              <>
                <Table className={SEO_STACKED_TABLE_CLASS}>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">{t("countryColumn")}</TableHead>
                      <TableHead scope="col" className="text-right">
                        {t("impressionsColumn")}
                      </TableHead>
                      <TableHead scope="col" className="text-right">
                        {t("clicksColumn")}
                      </TableHead>
                      {internationalShare !== null ? (
                        <TableHead scope="col" className="text-right">
                          {t("shareColumn")}
                        </TableHead>
                      ) : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleForeign.map((row) => (
                      <TableRow key={row.key}>
                        <TableCell
                          data-label={t("countryColumn")}
                          className="font-medium"
                        >
                          {countryName(row.key)}
                        </TableCell>
                        <TableCell
                          data-label={t("impressionsColumn")}
                          className="text-right tabular-nums"
                        >
                          {format.number(row.impressions)}
                        </TableCell>
                        <TableCell
                          data-label={t("clicksColumn")}
                          className="text-muted-foreground text-right tabular-nums"
                        >
                          {format.number(row.clicks)}
                        </TableCell>
                        {internationalShare !== null ? (
                          <TableCell
                            data-label={t("shareColumn")}
                            className="text-muted-foreground text-right tabular-nums"
                          >
                            {row.share !== null
                              ? percent(row.share)
                              : t("unknown")}
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {foreign.length > COUNTRIES_SHOWN ? (
                  <SeoShowMore
                    more={t("moreCountries", {
                      count: foreign.length - COUNTRIES_SHOWN,
                    })}
                    expanded={showAllCountries}
                    onToggle={() => setShowAllCountries((open) => !open)}
                  />
                ) : null}
                {topForeignCountry ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <p className="text-muted-foreground text-xs">
                      {t("countryNext", { country: topForeignCountry })}
                    </p>
                    {onAsk && !candidates.length ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          onAsk(
                            t("askCountryDraft", {
                              country: topForeignCountry,
                            }),
                          )
                        }
                      >
                        <MessageSquare className="size-3.5" aria-hidden />
                        {t("askCountryButton", { country: topForeignCountry })}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-muted-foreground text-xs">{t("noExposure")}</p>
            )}
            {countries.truncated ? (
              <p className="text-muted-foreground text-xs">{t("truncated")}</p>
            ) : null}
          </div>
        ) : null}

        {versions.length > 0 ? (
          <div className="space-y-1.5 border-t pt-3">
            <p className="text-muted-foreground text-xs">
              {t("pageBasis")} ·{" "}
              <SeoDate report day value={page?.observedAt ?? null} />
              {pageUrl ? (
                <>
                  {" · "}
                  <span className="text-foreground font-medium break-all">
                    {(siteUrl ? seoPagePath(pageUrl, siteUrl) : null) ??
                      pageUrl}
                  </span>
                </>
              ) : null}
            </p>
            <ul className="text-muted-foreground space-y-1 text-xs">
              {versions.map((v) => (
                <li key={[v.language, v.country, v.url].join("|")}>
                  <span className="text-foreground font-medium">
                    {marketName(v.country, v.language)}
                  </span>{" "}
                  · <span className="break-all">{v.url}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {hasSecondaryDetails && comparison ? (
          <details className="border-t pt-3 text-xs">
            <SeoFoldSummary className="text-muted-foreground py-1 font-medium">
              {t("detailsSummary", { count: others.length })}
            </SeoFoldSummary>
            <div className="space-y-3 pt-2">
              <p className="text-muted-foreground">
                {t("basis")} ·{" "}
                <SeoDate day report value={site?.observedAt ?? null} />
              </p>
              {others.length > 0
                ? comparisonTable(others, t("other", { count: others.length }))
                : null}
              {comparison.outside !== null ? (
                <p className="text-muted-foreground">
                  {t("outside", { share: percent(comparison.outside) })}
                </p>
              ) : null}
              <ul className="text-muted-foreground space-y-1">
                {comparison.hosts.map((host) => (
                  <li key={host.host}>
                    {host.host} · {t(host.role)} ·{" "}
                    {host.unavailable || host.etv === null
                      ? t("unknown")
                      : format.number(host.etv, {
                          maximumFractionDigits: 1,
                        })}{" "}
                    · <SeoDate report day value={host.fetchedAt} />
                  </li>
                ))}
              </ul>
            </div>
          </details>
        ) : null}
      </div>
    </SeoSection>
  );
}

/**
 * Compact Agent-tab callout shown only when the audit identified concrete international
 * expansion candidates (where competitors draw real traffic and the audited site does not).
 */
export function SeoMarketOpportunityCard({
  model,
}: {
  model: SeoWorkspaceModel;
}) {
  const t = useSeoResultTranslations("App.Seo.markets");
  const format = useSeoResultFormatter();
  const { candidates } = seoMarketEvidence(model.data, model.filters.pageId);
  if (!candidates.length) return null;
  const markets = format.list(
    candidates.map((row) => marketName(row.country, row.language)),
  );
  return (
    <div
      lang="en"
      data-testid="seo-market-opportunity-card"
      className={cn(
        HOLDER_ITEM_CLASS,
        "flex flex-col gap-3 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between",
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-2 font-medium">
          <Globe2
            className="text-muted-foreground size-4 shrink-0"
            aria-hidden
          />
          <span>{t("opportunityTitle", { count: candidates.length })}</span>
        </div>
        <p className="text-muted-foreground text-xs">
          {t("verdictCandidates", { markets })}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void model.setFilters({ tab: "traffic" })}
        >
          {t("inspectInTraffic")}
          <ArrowRight className="size-3.5" aria-hidden />
        </Button>
        {model.data.auditId ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => model.openChat(t("askDraft", { markets }))}
          >
            <MessageSquare className="size-3.5" aria-hidden />
            {t("askButton")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
