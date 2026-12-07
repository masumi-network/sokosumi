"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { Badge } from "@/components/ui/badge";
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
import { SEO_BREAKDOWN_SHOWN } from "./seo-breakdown";
import { SeoDate, SeoPeriod } from "./seo-date";
import { seoMarketEvidence } from "./seo-markets-model";
import {
  SEO_STACKED_TABLE_CLASS,
  SeoFoldSummary,
  seoPagePath,
  seoSiteUrl,
} from "./seo-shared";

const regions = new Intl.DisplayNames(["en"], { type: "region" });
const languages = new Intl.DisplayNames(["en"], { type: "language" });
const countryName = (code: string) =>
  /^[A-Z]{2}$/.test(code) ? (regions.of(code) ?? code) : code;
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
}: {
  data: ProjectSeoWorkspace;
  pageId?: string | null;
}) {
  const t = useSeoResultTranslations("App.Seo.markets");
  const format = useSeoResultFormatter();
  const { site, page, pageUrl, evidence, foreign } = seoMarketEvidence(
    data,
    pageId,
  );
  const comparison = site?.markets;
  const note = site?.marketNote;
  const countries = evidence?.countries;
  if (!page && !site && !countries) return null;
  const siteUrl = seoSiteUrl(data);
  const percent = (value: number) =>
    format.number(value, { style: "percent", maximumFractionDigits: 1 });
  const columns = [
    "market",
    "siteShare",
    "rivalShare",
    "products",
    "monthlyVisits",
  ] as const;
  const table = (
    rows: NonNullable<typeof comparison>["rows"],
    caption: string,
  ) => (
    <Table className={SEO_STACKED_TABLE_CLASS}>
      <caption className="sr-only">{caption}</caption>
      <TableHeader>
        <TableRow>
          {columns.map((key) => (
            <TableHead key={key} scope="col">
              {t(key)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.country + "-" + row.language}>
            <TableCell data-label={t("market")}>
              <strong>{marketName(row.country, row.language)}</strong>
              {row.start && <> · {t("baseline")}</>}
              {row.regionVersion && (
                <small className="text-muted-foreground block">
                  {t("regionalVersion", { tag: row.regionVersion })}
                </small>
              )}
            </TableCell>
            <TableCell data-label={t("siteShare")} className="tabular-nums">
              {row.ownShare === null ? t("unknown") : percent(row.ownShare)}
            </TableCell>
            <TableCell data-label={t("rivalShare")} className="tabular-nums">
              {percent(row.share)}
            </TableCell>
            <TableCell data-label={t("products")} className="tabular-nums">
              {t("rivalCount", { count: row.rivals, total: row.of })}
            </TableCell>
            <TableCell data-label={t("monthlyVisits")} className="tabular-nums">
              {format.number(row.etv)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  const exposureRow = (row: (typeof foreign)[number]) => (
    <TableRow key={row.key}>
      <TableCell className="py-1.5 font-medium">
        {countryName(row.key)}
      </TableCell>
      <TableCell className="text-muted-foreground py-1.5 text-right tabular-nums">
        {t("exposure", { clicks: row.clicks, impressions: row.impressions })}
      </TableCell>
    </TableRow>
  );
  const candidates = comparison?.rows.filter((row) => row.candidate) ?? [];
  const others = comparison?.rows.filter((row) => !row.candidate) ?? [];
  const versions = page?.pageMarketEvidence?.regionalVersions;
  const onlyPage = Boolean(
    page && !comparison && !note && !countries && !versions?.length,
  );
  const summaryBadge = candidates.length
    ? t("summaryCandidates", { count: candidates.length })
    : foreign.length
      ? t("summaryCountries", { count: foreign.length })
      : null;

  return (
    <section
      lang="en"
      aria-label={t("title")}
      className={cn(HOLDER_ITEM_CLASS, "min-w-0 text-sm")}
    >
      {/* Stay collapsed for passive country exposure so Competitors stays focused; open when expansion candidates or regional versions exist. */}
      <details open={Boolean(candidates.length || versions?.length)}>
        <SeoFoldSummary className="min-h-12 justify-between gap-3 px-4 py-2">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="font-semibold">{t("title")}</span>
            {summaryBadge ? (
              <Badge variant="outline" className="text-xs font-normal">
                {summaryBadge}
              </Badge>
            ) : null}
            {onlyPage ? (
              <span className="text-muted-foreground text-xs">
                {t("noVersions")}
              </span>
            ) : null}
          </span>
        </SeoFoldSummary>
        <div className="space-y-4 border-t px-4 pt-3 pb-4">
          {comparison ? (
            <div className="space-y-2.5">
              <p className="text-muted-foreground text-xs">
                {t("basis")} ·{" "}
                <SeoDate day report value={site?.observedAt ?? null} />
              </p>
              {candidates.length ? (
                <>
                  {table(candidates, t("title"))}
                  <p className="text-sm font-medium">
                    {t("next", {
                      markets: candidates
                        .map((row) => marketName(row.country, row.language))
                        .join(", "),
                    })}
                  </p>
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
              {others.length > 0 && (
                <details className="text-xs">
                  <SeoFoldSummary className="text-muted-foreground py-1.5 font-medium">
                    {t("other", { count: others.length })}
                  </SeoFoldSummary>
                  <div className="pt-1">
                    {table(others, t("other", { count: others.length }))}
                  </div>
                </details>
              )}
              {comparison.outside !== null && (
                <p className="text-muted-foreground text-xs">
                  {t("outside", { share: percent(comparison.outside) })}
                </p>
              )}
              <details className="text-xs">
                <SeoFoldSummary className="text-muted-foreground py-1.5 font-medium">
                  {t("sources")}
                </SeoFoldSummary>
                <ul className="text-muted-foreground space-y-1 pt-1">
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
              </details>
            </div>
          ) : note ? (
            <p className="text-muted-foreground text-sm">
              {t(`note.${note}`)} ·{" "}
              <SeoDate day report value={site.observedAt} />
            </p>
          ) : (
            <p className="text-muted-foreground text-sm">{t("missing")}</p>
          )}
          {page && (
            <div className="space-y-1.5 border-t pt-3">
              <p className="text-muted-foreground text-xs">
                {t("pageBasis")} ·{" "}
                <SeoDate report day value={page.observedAt} />
              </p>
              {pageUrl && (
                <p className="text-xs font-medium break-all">
                  {(siteUrl ? seoPagePath(pageUrl, siteUrl) : null) ?? pageUrl}
                </p>
              )}
              {versions?.length ? (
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
              ) : (
                !onlyPage && (
                  <p className="text-muted-foreground text-xs">
                    {t("noVersions")}
                  </p>
                )
              )}
            </div>
          )}
          {countries && evidence && (
            <div className="space-y-2 border-t pt-3">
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
              <details className="text-xs">
                <SeoFoldSummary className="text-muted-foreground py-1 font-medium">
                  {t("measuredPages")}
                </SeoFoldSummary>
                <ul className="text-muted-foreground space-y-0.5 pt-1">
                  {evidence.pageUrls.map((url) => (
                    <li key={url} className="break-all">
                      {(siteUrl ? seoPagePath(url, siteUrl) : null) ?? url}
                    </li>
                  ))}
                </ul>
              </details>
              {evidence.coverage === "partial" && (
                <p className="text-muted-foreground text-xs">{t("partial")}</p>
              )}
              {foreign.length ? (
                <>
                  <Table>
                    <TableBody>
                      {foreign.slice(0, SEO_BREAKDOWN_SHOWN).map(exposureRow)}
                    </TableBody>
                  </Table>
                  {foreign.length > SEO_BREAKDOWN_SHOWN && (
                    <details className="text-xs">
                      <SeoFoldSummary className="text-muted-foreground py-1.5 font-medium">
                        {t("moreCountries", {
                          count: foreign.length - SEO_BREAKDOWN_SHOWN,
                        })}
                      </SeoFoldSummary>
                      <Table>
                        <TableBody>
                          {foreign.slice(SEO_BREAKDOWN_SHOWN).map(exposureRow)}
                        </TableBody>
                      </Table>
                    </details>
                  )}
                  <p className="text-sm font-medium">
                    {t("countryNext", { country: countryName(foreign[0].key) })}
                  </p>
                </>
              ) : (
                <p className="text-muted-foreground text-xs">
                  {t("noExposure")}
                </p>
              )}
              {countries.truncated && (
                <p className="text-muted-foreground text-xs">
                  {t("truncated")}
                </p>
              )}
            </div>
          )}
        </div>
      </details>
    </section>
  );
}
