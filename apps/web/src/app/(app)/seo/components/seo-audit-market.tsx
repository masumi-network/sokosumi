"use client";

import { ChevronDown, Globe2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SeoMarket } from "./seo-analysis-market-model";
import {
  SeoMarketAlternatives,
  SeoMarketChoices,
  SeoMarketEvidence,
} from "./seo-market-preview";
import type { seoMarketSuggestions } from "./seo-market-suggestions";
import { SeoMarketStatus } from "./seo-setup-review";
import { seoMarketName } from "./seo-shared";
import type { useSeoAnalysisMarket } from "./use-seo-analysis-market";

/** A shop can ship to dozens of countries: the first few stay in view, the rest behind one more step. */
const SHOWN_CHOICES = 3;

type MarketReview = {
  market: ReturnType<typeof useSeoAnalysisMarket>;
  markets: ReturnType<typeof seoMarketSuggestions>;
  /** The page's language, the suggestions and their evidence describe one page: an audit of several shows none. */
  singlePage: boolean;
  /** What the audited page says about its own language. */
  pageLocale?: string;
};

function MarketStatus({
  market,
  markets,
  singlePage,
  pageLocale,
}: MarketReview) {
  return (
    <SeoMarketStatus
      detecting={market.detecting}
      chosen={market.chosen}
      origin={markets.origin}
      languageCode={market.languageCode}
      pageLocale={singlePage ? pageLocale : undefined}
    />
  );
}

/** The main market of a schedule of full audits: its fields sit with the schedule's other options. */
export function SeoScheduleMarket(review: MarketReview) {
  const { market, markets, singlePage } = review;
  return (
    <>
      <MarketStatus {...review} />
      {singlePage && !market.detecting && (
        <SeoMarketAlternatives
          markets={markets}
          active={market}
          choose={market.setMarket}
        />
      )}
    </>
  );
}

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
 * The main market of a one-off full audit: the button that names it, its fields right under that button, then what
 * speaks for it. Closed fields stay in the form, so the audit starts with their values.
 */
export function SeoAuditMarket({
  controlsId,
  open,
  onToggle,
  fields,
  ...review
}: MarketReview & {
  controlsId: string;
  open: boolean;
  onToggle: () => void;
  fields: ReactNode;
}) {
  const { market, markets, singlePage } = review;
  const t = useTranslations("App.Seo.analysis");
  const locale = useLocale();
  const labelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const suggests = singlePage && !market.detecting;
  const hasOther = markets.options.some(
    (option) =>
      option.countryCode !== market.countryCode ||
      option.languageCode !== market.languageCode,
  );
  return (
    <div className="space-y-2">
      <div className="border-control-border rounded-lg border">
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          className="h-auto min-h-11 w-full justify-between gap-3 rounded-[inherit] px-3.5 py-2 text-start whitespace-normal has-[>svg]:px-3.5"
          aria-expanded={open}
          aria-controls={controlsId}
          onClick={onToggle}
        >
          <Globe2 aria-hidden className="text-muted-foreground size-4" />
          <span className="flex min-w-0 flex-1 flex-wrap gap-x-2">
            <span id={labelId} className="text-muted-foreground font-normal">
              {t("marketSuggested")}
            </span>{" "}
            <span className="min-w-0 wrap-anywhere">
              {market.detecting
                ? t("marketDetecting")
                : seoMarketName(
                    locale,
                    market.countryCode,
                    market.languageCode,
                  )}
            </span>
          </span>
          <ChevronDown
            aria-hidden
            className={cn(
              "text-muted-foreground size-4 transition-transform duration-150 ease-out motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </Button>
        <div
          id={controlsId}
          role="group"
          aria-labelledby={labelId}
          hidden={!open}
          className="space-y-4 px-3.5 pt-2 pb-3.5"
        >
          {fields}
          {suggests && hasOther && (
            <MarketSwitch
              options={markets.options}
              active={market}
              choose={(next) => {
                // A sole alternative disappears once selected.
                if (markets.options.length === 1) trigger.current?.focus();
                market.setMarket(next);
              }}
            />
          )}
        </div>
      </div>
      <MarketStatus {...review} />
      {suggests && <SeoMarketEvidence markets={markets} active={market} />}
    </div>
  );
}
