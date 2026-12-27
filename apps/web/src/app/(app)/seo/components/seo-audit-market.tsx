"use client";

import { ChevronDown, Globe2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import type { SeoMarket } from "./seo-analysis-market-model";
import { SeoMarketChoices, SeoMarketEvidence } from "./seo-market-preview";
import type { seoMarketSuggestions } from "./seo-market-suggestions";
import { SeoMarketStatus } from "./seo-setup-review";
import type { useSeoAnalysisMarket } from "./use-seo-analysis-market";

/** A shop can ship to dozens of countries: the first few stay in view, the rest behind one more step. */
const SHOWN_CHOICES = 3;

function MarketSwitch({
  options,
  active,
  choose,
}: {
  options: ReturnType<typeof seoMarketSuggestions>["options"];
  active: SeoMarket;
  choose: (market: SeoMarket) => void;
}) {
  const t = useTranslations("App.Seo.analysis");
  const rest = options.slice(SHOWN_CHOICES);
  return (
    <div className="text-muted-foreground text-xs">
      <p className="text-foreground mb-1 text-sm font-medium">
        {t("marketMore")}
      </p>
      <SeoMarketChoices
        options={options.slice(0, SHOWN_CHOICES)}
        active={active}
        choose={choose}
      />
      {rest.length > 0 && (
        <details className="group">
          <summary className="text-foreground focus-visible:ring-ring flex min-h-9 w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm text-sm outline-hidden focus-visible:ring-2 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            {t("marketShowMore", { count: rest.length })}
            <ChevronDown aria-hidden className="size-4 group-open:rotate-180" />
          </summary>
          <SeoMarketChoices options={rest} active={active} choose={choose} />
        </details>
      )}
    </div>
  );
}

/**
 * The main market of a full audit, one-off or scheduled: its country and language, each its own list, then the
 * suggestions for them. The market is part of what the reader pays for, so it is never behind a fold.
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
  // A choice never takes its own button away, also where it was the only other market.
  const [switched, setSwitched] = useState(false);
  const suggests = singlePage && !market.detecting;
  const hasOther = markets.options.some(
    (option) =>
      option.countryCode !== market.countryCode ||
      option.languageCode !== market.languageCode,
  );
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
      {suggests && <SeoMarketEvidence markets={markets} active={market} />}
      {suggests && (hasOther || switched) && (
        <MarketSwitch
          options={markets.options}
          active={market}
          choose={(next) => {
            setSwitched(true);
            market.setMarket(next);
          }}
        />
      )}
    </div>
  );
}
