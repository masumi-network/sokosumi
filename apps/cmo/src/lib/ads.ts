import type { AdCampaign, CmoOverview } from "@sokosumi/core-client";
import { channelKey } from "./channels";
import { isAd } from "./strategy";

export type AdEntry = NonNullable<CmoOverview["strategy"]>["calendar"][number];

/** Calendar and Core launch from the approved version, even during a rewrite. */
export function generatedAds(overview: CmoOverview) {
  const plan = overview.approvedStrategy ?? overview.strategy;
  const beyond = new Set(overview.production.beyondPlan);
  return (
    plan?.calendar.filter(
      (entry) => !beyond.has(entry.id) && isGeneratedAd(entry),
    ) ?? []
  );
}

/**
 * What a plan budgets for fully managed ads, always in US dollars. An older
 * plan's budget in another currency was for the owner's own Meta account.
 */
export function managedBudget(
  ads: { monthly: number; currency: string } | null | undefined,
) {
  return ads?.currency.toUpperCase() === "USD" ? ads.monthly : 0;
}

export function isGeneratedAd(entry: AdEntry) {
  return (
    entry.status !== "skipped" &&
    isAd(entry) &&
    (entry.status !== "idea" ||
      Boolean(
        entry.searchAd || entry.adCampaign || entry.fileId || entry.draft,
      ))
  );
}

export function adLabel(entry: AdEntry) {
  if (entry.searchAd) return "Google Search";
  return channelKey(entry.channel) === "meta_ads" ? "Meta" : "Google Ads";
}

export const campaignStatus: Record<AdCampaign["status"], string> = {
  ACTIVE: "Running",
  PAUSED: "Paused",
  ENDED: "Ended",
  OTHER: "Check with provider",
};

/**
 * The currencies Meta bills in whole units. Core's `metaFractionDigits`
 * checks a budget against the same list, so keep the two in step.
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

/** The smallest daily budget step Meta takes in a currency: 1 or 0.01. */
export function metaBudgetStep(currency: string): number {
  return META_WHOLE_UNIT_CURRENCIES.has(currency.toUpperCase()) ? 1 : 0.01;
}
