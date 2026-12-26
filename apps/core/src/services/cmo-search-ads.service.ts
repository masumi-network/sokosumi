import { requireWrittenRow } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import {
  dailyAdBudget,
  requireAdBudgetRoom,
  roundBudget,
} from "./cmo-ad-budget.service";
import {
  CmoConflictError,
  CmoNotFoundError,
  type Cuso,
  type CusoTarget,
} from "./cmo-cuso.service";
import { readyManagedAccount } from "./cmo-managed-account.service";
import {
  createManagedCampaign,
  resolveManagedTargeting,
  setManagedCampaignStatus,
} from "./cmo-managed-campaign.service";
import {
  requireNoReversal,
  reserveAd,
  stopManagedSpend,
} from "./cmo-managed-spend.service";
import { listMarketingStrategyFiles } from "./marketing-strategy.service";

/**
 * Searches no small business wants to pay for, whatever it sells: people
 * looking for a job there or for a pirated copy.
 */
export const CMO_NEGATIVE_KEYWORDS = [
  "jobs",
  "job",
  "career",
  "careers",
  "salary",
  "hiring",
  "internship",
  "torrent",
  "crack",
] as const;

/** A day's budget buys at least this many clicks, whatever one costs. */
const MIN_CLICKS_PER_DAY = 3;

/**
 * The most one click may cost: Cuso's ceiling from the keyword prices, and
 * never so much that a few clicks spend the whole day.
 */
export function cmoMaxCpc(dailyBudget: number, cusoMaxCpc?: number): number {
  const ceiling = roundBudget(dailyBudget / MIN_CLICKS_PER_DAY);
  return Math.max(
    0.01,
    cusoMaxCpc ? Math.min(roundBudget(cusoMaxCpc), ceiling) : ceiling,
  );
}

/**
 * Launches a search ad Cuso wrote: Core builds the Google campaign from its
 * parts in the Project's Google Ads account, with an equal share of the
 * plan's daily ad budget, then starts it. A piece launched before is started
 * again. Only an owner or admin launches.
 */
export async function launchSearch(
  input: CusoTarget & {
    entryId: string;
  },
  cuso: Cuso,
): Promise<void> {
  const budget = await dailyAdBudget(cuso);
  const files = await listMarketingStrategyFiles(budget.approved);
  const piece = files.get(input.entryId);
  const entry = budget.plan.calendar.find(
    (item) => item.id === input.entryId && item.status !== "skipped",
  );
  if (!piece?.searchAd || !entry) {
    throw new CmoNotFoundError("That ad is not written yet");
  }
  if (piece.adCampaign) {
    await changeSearchStatus(
      cuso,
      piece.adCampaign.accountId,
      piece.adCampaign.campaignId,
      "ACTIVE",
    );
    return;
  }
  const account = await readyManagedAccount(cuso);
  // Every search ad in the plan gets the same share of the daily budget.
  const searchAds = [...files.values()].filter((file) => file.searchAd).length;
  const dailyBudget = roundBudget(budget.perDay / Math.max(searchAds, 1));
  if (dailyBudget <= 0) {
    throw new CmoConflictError("Your ad budget is too small for a daily ad");
  }
  await requireAdBudgetRoom({
    cuso,
    account: { ...account, provider: "google_ads" },
    dailyBudget,
  });
  const ad = piece.searchAd;
  /** Google's ids for where and in which language the ad runs. */
  const targeting = await resolveManagedTargeting(
    account.platformAdAccountId,
    ad,
  );
  // An ad without a place runs worldwide, which a local budget cannot afford.
  if (targeting.locationIds.length === 0) {
    throw new CmoConflictError(
      ad.location
        ? `Google does not know the place "${ad.location}". Ask Cuso to name the country or city as Google names it.`
        : "This ad does not say where it runs yet. Ask Cuso to add the country or city you serve.",
    );
  }
  const hold = await reserveAd({
    account,
    strategyId: budget.approved.id,
    entryId: input.entryId,
    dailyCents: Math.round(dailyBudget * 100),
  });
  const {
    id: campaignId,
    providerId,
    reviewStatus,
  } = await createManagedCampaign({
    accountId: account.platformAdAccountId,
    idempotencyKey: hold.id,
    tracking: account.tracking,
    name: `${entry.title} (CMO)`,
    dailyBudget,
    google: {
      type: "SEARCH",
      endDate: hold.endDate,
      ...targeting,
      finalUrl: ad.finalUrl,
      maxCpc: cmoMaxCpc(dailyBudget, ad.maxCpc),
      keywords: ad.keywords.map((text) => ({ text, matchType: "PHRASE" })),
      negativeKeywords: [
        ...CMO_NEGATIVE_KEYWORDS,
        ...(ad.negativeKeywords ?? []),
      ],
      headlines: ad.headlines,
      descriptions: ad.descriptions,
      ...(ad.path1 ? { path1: ad.path1 } : {}),
      ...(ad.path2 ? { path2: ad.path2 } : {}),
      ...(ad.callouts?.length ? { callouts: ad.callouts } : {}),
    },
  });
  // Kept before it starts, so a failed start leaves a paused campaign to retry.
  await prisma.$transaction(async (tx) => {
    requireWrittenRow(
      await tx.cmoAdReservation.update({
        where: { id: hold.id },
        data: { campaignId, providerId },
      }),
    );
    requireWrittenRow(
      await tx.marketingStrategyFile.update({
        where: {
          adCampaignId: null,
          searchAd: { equals: ad },
          marketingStrategyId_entryId: {
            marketingStrategyId: budget.approved.id,
            entryId: input.entryId,
          },
        },
        data: { adAccountId: account.id, adCampaignId: campaignId },
      }),
    );
  });
  if (reviewStatus === "rejected" || reviewStatus === "paused")
    throw new CmoConflictError("Your ad needs review and was saved paused.");
  await activate(
    account.projectId,
    account.platformAdAccountId,
    campaignId,
    providerId,
    dailyBudget,
    hold.endDate,
  );
}

