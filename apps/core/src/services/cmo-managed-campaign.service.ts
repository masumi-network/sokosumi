import { createHash, randomUUID } from "node:crypto";
import type { CmoSearchAd } from "@sokosumi/soko-bot";
import pLimit from "p-limit";
import { z } from "zod";
import { waitForZernioJob, zernioRequest } from "@/clients/zernio.client";
import {
  type AdCampaign,
  type AdCampaignDailySeries,
  type AdCampaignStatus,
  type AdRange,
  buildAdCampaign,
  completeDaysRange,
  completeRecentDaysRange,
  type GoogleSearchCampaignSpec,
} from "@/lib/ads/campaigns";
import { CmoConflictError } from "./cmo-cuso.service";

// Use Google's customer id from the project's managed account. "all" would read
// every customer's campaigns accessible to the workspace billing key.
const nativeId = z.string().regex(/^\d+$/);
const zernioId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const google = z.enum(["google", "googleads"]);

function accountPath(accountId: string) {
  return `/ad-accounts/${nativeId.parse(accountId)}`;
}

const geo = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  path: z.array(z.string()).nullish(),
});

export async function resolveManagedTargeting(
  accountId: string,
  ad: Pick<CmoSearchAd, "language" | "location">,
) {
  const [place, ...area] = (ad.location ?? "")
    .split(",")
    .map((part) => part.trim());
  if (!place)
    throw new CmoConflictError(
      "Ask Cuso to add the country or city you serve.",
    );
  const params = new URLSearchParams({
    q: place,
    dimension: "geo",
    geoType: "all",
    limit: "100",
  });
  const country = area.at(-1);
  if (country && /^[a-z]{2}$/i.test(country)) {
    params.set("countryCode", country.toUpperCase());
    area.pop();
  }
  const { results } = z
    .object({ results: z.array(geo) })
    .parse(
      await zernioRequest(
        `${accountPath(accountId)}/targeting/search?${params}`,
      ),
    );
  const matches = results.filter(
    (result) =>
      (result.name.toLowerCase() === place.toLowerCase() ||
        (result.type === "country" && result.id === place.toUpperCase())) &&
      area.every((part) =>
        result.path?.some(
          (value) => value.toLowerCase() === part.toLowerCase(),
        ),
      ),
  );
  const [location] = matches;
  if (
    matches.length !== 1 ||
    !location ||
    !["country", "city", "region", "metro", "zip"].includes(location.type)
  ) {
    throw new CmoConflictError(
      "Ask Cuso to name one Google Ads location, including the country for a city.",
    );
  }
  return {
    locationIds: [location.id],
    locationType: location.type,
    languageIds: ad.language ? [ad.language] : [],
  };
}

function locationCriteria(google: GoogleCreative) {
  const [id] = google.locationIds;
  if (google.locationIds.length !== 1 || !id)
    throw new CmoConflictError(
      "Choose one location before launching Google Ads.",
    );
  if (/^[A-Z]{2}$/.test(id)) return { countries: [id] };
  const key = nativeId.parse(id);
  switch (google.locationType) {
    case "city":
      return { cities: [{ key }] };
    case "region":
      return { regions: [{ key }] };
    case "metro":
      return { metros: [{ key }] };
    case "zip":
      return { zips: [{ key }] };
    default:
      throw new CmoConflictError(
        "Check the Google Ads location before launching.",
      );
  }
}

