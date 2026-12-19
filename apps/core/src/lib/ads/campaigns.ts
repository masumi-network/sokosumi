import {
  AD_CAMPAIGN_SETTABLE_STATUSES,
  type GoogleDisplayImageRole,
  type GoogleKeywordMatchType,
} from "@sokosumi/utils";
import type { DriveFileRef } from "@/helpers/drive-file-ref";

export const AD_RANGES = ["LAST_7_DAYS", "LAST_30_DAYS"] as const;
export type AdRange = (typeof AD_RANGES)[number];

/** Inclusive UTC calendar window of the last N complete days, excluding today. */
export function completeRecentDaysRange(
  days: number,
  now: Date = new Date(),
): { since: string; until: string } {
  const safeDays = Math.max(1, Math.trunc(days));
  const until = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1),
  );
  const since = new Date(until);
  since.setUTCDate(since.getUTCDate() - (safeDays - 1));
  return {
    since: since.toISOString().slice(0, 10),
    until: until.toISOString().slice(0, 10),
  };
}

/** Inclusive UTC calendar window of the last N complete days, excluding today. */
export function completeDaysRange(
  range: AdRange,
  now: Date = new Date(),
): { since: string; until: string } {
  return completeRecentDaysRange(range === "LAST_7_DAYS" ? 7 : 30, now);
}

export interface AdCampaignDailyMetrics {
  conversionsMissing?: boolean;
  incomplete?: boolean;
  /** UTC calendar date (`YYYY-MM-DD`). */
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
}

export interface AdCampaignDailySeries {
  campaignId: string;
  campaignName: string;
  status: AdCampaignStatus;
  /** Decimal in the account currency; null when not set at campaign level. */
  dailyBudget: number | null;
  days: AdCampaignDailyMetrics[];
}

export const AD_CAMPAIGN_STATUSES = [
  "ACTIVE",
  "PAUSED",
  "ENDED",
  "OTHER",
] as const;
export type AdCampaignStatus = (typeof AD_CAMPAIGN_STATUSES)[number];

/** What a campaign update may change; at least one field is set. */
export interface AdCampaignUpdate extends AgentCampaignChange {
  status?: (typeof AD_CAMPAIGN_SETTABLE_STATUSES)[number];
  /** Decimal in the account currency. */
  dailyBudget?: number;
}

/** An agent's change: refused with 409 unless the campaign is paused (ADR 0077). */
export interface AgentCampaignChange {
  onlyWhilePaused?: boolean;
}

export const AGENT_PAUSED_ONLY_MESSAGE =
  "An agent changes a campaign only while it is paused";

/** Objectives a new Meta campaign may have. Google campaigns have none. */
export const META_CAMPAIGN_OBJECTIVES = [
  "OUTCOME_TRAFFIC",
  "OUTCOME_AWARENESS",
  "OUTCOME_ENGAGEMENT",
  "OUTCOME_LEADS",
  "OUTCOME_SALES",
] as const;
export type MetaCampaignObjective = (typeof META_CAMPAIGN_OBJECTIVES)[number];

/** A new campaign. There is no status: campaigns are always created paused. */
export interface AdCampaignCreate {
  name: string;
  /** Decimal in the account currency. */
  dailyBudget: number;
}

/** `OTHER` is any campaign type the builder cannot create or edit. */
export const GOOGLE_CAMPAIGN_TYPES = ["SEARCH", "DISPLAY", "OTHER"] as const;
export type GoogleCampaignType = (typeof GOOGLE_CAMPAIGN_TYPES)[number];

/** Why a campaign cannot be edited in place; the first failing rule wins. */
export const GOOGLE_CAMPAIGN_NOT_EDITABLE_REASONS = [
  "TYPE",
  "AD_GROUPS",
  "AD_TYPE",
] as const;
export type GoogleCampaignNotEditableReason =
  (typeof GOOGLE_CAMPAIGN_NOT_EDITABLE_REASONS)[number];

export interface GoogleKeyword {
  text: string;
  matchType: GoogleKeywordMatchType;
}

/** Geo target or language constant ids one request names at most. */
export const GOOGLE_MAX_IDS = 25;

/** Locations one name search returns at most. */
export const GOOGLE_MAX_LOCATION_SUGGESTIONS = 20;

/** Find Google locations by name, or look them up by geo target constant id. */
export type GoogleLocationLookup = { q: string } | { ids: string[] };

interface GoogleCampaignSpecBase {
  /** `YYYY-MM-DD`, the account's time zone. */
  startDate?: string;
  /** `YYYY-MM-DD`, not before startDate. */
  endDate?: string;
  /** Geo target constant ids; none targets all countries. */
  locationIds: string[];
  /** Language constant ids; none targets all languages. */
  languageIds: string[];
  finalUrl: string;
  /** The most one click may cost, in the account's currency; none lets Google decide. */
  maxCpc?: number;
}

export interface GoogleSitelink {
  text: string;
  finalUrl: string;
  /** Both descriptions or neither. */
  description1?: string;
  description2?: string;
}

export interface GoogleSearchCampaignSpec extends GoogleCampaignSpecBase {
  type: "SEARCH";
  keywords: GoogleKeyword[];
  /** Searches the campaign never shows for, as phrase-match negatives. */
  negativeKeywords?: string[];
  headlines: string[];
  descriptions: string[];
  path1?: string;
  path2?: string;
  sitelinks?: GoogleSitelink[];
  callouts?: string[];
}

