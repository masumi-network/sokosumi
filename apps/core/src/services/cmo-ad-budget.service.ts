import prisma from "@/lib/db/prisma";
import { CmoConflictError, type Cuso } from "./cmo-cuso.service";
import { listManagedCampaigns } from "./cmo-managed-campaign.service";
import {
  approvedMarketingStrategy,
  parseMarketingPlan,
} from "./marketing-strategy.service";
import {
  listProjectAdAccounts,
  listProjectAdCampaigns,
} from "./project-ad-accounts.service";

/** The approved plan's ad budget a day: what all running campaigns may spend. */
export async function dailyAdBudget(cuso: Cuso) {
  const approved = await approvedMarketingStrategy(cuso.projectId);
  const plan = parseMarketingPlan(approved?.plan);
  if (!approved || !plan) {
    throw new CmoConflictError("Approve a strategy before launching ads");
  }
  const ads = plan.ads;
  if (!ads || ads.monthly <= 0) {
    throw new CmoConflictError(
      "Your strategy has no ad budget. Ask Cuso to add one, then launch.",
    );
  }
  return {
    approved,
    plan,
    currency: ads.currency.toUpperCase(),
    monthly: ads.monthly,
    perDay: ads.monthly / 30,
  };
}

/** Money as the owner reads it: "EUR 12.50". */
function money(amount: number, currency: string): string {
  return `${currency} ${amount.toFixed(2)}`;
}

/** What the running campaigns in this currency spend a day, leaving one out. */
async function runningPerDay(
  cuso: Cuso,
  currency: string,
  leaveOut?: { accountId: string; campaignId: string },
): Promise<number> {
  const scope = { projectId: cuso.projectId, workspaceId: cuso.workspaceId };
  const accounts = (await listProjectAdAccounts(scope))
    .filter((a) => a.provider === "meta_ads")
    .map(({ id, currency, provider, externalAccountId }) => ({
      id,
      currency,
      provider,
      externalAccountId,
    }));
  const managed = await prisma.cmoManagedAds.findUnique({
    where: { projectId: cuso.projectId },
  });
  if (managed?.platformAdAccountId)
    accounts.push({
      id: managed.id,
      currency: "USD",
      provider: "google_ads",
      externalAccountId: managed.platformAdAccountId,
    });
  let total = 0;
  for (const account of accounts) {
    const campaigns =
      account.provider === "google_ads"
        ? await listManagedCampaigns(account.externalAccountId, "LAST_7_DAYS")
        : (
            await listProjectAdCampaigns({
              ...scope,
              accountId: account.id,
              range: "LAST_7_DAYS",
            })
          ).campaigns;
    if (campaigns.length >= 1000 || campaigns.some((c) => c.status === "OTHER"))
      throw new CmoConflictError("Could not verify all running campaigns.");
    for (const campaign of campaigns) {
      const left =
        leaveOut?.accountId === account.id &&
        leaveOut.campaignId === campaign.id;
      if (campaign.status === "ACTIVE" && !left) {
        if (account.currency.toUpperCase() !== currency)
          throw new CmoConflictError(
            "A running campaign bills in a different currency. Check the connected accounts.",
          );
        if (!campaign.dailyBudget || campaign.dailyBudget < 0)
          throw new CmoConflictError(
            "Check the daily budget of every running campaign before starting another ad.",
          );
        total += campaign.dailyBudget;
      }
    }
  }
  return total;
}

/**
 * Refuses a daily budget that takes the running campaigns past the plan's
 * ad budget, or an account that bills in another currency than the plan.
 */
export async function requireAdBudgetRoom(input: {
  cuso: Cuso;
  account: { id: string; currency: string; provider: string };
  campaignId?: string;
  dailyBudget: number;
}): Promise<void> {
  const budget = await dailyAdBudget(input.cuso);
  if (input.account.currency.toUpperCase() !== budget.currency) {
    throw new CmoConflictError(
      `Your strategy's ad budget is in ${budget.currency}, but this ad account bills in ${input.account.currency}. Ask Cuso to set the budget in ${input.account.currency}.`,
    );
  }
  const running = await runningPerDay(
    input.cuso,
    budget.currency,
    input.campaignId
      ? { accountId: input.account.id, campaignId: input.campaignId }
      : undefined,
  );
  if (
    !(input.dailyBudget > 0) ||
    Math.round(running * 1e6) + Math.ceil(input.dailyBudget * 1e6) >
      Math.floor(budget.perDay * 1e6)
  ) {
    throw new CmoConflictError(
      `That would spend ${money(running + input.dailyBudget, budget.currency)} a day, and your strategy allows ${money(budget.perDay, budget.currency)} (${money(budget.monthly, budget.currency)} a month). Pause another ad or raise the budget.`,
    );
  }
}
/** Cents are what Google charges: a budget with more decimals is refused. */
export function roundBudget(amount: number): number {
  return Math.floor(amount * 100) / 100;
}

export async function cmoAdProviders(projectId: string) {
  // Keep the overview within its concurrent read budget.
  const accounts = await prisma.projectAdAccount.findMany({
    where: {
      projectId,
      provider: "meta_ads",
      connection: { status: "active" },
    },
    select: { provider: true },
  });
  const google = await prisma.cmoManagedAds.findFirst({
    where: {
      projectId,
      platformAdAccountId: { not: null },
      status: { in: ["ready", "paused"] },
    },
    select: { id: true },
  });
  if (google) accounts.push({ provider: "google_ads" });
  return accounts;
}
