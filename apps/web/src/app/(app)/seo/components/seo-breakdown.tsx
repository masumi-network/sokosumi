"use client";

import type { ProjectSeoSearchBreakdown } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SEO_RESULT_LOCALE } from "@/i18n/seo-result-messages";
import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { SeoPeriod } from "./seo-date";
import { SeoFold } from "./seo-fold";
import { seoFoldCount } from "./seo-list-model";
import { SEO_UNKNOWN_COUNTRY, seoCountryRegion } from "./seo-markets-model";
import { hiddenImpressions } from "./seo-search-model";
import { SEO_STACKED_TABLE_CLASS, SeoShowMore } from "./seo-shared";
import { seoQueryPeriod } from "./seo-statistics-model";
import { seoBreakdownShown } from "./seo-traffic-overview-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** Countries past this many fold into one "more countries" line. */
export const SEO_BREAKDOWN_SHOWN = 10;

/** Countries shown before the "Show more" button: the first few carry most clicks. */
const SEO_BREAKDOWN_COUNTRY_FOLD = 5;

/** Search Console totals for the selected pages by country and by device. Closed at first: a detail of the searches above. */
export function SeoBreakdown({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const { country, device } = useSeoBreakdownNames();
  // Its own source: a Discover or Google News sync has a split but no query rows.
  const source = model.data.searchBreakdown;
  const countries = source?.countries;
  const devices = source?.devices;
  if (!source || !seoBreakdownShown(model.data)) return null;
  // Google can leave impressions out of a split; say how many rows cover.
  const hidden = (dimension: "country" | "device") => {
    const split = dimension === "country" ? countries : devices;
    const count =
      source && split?.rows.length
        ? hiddenImpressions(model.data, { ...source, ...split })
        : null;
    return count?.hidden ? count : null;
  };
  const byCountry = hidden("country");
  const byDevice = hidden("device");
  // Both splits cover the same impressions: one note says so, not one per table.
  const shared =
    byCountry &&
    byDevice &&
    byCountry.listed === byDevice.listed &&
    byCountry.total === byDevice.total
      ? byCountry
      : null;
  const unlisted = (dimension: "country" | "device") => {
    const count = dimension === "country" ? byCountry : byDevice;
    return count && !shared
      ? result(`breakdown.unlisted.${dimension}`, {
          listed: count.listed,
          total: count.total,
        })
      : null;
  };
  return (
    <SeoFold
      heading="h2"
      title={t("breakdown.title")}
      description={
        <>
          {result("breakdown.help")} ·{" "}
          <SeoPeriod report {...seoQueryPeriod(source, model.data.metrics)} />
        </>
      }
    >
      {/* Side by side only where each table has its 5 columns in full: the page's width says little, the section's says all. */}
      <div className="@container min-w-0">
        <div className="grid min-w-0 grid-cols-1 gap-3 @7xl:grid-cols-2">
          {countries?.rows.length ? (
            <BreakdownTable
              heading={t("breakdown.country")}
              rows={countries.rows}
              name={country}
              truncated={countries.truncated}
              unlisted={unlisted("country")}
              foldAt={SEO_BREAKDOWN_COUNTRY_FOLD}
            />
          ) : null}
          {devices?.rows.length ? (
            <BreakdownTable
              heading={t("breakdown.device")}
              rows={devices.rows}
              name={device}
              truncated={devices.truncated}
              unlisted={unlisted("device")}
            />
          ) : null}
        </div>
      </div>
      {shared ? (
        <p className="text-muted-foreground px-3 text-xs">
          {result("breakdown.unlisted.both", {
            listed: shared.listed,
            total: shared.total,
          })}
        </p>
      ) : null}
    </SeoFold>
  );
}

/** The names of a country and a device key, as the split tables and the Traffic overview write them. */
export function useSeoBreakdownNames() {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const regions = new Intl.DisplayNames([SEO_RESULT_LOCALE], {
    type: "region",
  });
  return {
    // Google names an unknown region "ZZZ"; other 3-letter codes have no alpha-2 name, except Kosovo's XKX (seoCountryRegion).
    country: (key: string) => {
      const region = seoCountryRegion(key);
      return key === SEO_UNKNOWN_COUNTRY
        ? result("breakdown.unknownCountry")
        : region.length === 2
          ? (regions.of(region) ?? key)
          : key;
    },
    device: (key: string) =>
      t.has(`breakdown.devices.${key}`)
        ? result(`breakdown.devices.${key}`)
        : key,
  };
}

function BreakdownTable({
  heading,
  rows,
  name,
  truncated,
  unlisted,
  foldAt,
}: {
  heading: string;
  rows: ProjectSeoSearchBreakdown["rows"];
  name: (key: string) => string;
  truncated: boolean;
  unlisted: string | null;
  /** Rows shown before a "Show more" button; without it, every listed row shows. */
  foldAt?: number;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const format = useSeoResultFormatter();
  const [all, setAll] = useState(false);
  const listed = rows.slice(0, SEO_BREAKDOWN_SHOWN);
  const fold = seoFoldCount(listed.length, foldAt ?? listed.length);
  const shown = all ? listed : listed.slice(0, fold);
  // The rows past the list are named once the list is open: before, the button names the rows it holds.
  const more = shown.length === listed.length ? rows.length - listed.length : 0;
  return (
    <div className="min-w-0">
      <div className={HOLDER_ITEM_CLASS}>
        <Table className={SEO_STACKED_TABLE_CLASS}>
          <TableHeader>
            <TableRow>
              <TableHead>{heading}</TableHead>
              <TableHead className="text-right">
                {t("queries.clicks")}
              </TableHead>
              <TableHead className="text-right">
                {t("queries.impressions")}
              </TableHead>
              <TableHead className="text-right">{t("queries.ctr")}</TableHead>
              <TableHead className="text-right">
                {t("queries.position")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((row) => (
              <TableRow key={row.key}>
                {/* Node and the browser can ship different region names. */}
                <TableCell
                  className="font-medium whitespace-normal"
                  suppressHydrationWarning
                >
                  {name(row.key)}
                </TableCell>
                <TableCell
                  className="text-right tabular-nums"
                  data-label={t("queries.clicks")}
                >
                  {format.number(row.clicks)}
                </TableCell>
                <TableCell
                  className="text-right tabular-nums"
                  data-label={t("queries.impressions")}
                >
                  {format.number(row.impressions)}
                </TableCell>
                <TableCell
                  className="text-right tabular-nums"
                  data-label={t("queries.ctr")}
                >
                  {format.number(row.ctr, {
                    style: "percent",
                    maximumFractionDigits: 1,
                  })}
                </TableCell>
                <TableCell
                  // The last cell is a number here, not the row's actions: it keeps its half.
                  className="text-right tabular-nums max-sm:col-span-1!"
                  data-label={t("queries.position")}
                >
                  {row.averagePosition === null
                    ? result("none")
                    : format.number(row.averagePosition, {
                        minimumFractionDigits: 1,
                        maximumFractionDigits: 1,
                      })}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {more > 0 || truncated || unlisted ? (
          <p className="text-muted-foreground px-3 py-2 text-xs">
            {[
              more > 0 ? result("breakdown.more", { count: more }) : null,
              truncated
                ? result("breakdown.truncated", { count: rows.length })
                : null,
              unlisted,
            ]
              .filter(Boolean)
              .join(" ")}
          </p>
        ) : null}
      </div>
      {listed.length > fold ? (
        <SeoShowMore
          more={t("breakdown.showMore", { count: listed.length - fold })}
          expanded={all}
          onToggle={() => setAll(!all)}
        />
      ) : null}
    </div>
  );
}
