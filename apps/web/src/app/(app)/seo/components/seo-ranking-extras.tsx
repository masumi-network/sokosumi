"use client";
import {
  SEO_EXTRA_MARKET_LIMIT,
  SEO_FULL_AUDIT_CREDITS,
  SEO_MARKET_MIN_CREDITS,
} from "@sokosumi/utils";
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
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
  includeAlternatives = false,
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

  // Rank the analyst's picks first. A country can be purchased only once,
  // even when the site offers two languages there.
  const offered = [
    ...markets.advice,
    ...(includeAlternatives
      ? markets.alternatives.map((m) => ({ ...m, reason: "locale" as const }))
      : []),
  ];
  const eligible = pageId
    ? offered.filter(
        (m, i) =>
          m.countryCode !== active.countryCode &&
          offered.findIndex((x) => x.countryCode === m.countryCode) === i,
      )
    : [];
  const options = includeAlternatives
    ? eligible
    : eligible.slice(0, SEO_EXTRA_MARKET_LIMIT);
  const selected = options.filter((m) =>
    current.selected.includes(m.countryCode + "-" + m.languageCode),
  );
  if (selected.length !== current.selected.length) {
    setChoices({
      ...current,
      selected: selected.map((m) => m.countryCode + "-" + m.languageCode),
    });
  }
  function toggle(country: string, on: boolean) {
    if (on && selected.length >= SEO_EXTRA_MARKET_LIMIT) return;
    const next = selected
      .map((m) => m.countryCode + "-" + m.languageCode)
      .filter((c) => c !== country);
    if (on) next.push(country);
    setChoices({ ...current, selected: next });
  }
  /** Only the reader's own "hide" is remembered. An unchecked market is a price choice, not a refusal. */
  function setHidden(country: string, hide: boolean) {
    const hidden = current.hidden.filter((c) => c !== country);
    if (hide) hidden.push(country);
    setChoices({
      ...current,
      selected: hide
        ? current.selected.filter((c) => !c.startsWith(country + "-"))
        : current.selected,
      hidden,
    });
    try {
      window.localStorage.setItem(key, JSON.stringify(hidden));
    } catch {}
  }
  return {
    options,
    hidden: current.hidden,
    selected,
    toggle,
    setHidden,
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
  const { hidden, selected, options, toggle, setHidden } = extras;
  const list = useRef<HTMLFieldSetElement>(null);
  if (!options.length) return null;
  /** The pressed button is replaced by its opposite, which takes the focus. */
  function hide(country: string, on: boolean) {
    flushSync(() => setHidden(country, on));
    list.current
      ?.querySelector<HTMLElement>(`[data-hide="${CSS.escape(country)}"]`)
      ?.focus();
  }
  const hideButton = (country: string, name: string, isHidden: boolean) => (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="text-muted-foreground px-2 text-xs pointer-coarse:min-h-11"
      data-hide={country}
      aria-label={t(isHidden ? "showMarketNamed" : "hideMarketNamed", {
        market: name,
      })}
      onClick={() => hide(country, !isHidden)}
    >
      {t(isHidden ? "undoHide" : "hideMarket")}
    </Button>
  );
  return (
    <fieldset ref={list} className="@container min-w-0 text-xs">
      <legend className="mb-1 text-sm font-medium">{t("extraRankings")}</legend>
      <p className="text-muted-foreground mb-1 leading-relaxed">
        {t("marketTerms", { count: SEO_EXTRA_MARKET_LIMIT })}
      </p>
      <ul className="divide-border divide-y">
        {options.map((m) => {
          const name = seoMarketName(locale, m.countryCode, m.languageCode);
          if (hidden.includes(m.countryCode))
            return (
              <li
                key={m.countryCode}
                className="text-muted-foreground flex min-h-11 items-center justify-between gap-2"
              >
                <span className="min-w-0 wrap-anywhere">
                  {t("marketHidden", { market: name })}
                </span>
                {hideButton(m.countryCode, name, true)}
              </li>
            );
          const checked = selected.includes(m);
          return (
            <li
              key={m.countryCode}
              className="flex flex-wrap items-center justify-between gap-x-2"
            >
              <Label className="hover:bg-accent grid min-h-11 min-w-0 flex-1 cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-sm py-2 has-disabled:cursor-default has-disabled:opacity-60">
                <Checkbox
                  name="rankingMarket"
                  value={m.countryCode + "-" + m.languageCode}
                  checked={checked}
                  disabled={
                    !checked && selected.length >= SEO_EXTRA_MARKET_LIMIT
                  }
                  onCheckedChange={(v) =>
                    toggle(m.countryCode + "-" + m.languageCode, v === true)
                  }
                />
                <span className="min-w-0 text-sm wrap-anywhere">
                  {name}
                  <span className="text-muted-foreground block text-xs font-normal">
                    {m.completions
                      ? t("countryGoals", { count: m.completions })
                      : m.reason === "locale"
                        ? m.clicks
                          ? t("countryClicks", { count: m.clicks })
                          : t("marketLanguage")
                        : m.reason === "shipping"
                          ? t("shipsHere")
                          : m.reason === "regional"
                            ? t("localVersion")
                            : t("countryClicks", { count: m.clicks })}
                  </span>
                </span>
                <span className="text-right text-xs tabular-nums">
                  {t("marketExtra", { credits: SEO_MARKET_MIN_CREDITS })}
                </span>
              </Label>
              {m.reason !== "locale" && hideButton(m.countryCode, name, false)}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