function destination(input: ManagedCreate) {
  const url = input.google.finalUrl;
  const parsed = URL.parse(url);
  if (
    !parsed ||
    !["https:", "http:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  )
    throw new CmoConflictError("Use a public website URL for the ad.");
  if (!input.tracking) return url;
  // Append only the new fields. Re-encoding the query could break an existing
  // signed value, a ValueTrack placeholder or an analytics integration.
  const campaign = createHash("sha256")
    .update(input.idempotencyKey)
    .digest("hex")
    .slice(0, 24);
  const tags = new URLSearchParams();
  for (const [key, value] of Object.entries({
    utm_source: "google",
    utm_medium: "cpc",
    utm_campaign: `cmo-${campaign}`,
  })) {
    if (!parsed.searchParams.has(key)) tags.set(key, value);
  }
  if (!tags.size) return url;
  const hash = url.indexOf("#");
  const base = hash === -1 ? url : url.slice(0, hash);
  const suffix = hash === -1 ? "" : url.slice(hash);
  const separator = !base.includes("?") ? "?" : /[?&]$/.test(base) ? "" : "&";
  const tagged = `${base}${separator}${tags}${suffix}`;
  if (tagged.length > 2048)
    throw new CmoConflictError("The tracked ad URL exceeds 2,048 characters.");
  return tagged;
}

interface GoogleCreative extends GoogleSearchCampaignSpec {
  endDate: string;
  locationType?: string;
}

interface ManagedCreate {
  accountId: string;
  name: string;
  dailyBudget: number;
  google: GoogleCreative;
  idempotencyKey: string;
  tracking: boolean;
}

const managedJob = z.object({
  type: z.literal("ad_create"),
  result: z.object({
    campaignId: zernioId.nullable(),
    platformCampaignId: nativeId,
    managedReview: z.object({
      status: z.enum(["pending", "approved", "rejected", "paused"]),
    }),
    ads: z.array(z.object({ adId: zernioId })).length(1),
  }),
});
const campaignSchema = z.object({
  id: zernioId,
  platform: google,
  platformCampaignId: nativeId,
  platformAdAccountId: nativeId,
  platformStatus: z.string().nullable(),
  status: z.string().nullable(),
  origin: z.string(),
  reviewStatus: z.string().nullable(),
  channelType: z.string().nullable(),
  currency: z.string().nullable(),
  budgetScheduleEnabled: z.boolean(),
  budget: z
    .object({
      sharedBudgetId: z.string().nullish(),
      type: z.string().optional(),
      amount: z.number().optional(),
      amountMicros: z.coerce.number().optional(),
    })
    .nullable(),
  schedule: z.object({ endDate: z.string().optional() }).nullable(),
});
type Campaign = z.infer<typeof campaignSchema>;

async function scopedCampaign(
  accountId: string,
  campaignId: string,
  providerId?: string | null,
) {
  const key = providerId
    ? zernioId.parse(providerId)
    : nativeId.parse(campaignId);
  const campaign = campaignSchema.parse(
    await zernioRequest(`/campaigns/${key}`),
  );
  if (
    campaign.platformAdAccountId !== accountId ||
    campaign.platformCampaignId !== campaignId ||
    (providerId && campaign.id !== providerId)
  )
    throw new CmoConflictError(
      "Google Ads could not confirm the campaign belongs to this project.",
    );
  return campaign;
}

function dailyAmount({ budget }: Campaign) {
  if (budget?.type !== "daily") return null;
  return (
    budget.amount ??
    (budget.amountMicros === undefined ? null : budget.amountMicros / 1e6)
  );
}

function campaignEnd(campaign: Campaign) {
  return campaign.schedule?.endDate?.split("T")[0] ?? null;
}

function requireTerms(dailyBudget: number, endDate: string) {
  if (
    !(dailyBudget > 0) ||
    !Number.isSafeInteger(Math.round(dailyBudget * 100)) ||
    Math.round(dailyBudget * 100) / 100 !== dailyBudget
  )
    throw new CmoConflictError(
      "Set the daily Google Ads budget in whole cents.",
    );
  if (
    !z.iso.date().safeParse(endDate).success ||
    endDate < new Date().toISOString().slice(0, 10)
  )
    throw new CmoConflictError("This ad needs a current, funded end date.");
}

function campaignStatus(campaign: Campaign): AdCampaignStatus {
  switch ((campaign.platformStatus ?? campaign.status)?.toUpperCase()) {
    case "ENABLED":
    case "ACTIVE":
      return "ACTIVE";
    case "PAUSED":
      return "PAUSED";
    case "COMPLETED":
    case "CANCELLED":
    case "ENDED":
    case "REMOVED":
      return "ENDED";
    default:
      return "OTHER";
  }
}

/** A child ad may clear review automatically. Only the owner turns on its parent. */
export async function createManagedCampaign(input: ManagedCreate) {
  const { accountId, dailyBudget, google: ad, name, idempotencyKey } = input;
  requireTerms(dailyBudget, ad.endDate);
  if (
    !idempotencyKey ||
    !ad.maxCpc ||
    ad.maxCpc <= 0 ||
    ad.maxCpc > dailyBudget
  )
    throw new CmoConflictError("Check the Google Ads bid before launching.");
  const [headline, ...additionalHeadlines] = ad.headlines;
  const [body, ...additionalDescriptions] = ad.descriptions;
  const job = await zernioRequest(`${accountPath(accountId)}/ads`, {
    method: "POST",
    idempotencyKey,
    body: {
      name,
      campaignName: name,
      campaignType: "search",
      campaignStatus: "PAUSED",
      adSetStatus: "ACTIVE",
      adStatus: "ACTIVE",
      goal: "traffic",
      budgetAmount: dailyBudget,
      budgetType: "daily",
      currency: "USD",
      endDate: ad.endDate,
      manualCpc: { maxCpc: ad.maxCpc },
      networkSettings: { searchPartners: false, displayNetwork: false },
      ...locationCriteria(ad),
      locationTargetingType: "presence",
      ...(ad.languageIds.length && { languages: ad.languageIds }),
      linkUrl: destination(input),
      keywords: ad.keywords.map(({ text, matchType }) => ({
        text,
        matchType: matchType.toLowerCase(),
      })),
      negativeKeywords: [...new Set(ad.negativeKeywords)].map((text) => ({
        text,
        matchType: "phrase",
      })),
      headline,
      body,
      additionalHeadlines,
      additionalDescriptions,
      ...(ad.callouts?.length && { callouts: ad.callouts }),
    },
  });
  const { result } = managedJob.parse(await waitForZernioJob(job));
  const campaign = await scopedCampaign(
    accountId,
    result.platformCampaignId,
    result.campaignId,
  );
  if (campaignStatus(campaign) !== "PAUSED") {
    await changeStatus(campaign, "PAUSED");
    throw new CmoConflictError(
      "Google did not confirm a paused campaign. Check it before retrying.",
    );
  }
  return {
    id: campaign.platformCampaignId,
    providerId: campaign.id,
    reviewStatus: result.managedReview.status,
  };
}

async function changeStatus(campaign: Campaign, status: "ACTIVE" | "PAUSED") {
  const changed = campaignSchema.parse(
    await zernioRequest(`/campaigns/${campaign.id}`, {
      method: "PATCH",
      body: { status: status.toLowerCase() },
    }),
  );
  if (
    changed.id !== campaign.id ||
    changed.platformAdAccountId !== campaign.platformAdAccountId ||
    changed.platformCampaignId !== campaign.platformCampaignId ||
    campaignStatus(changed) !== status
  )
    throw new CmoConflictError(
      "Google Ads did not confirm the campaign status. Refresh and try again.",
    );
  return changed;
}

interface FundedTerms {
  dailyBudget: number;
  endDate: string;
}

function hasFundedTerms(campaign: Campaign, terms: FundedTerms) {
  return (
    campaign.origin === "zernio" &&
    campaign.channelType === "SEARCH" &&
    campaign.currency === "USD" &&
    !campaign.budgetScheduleEnabled &&
    !campaign.budget?.sharedBudgetId &&
    dailyAmount(campaign) === terms.dailyBudget &&
    campaignEnd(campaign) === terms.endDate &&
    (campaign.budget?.amountMicros === undefined ||
      campaign.budget.amountMicros === Math.round(terms.dailyBudget * 1e6))
  );
}

export async function setManagedCampaignStatus(
  input: {
    accountId: string;
    campaignId: string;
    providerId?: string;
  } & ({ status: "PAUSED" } | ({ status: "ACTIVE" } & FundedTerms)),
) {
  const campaign = await scopedCampaign(
    input.accountId,
    input.campaignId,
    input.providerId,
  );
  if (input.status === "ACTIVE") {
    requireTerms(input.dailyBudget, input.endDate);
    if (
      !["ACTIVE", "PAUSED"].includes(campaignStatus(campaign)) ||
      !hasFundedTerms(campaign, input)
    )
      throw new CmoConflictError(
        "Google Ads could not confirm the funded campaign, daily budget and end date.",
      );
    if (
      campaign.reviewStatus === "rejected" ||
      campaign.reviewStatus === "with_issues"
    )
      throw new CmoConflictError(
        "Resolve the Google Ads review before starting this campaign.",
      );
  }
  const changed = await changeStatus(campaign, input.status);
  if (input.status === "ACTIVE" && !hasFundedTerms(changed, input)) {
    await changeStatus(changed, "PAUSED");
    throw new CmoConflictError(
      "Google Ads changed the budget or end date. The campaign was paused.",
    );
  }
}

export async function setManagedMonthlyCap(
  accountId: string,
  monthlyCapCents: number,
) {
  if (
    !Number.isInteger(monthlyCapCents) ||
    monthlyCapCents < 100 ||
    monthlyCapCents > 100_000_000
  )
    throw new CmoConflictError(
      "The Google Ads monthly cap must be between $1 and $1,000,000.",
    );
  const account = z
    .object({
      platform: z.literal("googleads"),
      platformAdAccountId: nativeId,
      monthlyCapCents: z.number().nullable(),
    })
    .parse(
      await zernioRequest(`${accountPath(accountId)}/monthly-cap`, {
        method: "PATCH",
        idempotencyKey: randomUUID(),
        body: { monthlyCapCents },
      }),
    );
  if (
    account.platformAdAccountId !== accountId ||
    account.monthlyCapCents !== monthlyCapCents
  )
    throw new CmoConflictError(
      "Zernio did not confirm this account's spending limit.",
    );
}

const metrics = z.object({
  spend: z.number(),
  clicks: z.number().nonnegative(),
  impressions: z.number().nonnegative(),
  conversions: z
    .number()
    .nullish()
    .transform((value) => value ?? null),
});
const campaignPage = z.object({
  data: z.array(
    z.object({
      id: zernioId,
      platform: google,
      platformCampaignId: nativeId,
      campaignName: z.string(),
      status: z.string(),
      currency: z.literal("USD").nullish(),
      reviewStatus: z.string().nullish(),
      metrics,
      daily: z.array(metrics.extend({ date: z.iso.date() })).optional(),
    }),
  ),
  pagination: z.object({
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
  }),
  meta: z.object({ backfillPending: z.boolean(), stale: z.boolean() }),
});
type CampaignRow = z.infer<typeof campaignPage>["data"][number];

async function readCampaigns(
  accountId: string,
  range: { since: string; until: string },
  daily: boolean,
) {
  const params = new URLSearchParams({
    fromDate: range.since,
    toDate: range.until,
    limit: "100",
    ...(daily && { granularity: "day", dailyLevel: "campaign" }),
  });
  const campaigns = new Map<string, CampaignRow>();
  const cursors = new Set<string>();
  for (;;) {
    const page = campaignPage.parse(
      await zernioRequest(`${accountPath(accountId)}/campaigns?${params}`),
    );
    if (page.meta.stale || page.meta.backfillPending)
      throw new CmoConflictError(
        "Google Ads is still syncing these results. Try again shortly.",
      );
    for (const row of page.data) campaigns.set(row.platformCampaignId, row);
    const { nextCursor, hasMore } = page.pagination;
    if (!hasMore) break;
    if (!nextCursor || cursors.has(nextCursor))
      throw new CmoConflictError("Google Ads did not return every campaign.");
    cursors.add(nextCursor);
    params.set("cursor", nextCursor);
  }

  // The list has aggregate ad delivery status only. The campaign's own switch,
  // Google budget and end date are on the individual campaign resource.
  const limit = pLimit(4);
  return Promise.all(
    Array.from(campaigns.values(), (row) =>
      limit(async () => {
        const campaign = await scopedCampaign(
          accountId,
          row.platformCampaignId,
          row.id,
        );
        // Google's switch can stay ENABLED after the campaign's final day.
        const endDate = campaignEnd(campaign);
        const status: AdCampaignStatus =
          endDate && endDate < new Date().toISOString().slice(0, 10)
            ? "ENDED"
            : campaignStatus(campaign);
        return {
          row,
          status,
          objective: campaign.channelType,
          dailyBudget: dailyAmount(campaign),
          endDate,
          reviewStatus:
            campaign.reviewStatus ??
            row.reviewStatus ??
            (row.status === "pending_review"
              ? "in_review"
              : row.status === "rejected"
                ? "rejected"
                : null),
        };
      }),
    ),
  );
}

export interface ManagedCampaign extends AdCampaign {
  providerId: string;
  reviewStatus: string | null;
  endDate: string | null;
}

export async function listManagedCampaigns(
  accountId: string,
  range: AdRange,
): Promise<ManagedCampaign[]> {
  const rows = await readCampaigns(accountId, completeDaysRange(range), false);
  return rows.map(
    ({ row, status, objective, dailyBudget, endDate, reviewStatus }) => ({
      ...buildAdCampaign(
        {
          id: row.platformCampaignId,
          name: row.campaignName,
          objective,
          status,
          dailyBudget,
        },
        row.metrics,
      ),
      providerId: row.id,
      endDate,
      reviewStatus,
    }),
  );
}

/** Server-side audit data. Missing days are unknown, distinct from reported zero. */
export async function listManagedCampaignDailySeries(
  accountId: string,
): Promise<
  (AdCampaignDailySeries & { missingDates: string[]; objective?: string })[]
> {
  const range = completeRecentDaysRange(14);
  const rows = await readCampaigns(accountId, range, true);
  const dates = Array.from({ length: 14 }, (_, index) =>
    new Date(Date.parse(range.since) + index * 86_400_000)
      .toISOString()
      .slice(0, 10),
  );
  return rows.map(({ row, status, objective, dailyBudget }) => {
    const daily = new Map(row.daily?.map((day) => [day.date, day]));
    return {
      campaignId: row.platformCampaignId,
      campaignName: row.campaignName,
      ...(objective && { objective }),
      status,
      dailyBudget,
      days: dates.flatMap((date) => {
        const day = daily.get(date);
        if (!day) return [];
        return [
          {
            ...day,
            conversions: day.conversions ?? 0,
            ...(day.conversions === null && {
              conversionsMissing: true,
              incomplete: true,
            }),
          },
        ];
      }),
      missingDates: dates.filter((date) => !daily.has(date)),
    };
  });
}
