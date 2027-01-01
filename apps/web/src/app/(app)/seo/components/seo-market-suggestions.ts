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
  | "keywords"
  | "observations"
  | "pages"
  | "scope"
  | "searchBreakdown"
  | "searchConsolePropertyId"
>;
export type MarketOption = SeoMarket & {
  clicks: number;
  impressions: number;
  completions: number;
  volume: number;
  ships: boolean;
};
const DAY = 86_400_000;

function recent(split: { from: string; to: string }, now: number) {
  const end = Date.parse(split.to);
  const duration = end - Date.parse(split.from);
  return (
    duration >= 0 && duration < 100 * DAY && end <= now && now - end <= 31 * DAY
  );
}

// An observed audience, never an estimate of the country's entire market.
function meaningful(row?: { clicks: number; impressions: number }) {
  return !!row && row.clicks >= 20 && row.impressions >= 100;
}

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
  if (!recent(split, now)) return [];
  return split.countries.rows
    .filter((row) => row.clicks > 0)
    .sort((a, b) => b.clicks - a.clicks);
}

// A directional estimate for a page's own directly relevant terms. Count one monthly
// search volume per term across devices and reports, and never infer total market size.
function keywordDemand(
  data: MarketInput,
  url: string | undefined,
  now: number,
  sales: boolean,
) {
  const volumes = new Map<string, number>();
  if (!url) return volumes;
  const seen = new Set<string>();
  const terms = data.keywords
    .filter(
      (k) =>
        k.pageUrl === url &&
        k.observedAt &&
        new Date(k.observedAt).getTime() <= now &&
        now - new Date(k.observedAt).getTime() < 90 * DAY,
    )
    .sort((a, b) => +new Date(b.observedAt!) - +new Date(a.observedAt!));
  for (const k of terms) {
    const market = k.countryCode + "-" + k.languageCode;
    const key = market + ":" + k.keyword.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (
      k.fit !== "direct" ||
      !k.volume ||
      (sales && k.conversion !== "high" && k.conversion !== "medium")
    )
      continue;
    volumes.set(market, (volumes.get(market) ?? 0) + k.volume);
  }
  return volumes;
}

