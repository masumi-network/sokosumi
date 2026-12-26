"use client";
import {
  SEO_EXTRA_MARKET_LIMIT,
  SEO_FULL_AUDIT_CREDITS,
  SEO_MARKET_MIN_CREDITS,
} from "@sokosumi/utils";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { SeoMarket } from "./seo-analysis-market-model";
import type { seoMarketSuggestions } from "./seo-market-suggestions";
import { seoMarketName } from "./seo-shared";

type Markets = ReturnType<typeof seoMarketSuggestions>;
function dismissed(key: string) {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    if (Array.isArray(value))
      return value.filter((x): x is string => typeof x === "string");
  } catch {}
  return [];
}

// Negative preferences may persist. Paid consent lasts only in the open form and for this exact scope.
export function useRankingExtras(
  markets: Markets,
  active: SeoMarket,
  storage: string,
  pageId: string | undefined,
) {
  const key = JSON.stringify(["seo-market-dismissals", storage, pageId]);
  const scope = JSON.stringify([key, active.countryCode, active.languageCode]);
  const [choices, setChoices] = useState(() => ({
    scope,
    selected: [] as string[],
    hidden: dismissed(key),
  }));
  const current =
    choices.scope === scope
      ? choices
      : { scope, selected: [], hidden: dismissed(key) };
  if (current !== choices) setChoices(current);
  // Show one shortlist in setup and review. Keep a checked option visible if traffic updates.
  const allowed = pageId
    ? markets.advice.filter((m) => m.countryCode !== active.countryCode)
    : [];
  const options = allowed.slice(0, SEO_EXTRA_MARKET_LIMIT);
  for (const market of allowed.slice(SEO_EXTRA_MARKET_LIMIT)) {
    if (!current.selected.includes(market.countryCode)) continue;
    const replace = options.findLastIndex(
      (m) => !current.selected.includes(m.countryCode),
    );
    if (replace >= 0) options[replace] = market;
  }
  const selected = options.filter((m) =>
    current.selected.includes(m.countryCode),
  );
  function toggle(country: string, on: boolean) {
    if (on && selected.length >= SEO_EXTRA_MARKET_LIMIT) return;
    const hidden = current.hidden.filter((c) => c !== country);
    if (!on) hidden.push(country);
    const next = selected
      .map((m) => m.countryCode)
      .filter((c) => c !== country);
    if (on) next.push(country);
    setChoices({ scope, selected: next, hidden });
    try {
      window.localStorage.setItem(key, JSON.stringify(hidden));
    } catch {}
  }
  return {
    options,
    hidden: current.hidden,
    selected,
    toggle,
    minimum: SEO_FULL_AUDIT_CREDITS + selected.length * SEO_MARKET_MIN_CREDITS,
  };
}

export function RankingExtras({
  extras,
}: {
  extras: ReturnType<typeof useRankingExtras>;
}) {
  const t = useTranslations("App.Seo.analysis");
  const locale = useLocale();
  const { hidden, selected, options, toggle } = extras;
  const shown = options.filter((o) => !hidden.includes(o.countryCode));
  const skipped = options.filter((o) => hidden.includes(o.countryCode));
  if (!options.length) return null;
  const row = (m: (typeof options)[number]) => {
    const checked = selected.includes(m);
    return (
      <Label
        key={m.countryCode}
        className="grid min-h-11 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1 py-2 @min-[20rem]:grid-cols-[auto_minmax(0,1fr)_auto] @min-[20rem]:items-center"
      >
        <Checkbox
          name="rankingMarket"
          value={m.countryCode + "-" + m.languageCode}
          checked={checked}
          disabled={!checked && selected.length >= SEO_EXTRA_MARKET_LIMIT}
          onCheckedChange={(v) => toggle(m.countryCode, v === true)}
        />
        <span className="min-w-0 text-sm wrap-anywhere">
          {seoMarketName(locale, m.countryCode, m.languageCode)}
          <span className="text-muted-foreground block text-xs font-normal">
            {m.completions
              ? t("countryGoals", { count: m.completions })
              : m.reason === "shipping"
                ? t("shipsHere")
                : m.reason === "regional"
                  ? t("localVersion")
                  : t("countryClicks", { count: m.clicks })}
          </span>
        </span>
        <span className="col-start-2 text-xs tabular-nums @min-[20rem]:col-start-3">
          {t("marketExtra", { credits: SEO_MARKET_MIN_CREDITS })}
        </span>
      </Label>
    );
  };
  return (
    <fieldset className="@container min-w-0 text-xs">
      <legend className="mb-1 text-sm font-medium">{t("extraRankings")}</legend>
      {shown.map(row)}
      {skipped.length > 0 && (
        <details>
          <summary className="cursor-pointer py-1">
            {t("skippedMarkets", { count: skipped.length })}
          </summary>
          {skipped.map(row)}
        </details>
      )}
      <p className="text-muted-foreground mt-1 leading-relaxed">
        {t("marketTerms", { count: SEO_EXTRA_MARKET_LIMIT })}
      </p>
    </fieldset>
  );
}
