/** Pricing for SEO checks. One credit is one US cent. */

/** The owner's price for paid data: its cost plus 50%. */
export const PAID_DATA_MARKUP_PERCENT = 150;
/** Minimum charge for a completed full audit and the price of older fixed approvals. */
export const SEO_FULL_AUDIT_CREDITS = 750;
export const SEO_FULL_AUDIT_MARKUP_PERCENT = 50;
export const SEO_MARKET_MIN_CREDITS = 500;
export const SEO_EXTRA_MARKET_LIMIT = 2;
export const SEO_RANKING_LANGUAGES: Record<string, readonly string[]> = {
  US: ["en", "es"],
  GB: ["en"],
  DE: ["de"],
  AT: ["de"],
  CH: ["de", "fr", "it"],
  FR: ["fr"],
  ES: ["es"],
  IT: ["it"],
  NL: ["nl"],
  BR: ["pt"],
  PT: ["pt"],
};
export const SEO_LIGHT_AUDIT_MIN_CREDITS = 150;

export function seoFullAuditPrice(maxCredits?: typeof SEO_FULL_AUDIT_CREDITS) {
  return {
    kind: "cost_plus" as const,
    version: 1 as const,
    minimumCredits: SEO_FULL_AUDIT_CREDITS,
    markupPercent: SEO_FULL_AUDIT_MARKUP_PERCENT,
    ...(maxCredits === undefined ? {} : { maxCredits }),
  } as const;
}
/**
 * Minimum charge of a crawl continuation (owner decision 2026-11-26): the next 500 pages of a crawl, with up to 15
 * page audits, at all costs plus the full audit's markup and no upper limit.
 */
export const SEO_CRAWL_NEXT_MIN_CREDITS = 100;

export function seoCrawlNextPrice() {
  return {
    kind: "cost_plus" as const,
    version: 1 as const,
    minimumCredits: SEO_CRAWL_NEXT_MIN_CREDITS,
    markupPercent: SEO_FULL_AUDIT_MARKUP_PERCENT,
  } as const;
}
/** Provider spending bound for a newly priced full audit. */
export const SEO_FULL_AUDIT_MAX_PROVIDER_USD = 5;
/** The worker's reserve of paid data for one page. */
export const SEO_PAGE_CEILING_CENTS = 33;
/** The ceiling of one paid call of a focused check (live SERP is about 0.6, a backlinks summary about 2.4). */
const SEO_MAX_CALL_CENTS = 5;
/** The worker's USD limit of a multi-page full audit when the request sets none. */
export const SEO_DEFAULT_FULL_AUDIT_USD = 3;

/** Maximum site-audit duration accepted by the public SEO worker. */
export const SEO_FULL_AUDIT_MAX_SECONDS = 5400;
/** Detailed checks share one crawl and provider budget. Google inspection stays separate. */
const SEO_BASE_DETAILED_PAGES = 12;
const SEO_PAGES_PER_EXTRA_MARKET = 4;
export const SEO_FULL_AUDIT_MAX_PAGES =
  SEO_BASE_DETAILED_PAGES + SEO_PAGES_PER_EXTRA_MARKET * SEO_EXTRA_MARKET_LIMIT;

export const seoFullAuditAutoPages = (
  selectedPages: number,
  extraMarkets = 0,
): number =>
  Math.max(
    0,
    SEO_BASE_DETAILED_PAGES +
      SEO_PAGES_PER_EXTRA_MARKET *
        Math.min(
          SEO_EXTRA_MARKET_LIMIT,
          Math.max(0, Math.trunc(extraMarkets)),
        ) -
      selectedPages,
  );

const CENTS_PER_USD = 100;
/** The smallest USD limit of a multi-page full audit: the worker refuses a limit below one page's reserve. */
export const SEO_MIN_AUDIT_USD = SEO_PAGE_CEILING_CENTS / CENTS_PER_USD;
const PERCENT = 100;

export type SeoCreditCeilingInput =
  | { kind: "audit_full"; pages: number; usd?: number }
  | { kind: "focused"; providerCalls: number };

/** Credits for a cost in whole cents with the markup, rounded up. */
export function seoCreditsForCents(cents: number): number {
  if (!Number.isSafeInteger(cents) || cents < 0)
    throw new Error("SEO cost must be a whole number of cents");
  return Math.floor((cents * PAID_DATA_MARKUP_PERCENT + PERCENT - 1) / PERCENT);
}

/** The ceiling of one check: 0 for a check that reads no paid data. */
export function seoMaxCredits(input: SeoCreditCeilingInput): number {
  if (input.kind === "focused")
    return seoCreditsForCents(input.providerCalls * SEO_MAX_CALL_CENTS);
  return SEO_FULL_AUDIT_CREDITS;
}
