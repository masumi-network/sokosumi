import type {
  ProjectSeoWorkspace,
  SeoBriefSuggestion,
} from "@sokosumi/core-client";
import { SEO_RANKING_LANGUAGES as languages } from "@sokosumi/utils";
import {
  localeMarket,
  type SeoMarket,
  type SeoMarketDefault,
  seoMarketDefault,
} from "./seo-analysis-market-model";
import { seoAuditSites } from "./seo-audit-analytics-model";
import { SEO_COUNTRIES } from "./seo-form-model";

type MarketInput = Pick<
  ProjectSeoWorkspace,
  | "observations"
  | "pages"
  | "scope"
  | "searchBreakdown"
  | "searchConsolePropertyId"
>;
export type MarketOption = SeoMarket & { clicks: number; ships: boolean };
const DAY = 86_400_000;

function recentCountries(
  data: MarketInput,
  property: string | null | undefined,
  now: number,
) {
  const split = data.searchBreakdown;
  if (
    !split?.countries ||
    !property ||
    split.propertyId !== property ||
    seoAuditSites(data.pages, data.scope.pageIds).length !== 1
  )
    return [];
  const end = Date.parse(split.to);
  const duration = end - Date.parse(split.from);
  if (
    !(
      duration >= 0 &&
      duration < 100 * DAY &&
      end <= now &&
      now - end <= 31 * DAY
    )
  )
    return [];
  return split.countries.rows
    .filter((row) => row.clicks > 0)
    .sort((a, b) => b.clicks - a.clicks);
}

/** Use existing reads only. A country split is for the selection, never an individual language or a conversion. */
export function seoMarketSuggestions(
  data: MarketInput,
  page: SeoBriefSuggestion | null | undefined,
  url: string | undefined,
  now: number,
  property = data.searchConsolePropertyId,
) {
  const original = seoMarketDefault(data, page?.primaryLocale, url);
  const countries = recentCountries(data, property, now);
  const destinations = page?.shippingCountries ?? [];
  const locales = [
    ...new Set(
      [page?.primaryLocale, ...(page?.locales ?? [])].filter((v): v is string =>
        Boolean(v),
      ),
    ),
  ];
  const base = locales.map((code) => localeMarket(code).market.languageCode);
  const options: MarketOption[] = [];
  function offer(countryCode: string, languageCode: string) {
    if (
      options.some(
        (x) => x.countryCode === countryCode && x.languageCode === languageCode,
      )
    )
      return;
    options.push({
      countryCode,
      languageCode,
      clicks: countries.find((x) => x.key === countryCode)?.clicks ?? 0,
      ships: destinations.includes(countryCode),
    });
  }
  for (const key of [...countries.map((x) => x.key), ...destinations]) {
    const country = SEO_COUNTRIES.find((c) => c === key);
    if (!country) continue;
    const localized = locales.find((code) => code.endsWith("-" + country));
    const language = localized
      ? localeMarket(localized).market.languageCode
      : base.find((code) => languages[country].includes(code));
    if (language) offer(country, language);
  }
  for (const code of locales) {
    const { market, countryGuessed } = localeMarket(code);
    if (
      countryGuessed &&
      (options.some((item) => item.languageCode === market.languageCode) ||
        !languages[market.countryCode]?.includes(market.languageCode))
    )
      continue;
    offer(market.countryCode, market.languageCode);
  }
  // An explicit region or a previous check takes precedence. Refine a country guess only on a clear signal.
  const primary = original.market.languageCode;
  const leader = options.find(
    (x) => x.countryCode === countries[0]?.key && x.languageCode === primary,
  );
  const clear =
    leader &&
    leader.clicks >= 5 &&
    leader.clicks > (countries[1]?.clicks ?? 0) &&
    (!destinations.length || leader.ships);
  const shipping = options.filter((x) => x.ships && x.languageCode === primary);
  const suggestion = clear
    ? leader
    : shipping.length === 1
      ? shipping[0]
      : undefined;
  let origin: SeoMarketDefault = original;
  if (original.source === "page" && original.countryGuessed && suggestion) {
    origin = {
      market: { countryCode: suggestion.countryCode, languageCode: primary },
      source: clear ? "traffic" : "shipping",
    };
  }
  const first = countries[0];
  const top =
    first &&
    first.clicks > (countries[1]?.clicks ?? 0) &&
    /^[A-Z]{2}$/.test(first.key)
      ? first
      : undefined;
  const advice = (page?.marketAdvice ?? [])
    .flatMap((m) => {
      const clicks =
        countries.find((c) => c.key === m.countryCode)?.clicks ?? 0;
      if (m.reason === "traffic" && clicks < 20) return [];
      return [{ ...m, clicks }];
    })
    .sort(
      (a, b) =>
        b.clicks - a.clicks ||
        Number(b.reason === "shipping") - Number(a.reason === "shipping"),
    );
  return { origin, options, top, advice };
}