/** Use existing reads only. A country split is for the selection, never an individual language or a conversion. */
export function seoMarketSuggestions(
  data: MarketInput,
  page: SeoBriefSuggestion | null | undefined,
  url: string | undefined,
  now: number,
  property = data.searchConsolePropertyId,
  analyticsProperty?: string | null,
  action = page?.action,
  secondaryChanged = false,
) {
  const original = seoMarketDefault(data, page?.primaryLocale, url);
  const countries = recentCountries(data, property, now);
  const sales = action === "buy" || (!action && page?.objective === "sales");
  const volumes = keywordDemand(data, url, now, sales);
  const volume = (m: SeoMarket) =>
    volumes.get(m.countryCode + "-" + m.languageCode) ?? 0;
  const destinations = page?.shippingCountries ?? [];
  const evidence = page?.marketOutcomes;
  const outcomes =
    evidence &&
    evidence.action === action &&
    evidence.propertyId === analyticsProperty &&
    recent(evidence, now) &&
    data.scope.pageIds.length === 1 &&
    data.pages.some((p) => p.id === data.scope.pageIds[0] && p.url === url)
      ? evidence.countries.filter((row) => row.count >= 3)
      : [];
  const allowed = (country: string) =>
    (!sales && !!action) ||
    !destinations.length ||
    destinations.includes(country);
  const completions = (country: string) =>
    outcomes.find((r) => r.countryCode === country)?.count ?? 0;
  const locales = [
    ...new Set(
      [page?.primaryLocale, ...(page?.locales ?? [])].filter((v): v is string =>
        Boolean(v),
      ),
    ),
  ];
  const base = locales.map((code) => localeMarket(code).market.languageCode);
  const options: MarketOption[] = [];
  function offer(countryCode: string, languageCode: string, target = options) {
    if (
      target.some(
        (x) => x.countryCode === countryCode && x.languageCode === languageCode,
      )
    )
      return;
    target.push({
      countryCode,
      languageCode,
      clicks: countries.find((x) => x.key === countryCode)?.clicks ?? 0,
      ships: destinations.includes(countryCode),
      volume: volume({ countryCode, languageCode }),
      impressions:
        countries.find((x) => x.key === countryCode)?.impressions ?? 0,
      completions: completions(countryCode),
    });
  }
  for (const key of [
    ...outcomes.map((x) => x.countryCode),
    ...countries.filter(meaningful).map((x) => x.key),
    ...destinations,
  ]) {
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
  // An edited goal invalidates the judge's old paid recommendations. The main market is always editable.
  const advice = (
    !secondaryChanged && action === page?.action
      ? (page?.marketAdvice ?? [])
      : []
  )
    .flatMap((m) => {
      const row = countries.find((c) => c.key === m.countryCode);
      const count = completions(m.countryCode);
      if (
        !allowed(m.countryCode) ||
        (m.reason === "traffic" && !count && !meaningful(row))
      )
        return [];
      return [
        {
          ...m,
          clicks: row?.clicks ?? 0,
          volume: volume(m),
          impressions: row?.impressions ?? 0,
          completions: count,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.completions - a.completions ||
        Number(meaningful(b)) - Number(meaningful(a)) ||
        Number(b.reason === "shipping") - Number(a.reason === "shipping") ||
        b.volume - a.volume ||
        b.clicks - a.clicks ||
        b.impressions - a.impressions,
    );
  // An explicit region or a previous check takes precedence. Refine a country guess only on a clear signal.
  const primary = original.market.languageCode;
  // A repeated, verified primary outcome outranks interest. Do not break ties with tiny traffic samples.
  const comparable = options.filter(
    (x) => x.languageCode === primary && allowed(x.countryCode),
  );
  const buyers = comparable
    .filter((x) => x.completions)
    .sort((a, b) => b.completions - a.completions);
  const winner =
    buyers[0] && buyers[0].completions > (buyers[1]?.completions ?? 0)
      ? buyers[0]
      : undefined;
  const first = countries[0];
  const top =
    first &&
    meaningful(first) &&
    first.clicks > (countries[1]?.clicks ?? 0) &&
    /^[A-Z]{2}$/.test(first.key) &&
    allowed(first.key)
      ? first
      : undefined;
  // For a sale, search clicks alone can be unrelated to buying intent.
  // Require either direct buying demand or the agent's independent fit check.
  const leader =
    !buyers.length &&
    comparable.find(
      (x) =>
        x.countryCode === top?.key &&
        (!sales ||
          x.volume > 0 ||
          advice.some(
            (m) =>
              m.countryCode === x.countryCode &&
              m.languageCode === x.languageCode,
          )),
    );
  const shipping = comparable.filter((x) => x.ships);
  const suggestion =
    winner ?? (leader || (shipping.length === 1 ? shipping[0] : undefined));
  let origin: SeoMarketDefault = original;
  if (original.source === "page" && original.countryGuessed && suggestion) {
    origin = {
      market: { countryCode: suggestion.countryCode, languageCode: primary },
      source: winner ? "outcomes" : leader ? "traffic" : "shipping",
    };
  }
  // Traffic can refine the default without removing another region that uses the same language.
  const alternatives = [...options];
  for (const code of locales) {
    const { market } = localeMarket(code);
    offer(market.countryCode, market.languageCode, alternatives);
  }
  return {
    origin,
    options,
    // These are alternatives a person can add, not endorsements by the market analyst.
    alternatives: alternatives.filter(
      (m) =>
        allowed(m.countryCode) &&
        languages[m.countryCode]?.includes(m.languageCode),
    ),
    top,
    advice,
    action,
    period:
      outcomes.length && evidence
        ? { from: evidence.from, to: evidence.to }
        : null,
  };
}
