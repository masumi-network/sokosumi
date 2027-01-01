"use client";

import { seoFullAuditAutoPages } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { formLines, SEO_MAX_PAGES, type SeoDevice } from "./seo-form-model";

/** More keywords than this show as a count. */
const SHOWN_KEYWORDS = 3;

export type SeoAnalysisLimits =
  | { kind: "requests"; count: number }
  | { kind: "free" };

/**
 * What the check will do, in one line: "All 2 pages · Desktop · seo tool". A value the
 * reader did not set is not said: both devices and no typed keyword are the defaults. The fields stay under
 * "Change options".
 * The dialog's title names the kind, so the line starts with the pages.
 */
export function SeoAnalysisSummary({
  pages,
  scopeName,
  pageUrl: selectedUrl,
  allPageCount,
  devices,
  keywords,
  className,
}: {
  pages: number;
  pageUrl?: string;
  /** The name of a saved page group; null for all pages or a picked page, which the count says alone. */
  scopeName: string | null;
  /** Size of the All pages selection before the request limit, null for a chosen page or group. */
  allPageCount: number | null;
  /** The devices of a check that reads them; none where the check reads none. */
  devices: readonly SeoDevice[];
  /** The keyword field's text, or null for a check that reads no keyword. */
  keywords: string | null;
  className?: string;
}) {
  const t = useTranslations("App.Seo");
  const pageUrl = pages === 1 ? selectedUrl : undefined;
  const words = keywords === null ? [] : formLines(keywords);
  const parts = [
    pageUrl
      ? t("pages.count", { count: pages })
      : allPageCount !== null
        ? allPageCount > pages
          ? t("planMessage.scope.pagesOf", { pages, sitePages: allPageCount })
          : t("allPagesCount", { count: pages })
        : [t("pages.count", { count: pages }), scopeName]
            .filter(Boolean)
            .join("\u00a0·\u00a0"),
    devices.length === 1 ? t(`analysis.${devices[0]}`) : null,
    words.length > SHOWN_KEYWORDS
      ? t("analysis.summary.keywordCount", { count: words.length })
      : words.join(", ") || null,
  ].filter((part): part is string => Boolean(part));
  return (
    <p
      className={className ?? "text-sm break-words"}
      data-testid="seo-analysis-summary"
    >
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
      {pageUrl ? <bdi className="block wrap-anywhere">{pageUrl}</bdi> : null}
    </p>
  );
}

/** Calm muted scope footnote for the full audit dialog: what it covers and its limits, said once. */
export function SeoFullAuditScopeNote({
  sendsFocus,
  selectedPageCount,
  extraMarkets,
}: {
  sendsFocus: boolean;
  selectedPageCount: number;
  extraMarkets: number;
}) {
  const t = useTranslations("App.Seo");
  const added = seoFullAuditAutoPages(selectedPageCount, extraMarkets);
  if (sendsFocus)
    return (
      <p className="text-muted-foreground text-xs leading-relaxed">
        {t("analysis.publicLinkScope", { limit: SEO_MAX_PAGES })}
      </p>
    );
  // The reader's pages are certain; the added ones are a limit. One sentence read as one number.
  return (
    <div className="text-muted-foreground text-xs leading-relaxed">
      <p>{t("analysis.selectedPages", { count: selectedPageCount })}</p>
      {added ? <p>{t("analysis.relatedPages", { count: added })}</p> : null}
      <p>{t("analysis.checkLimits", { count: SEO_MAX_PAGES })}</p>
    </div>
  );
}
