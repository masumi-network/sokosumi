"use client";

import { useLocale, useTranslations } from "next-intl";
import { formLines, type SeoDevice } from "./seo-form-model";
import { seoMarketName } from "./seo-shared";

/** More keywords than this show as a count. */
const SHOWN_KEYWORDS = 3;

export type SeoAnalysisLimits =
  | { kind: "requests"; count: number }
  | { kind: "free" };

/**
 * What the check will do, in one line: "Full audit · All 2 pages · United States · English". A value the
 * reader did not set is not said: both devices and no typed keyword are the defaults. The fields stay under
 * "Change options".
 * Correction (2026-11-30): the dialog's title names the kind, so the line starts with the pages. A check that reads
 * no search market (the free HTML check) says none: it passes no market and no devices.
 */
export function SeoAnalysisSummary({
  pages,
  scopeName,
  allPages,
  market,
  devices,
  keywords,
}: {
  pages: number;
  /** The name of a saved page group; null for all pages or a picked page, which the count says alone. */
  scopeName: string | null;
  /** Every page of the Audit: the line reads "All 2 pages", the words of the page picker. */
  allPages: boolean;
  /** The search market of a check that reads one; null where the check reads none, so the line says none. */
  market: { countryCode: string; languageCode: string } | null;
  /** The devices of a check that reads them; none where the check reads none. */
  devices: readonly SeoDevice[];
  /** The keyword field's text, or null for a check that reads no keyword. */
  keywords: string | null;
}) {
  const t = useTranslations("App.Seo");
  const locale = useLocale();
  const words = keywords === null ? [] : formLines(keywords);
  const parts = [
    allPages
      ? t("allPagesCount", { count: pages })
      : [t("pages.count", { count: pages }), scopeName]
          .filter(Boolean)
          .join("\u00a0·\u00a0"),
    market
      ? seoMarketName(locale, market.countryCode, market.languageCode)
      : null,
    devices.length === 1 ? t(`analysis.${devices[0]}`) : null,
    words.length > SHOWN_KEYWORDS
      ? t("analysis.summary.keywordCount", { count: words.length })
      : words.join(", ") || null,
  ].filter((part): part is string => Boolean(part));
  return (
    <p className="text-sm break-words" data-testid="seo-analysis-summary">
      {parts.map((part, index) => (
        // Static per render; two parts can share a text ("Desktop" as a keyword and a device).
        <span key={index}>
          {/* Glued to both sides: a line never ends or starts on the dot. */}
          {index ? (
            <span className="text-muted-foreground">{"\u00a0·\u00a0"}</span>
          ) : null}
          <span>{part}</span>
        </span>
      ))}
    </p>
  );
}
