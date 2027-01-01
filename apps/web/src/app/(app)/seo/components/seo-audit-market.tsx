"use client";

import { Globe2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import { SeoMarketEvidence } from "./seo-market-preview";
import type { seoMarketSuggestions } from "./seo-market-suggestions";
import { SeoMarketStatus } from "./seo-setup-review";
import type { useSeoAnalysisMarket } from "./use-seo-analysis-market";

/**
 * The main market of a full audit, one-off or scheduled: its country and language, each with its own list. The market is part of what the reader pays for, so it is never behind a fold.
 */
export function SeoAuditMarket({
  market,
  markets,
  singlePage,
  pageLocale,
  fields,
}: {
  market: ReturnType<typeof useSeoAnalysisMarket>;
  markets: ReturnType<typeof seoMarketSuggestions>;
  /** The page's language, the suggestions and their evidence describe one page: an audit of several shows none. */
  singlePage: boolean;
  /** What the audited page says about its own language. */
  pageLocale?: string;
  fields: ReactNode;
}) {
  const t = useTranslations("App.Seo.analysis");
  const labelId = useId();

  return (
    <div role="group" aria-labelledby={labelId} className="space-y-2">
      <p id={labelId} className="flex items-center gap-2 text-sm font-medium">
        <Globe2 aria-hidden className="text-muted-foreground size-4" />
        {t("marketMain")}
      </p>
      {fields}
      {singlePage ? null : (
        <p className="text-muted-foreground text-xs">{t("marketAllPages")}</p>
      )}
      <SeoMarketStatus
        detecting={market.detecting}
        chosen={market.chosen}
        origin={markets.origin}
        languageCode={market.languageCode}
        pageLocale={singlePage ? pageLocale : undefined}
      />
      {singlePage && !market.detecting && (
        <SeoMarketEvidence markets={markets} active={market} />
      )}
    </div>
  );
}