/** Image types Google accepts for a responsive display ad. */
export const GOOGLE_DISPLAY_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
] as const;

/** Largest image Google accepts: 5120 KB. */
export const GOOGLE_DISPLAY_IMAGE_MAX_BYTES = 5120 * 1024;
export const GOOGLE_DISPLAY_IMAGE_MAX_LABEL = `${GOOGLE_DISPLAY_IMAGE_MAX_BYTES / 1024} KB`;

/** A Drive image of a responsive display ad, with the slot it fills. */
export interface GoogleDisplayImage extends DriveFileRef {
  size: number;
  mimeType: (typeof GOOGLE_DISPLAY_IMAGE_MIME_TYPES)[number];
  role: GoogleDisplayImageRole;
}

export interface GoogleDisplayCampaignSpec extends GoogleCampaignSpecBase {
  type: "DISPLAY";
  businessName: string;
  headlines: string[];
  longHeadline: string;
  descriptions: string[];
  /** At least one LANDSCAPE and one SQUARE; LANDSCAPE + SQUARE at most 6, LOGO at most 2. */
  images: GoogleDisplayImage[];
}

/** What a new Google campaign contains beyond its name and budget; one member per campaign type. */
export type GoogleCampaignSpec =
  | GoogleSearchCampaignSpec
  | GoogleDisplayCampaignSpec;

export interface GoogleCampaignCreate extends AdCampaignCreate {
  google: GoogleCampaignSpec;
}

/** An image the ad already has, kept in the slot `role` names. */
export interface GoogleKeptDisplayImage {
  /** Asset id of the ad's current image. */
  assetId: string;
  role: GoogleDisplayImageRole;
}

/** A Display spec of an edit: its images are kept ones or new Drive ones. */
export interface GoogleDisplayEditSpec
  extends Omit<GoogleDisplayCampaignSpec, "images"> {
  images: (GoogleDisplayImage | GoogleKeptDisplayImage)[];
}

/** The create spec of a campaign type, with kept images allowed on Display. */
export type GoogleCampaignEditSpec =
  | GoogleSearchCampaignSpec
  | GoogleDisplayEditSpec;

/** The new settings of an editable Google campaign; it replaces every field of the spec. */
export interface GoogleCampaignEdit
  extends AdCampaignCreate,
    AgentCampaignChange {
  google: GoogleCampaignEditSpec;
}

export function isNewDisplayImage(
  image: GoogleDisplayImage | GoogleKeptDisplayImage,
): image is GoogleDisplayImage {
  return "pathname" in image;
}

export interface AdCampaignMetrics {
  spend: number;
  impressions: number;
  clicks: number;
  /** Null when the provider does not report conversions. */
  conversions: number | null;
}

/** A campaign as both providers report it. Money is a decimal in the account currency. */
export interface AdCampaign extends AdCampaignMetrics {
  id: string;
  name: string;
  status: AdCampaignStatus;
  objective: string | null;
  dailyBudget: number | null;
  /** clicks / impressions; null without impressions. */
  ctr: number | null;
  /** spend / clicks; null without clicks. */
  cpc: number | null;
}

type AdCampaignBase = Pick<
  AdCampaign,
  "id" | "name" | "status" | "objective" | "dailyBudget"
>;

export function noAdMetrics(conversions: number | null): AdCampaignMetrics {
  return { spend: 0, impressions: 0, clicks: 0, conversions };
}

export function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Decimal places of a currency's amounts (JPY 0, USD 2). */
export function currencyFractionDigits(currency: string): number {
  return (
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

/** An amount in a currency's smallest unit as a decimal (JPY has none, USD has 100 per unit). */
export function fromMinorUnits(amount: number, currency: string): number {
  return amount / 10 ** currencyFractionDigits(currency);
}

/** Totals metrics rows per campaign id. */
export function sumAdMetrics(
  rows: readonly (AdCampaignMetrics & { campaignId: string })[],
): Map<string, AdCampaignMetrics> {
  const totals = new Map<string, AdCampaignMetrics>();
  for (const { campaignId, ...row } of rows) {
    const total =
      totals.get(campaignId) ??
      noAdMetrics(row.conversions === null ? null : 0);
    totals.set(campaignId, {
      spend: total.spend + row.spend,
      impressions: total.impressions + row.impressions,
      clicks: total.clicks + row.clicks,
      conversions:
        total.conversions === null || row.conversions === null
          ? null
          : total.conversions + row.conversions,
    });
  }
  return totals;
}

/** Metrics as the API reports them: rounded, with CTR and CPC derived. */
export function summarizeAdMetrics({
  spend,
  impressions,
  clicks,
  conversions,
}: AdCampaignMetrics) {
  return {
    spend: round(spend, 2),
    impressions,
    clicks,
    ctr: impressions > 0 ? round(clicks / impressions, 4) : null,
    cpc: clicks > 0 ? round(spend / clicks, 2) : null,
    conversions: conversions === null ? null : round(conversions, 2),
  };
}

export function buildAdCampaign(
  base: AdCampaignBase,
  metrics: AdCampaignMetrics,
): AdCampaign {
  return {
    ...base,
    dailyBudget: base.dailyBudget === null ? null : round(base.dailyBudget, 2),
    ...summarizeAdMetrics(metrics),
  };
}
