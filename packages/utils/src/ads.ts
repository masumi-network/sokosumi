/**
 * Off while nobody works on Meta ads and production has no Meta auth config:
 * no surface offers to connect it. Stored connections keep working.
 */
export const META_ADS_OFFERED: boolean = false;

/** Statuses a user (or bot) may set on a campaign. Providers report more. */
export const AD_CAMPAIGN_SETTABLE_STATUSES = ["ACTIVE", "PAUSED"] as const;

export const GOOGLE_KEYWORD_MATCH_TYPES = ["BROAD", "PHRASE", "EXACT"] as const;
export type GoogleKeywordMatchType =
  (typeof GOOGLE_KEYWORD_MATCH_TYPES)[number];

/** LOGO is a square (1:1) logo, at least 128×128; it fills `square_logo_images`. */
export const GOOGLE_DISPLAY_IMAGE_ROLES = [
  "LANDSCAPE",
  "SQUARE",
  "LOGO",
] as const;
export type GoogleDisplayImageRole =
  (typeof GOOGLE_DISPLAY_IMAGE_ROLES)[number];

/**
 * Meta counts money in its own units (Marketing API, Currencies): these
 * currencies have offset 1, every other one offset 100, whatever decimals the
 * currency has elsewhere (TWD and CRC have 2, BHD and JOD have 3).
 */
const META_WHOLE_UNIT_CURRENCIES = new Set([
  "CLP",
  "COP",
  "CRC",
  "HUF",
  "ISK",
  "IDR",
  "JPY",
  "KRW",
  "PYG",
  "TWD",
  "VND",
]);

/** Decimal places Meta takes for an amount in this currency. */
export function metaFractionDigits(currency: string): number {
  return META_WHOLE_UNIT_CURRENCIES.has(currency.toUpperCase()) ? 0 : 2;
}