async function activate(
  projectId: string,
  accountId: string,
  campaignId: string,
  providerId: string,
  dailyBudget: number,
  endDate: string,
) {
  await requireNoReversal(projectId);
  try {
    await setManagedCampaignStatus({
      accountId,
      campaignId,
      providerId,
      status: "ACTIVE",
      dailyBudget,
      endDate,
    });
  } finally {
    try {
      await requireNoReversal(projectId);
    } catch (error) {
      await stopManagedSpend(projectId);
      throw error;
    }
  }
}

export async function changeSearchStatus(
  cuso: Cuso,
  accountId: string,
  campaignId: string,
  status: "ACTIVE" | "PAUSED",
) {
  const account = await prisma.cmoManagedAds.findUnique({
    where: { projectId: cuso.projectId },
  });
  if (!account?.platformAdAccountId || account.id !== accountId)
    throw new CmoNotFoundError("Managed ad account not found");
  const hold = await prisma.cmoAdReservation.findUnique({
    where: { accountId_campaignId: { accountId, campaignId } },
  });
  if (!hold?.providerId)
    throw new CmoNotFoundError("Managed campaign not found");
  if (status === "PAUSED") {
    await setManagedCampaignStatus({
      accountId: account.platformAdAccountId,
      providerId: hold.providerId,
      campaignId,
      status,
    });
    return;
  }
  const budget = await dailyAdBudget(cuso);
  const piece = (await listMarketingStrategyFiles(budget.approved)).get(
    hold.entryId,
  );
  if (
    !budget.plan.calendar.some(
      (entry) => entry.id === hold.entryId && entry.status !== "skipped",
    ) ||
    hold.strategyId !== budget.approved.id ||
    piece?.adCampaign?.campaignId !== campaignId ||
    piece.adCampaign.accountId !== accountId
  )
    throw new CmoConflictError(
      "Only ads in your current approved strategy can resume.",
    );
  const dailyBudget = hold.dailyCents / 100;
  const ready = await readyManagedAccount(cuso);
  await requireAdBudgetRoom({
    cuso,
    account: { ...ready, provider: "google_ads" },
    campaignId,
    dailyBudget,
  });
  await reserveAd({
    account: ready,
    strategyId: hold.strategyId,
    entryId: hold.entryId,
    dailyCents: hold.dailyCents,
  });
  await activate(
    cuso.projectId,
    ready.platformAdAccountId,
    campaignId,
    hold.providerId,
    dailyBudget,
    hold.endDate,
  );
}
