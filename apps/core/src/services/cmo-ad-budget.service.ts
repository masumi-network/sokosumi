import type { Prisma } from "@sokosumi/database";
import type { MarketingStrategyPlan } from "@sokosumi/soko-bot";
import { floorToDecimals } from "@sokosumi/utils";
import prisma from "@/lib/db/prisma";
import { CmoConflictError, type Cuso } from "./cmo-cuso.service";
import { listManagedCampaigns } from "./cmo-managed-campaign.service";
import {
  approvedMarketingStrategy,
  parseMarketingPlan,
} from "./marketing-strategy.service";
import { listProjectAdCampaigns } from "./project-ad-accounts.service";

/**
 * What the owner lets CMO spend a month in their own Meta ad account, in its
 * currency. Before Meta had a budget of its own, a strategy's ad budget in
 * that currency (never USD, which is the managed budget) covered it.
 */
export function metaMonthlyBudget(
  account: { currency: string; monthlyBudget: unknown },
  plan: Pick<MarketingStrategyPlan, "ads"> | null | undefined,
): number {
  if (account.monthlyBudget != null) return Number(account.monthlyBudget);
  const ads = plan?.ads;
  const currency = ads?.currency.toUpperCase();
  return ads &&
    currency !== "USD" &&
    currency === account.currency.toUpperCase()
    ? ads.monthly
    : 0;
}

/** The managed (Google) budget of a plan: US dollars only. */
export function managedMonthlyBudget(
  plan: Pick<MarketingStrategyPlan, "ads"> | null | undefined,
): number {
  const ads = plan?.ads;
  return ads && ads.currency.toUpperCase() === "USD" ? ads.monthly : 0;
}

/**
 * The Project's Meta ad account and its budget, as Cuso's plan carries it.
 * An account without a budget of its own falls back to the approved plan
 * only: a draft is Cuso's proposal, never the owner's money.
 */
export async function metaBudgetStamp(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<{ monthly: number; currency: string } | undefined> {
  const account = await db.projectAdAccount.findFirst({
    where: { projectId, provider: "meta_ads" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { currency: true, monthlyBudget: true },
  });
  if (!account) return undefined;
  const approved =
    account.monthlyBudget == null
      ? parseMarketingPlan(
          (await approvedMarketingStrategy(projectId, db))?.plan,
        )
      : null;
  const monthly = metaMonthlyBudget(account, approved);
  return monthly > 0
    ? { monthly, currency: account.currency.toUpperCase() }
    : undefined;
}

/** The plan with the Meta ad account's budget as Core holds it, or none. */
export function withMetaBudget<T extends MarketingStrategyPlan>(
  plan: T,
  meta: { monthly: number; currency: string } | undefined,
): T {
  if (!plan.ads && !meta) return plan;
  return {
    ...plan,
    ads: {
      monthly: 0,
      currency: "USD",
      expect: "Cuso is updating what this brings.",
      without: "The strategy runs on posts, search and email alone.",
      setByOwner: false,
      ...plan.ads,
      meta,
    },
  };
}

/** The plan as Cuso reads it: with the Meta budget the account holds now. */
export async function withCurrentMetaBudget<T extends MarketingStrategyPlan>(
  projectId: string,
  plan: T | null,
): Promise<T | null> {
  return plan ? withMetaBudget(plan, await metaBudgetStamp(projectId)) : plan;
}

/**
 * What running campaigns may spend a day. Without an account: the approved
 * plan's managed budget, in US dollars. With a Meta ad account: that
 * account's own budget, in its currency.
 */
export async function dailyAdBudget(cuso: Cuso, metaAccountId?: string) {
  const approved = await approvedMarketingStrategy(cuso.projectId);
  const plan = parseMarketingPlan(approved?.plan);
  if (!approved || !plan) {
    throw new CmoConflictError("Approve a strategy before launching ads");
  }
  if (metaAccountId) {
    const account = await prisma.projectAdAccount.findFirst({
      where: {
        id: metaAccountId,
        projectId: cuso.projectId,
        provider: "meta_ads",
      },
      select: { currency: true, monthlyBudget: true },
    });
    const monthly = account ? metaMonthlyBudget(account, plan) : 0;
    if (!account || monthly <= 0) {
      throw new CmoConflictError(
        "Your Meta ad account has no budget. Set one on the Ads page, then launch.",
      );
    }
    return {
      approved,
      plan,
      currency: account.currency.toUpperCase(),
      monthly,
      perDay: monthly / 30,
    };
  }
  const monthly = managedMonthlyBudget(plan);
  if (monthly <= 0) {
    throw new CmoConflictError(
      "Your strategy has no ad budget. Ask Cuso to add one, then launch.",
    );
  }
  return { approved, plan, currency: "USD", monthly, perDay: monthly / 30 };
}

/** Money as the owner reads it: "EUR 12.50". */
function money(amount: number, currency: string): string {
  return `${currency} ${amount.toFixed(2)}`;
}

/**
 * What the running campaigns under one budget spend a day, leaving one out:
 * the managed Google campaigns, or those of one Meta ad account.
 */
async function runningPerDay(
  cuso: Cuso,
  metaAccountId: string | undefined,
  leaveOutCampaignId?: string,
): Promise<number> {
  let campaigns: { id: string; status: string; dailyBudget?: number | null }[];
  if (metaAccountId) {
    campaigns = (
      await listProjectAdCampaigns({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        accountId: metaAccountId,
        range: "LAST_7_DAYS",
      })
    ).campaigns;
  } else {
    const managed = await prisma.cmoManagedAds.findUnique({
      where: { projectId: cuso.projectId },
    });
    campaigns = managed?.platformAdAccountId
      ? await listManagedCampaigns(managed.platformAdAccountId, "LAST_7_DAYS")
      : [];
  }
  if (campaigns.length >= 1000 || campaigns.some((c) => c.status === "OTHER"))
    throw new CmoConflictError("Could not verify all running campaigns.");
  let total = 0;
  for (const campaign of campaigns) {
    if (campaign.status !== "ACTIVE" || campaign.id === leaveOutCampaignId)
      continue;
    if (!campaign.dailyBudget || campaign.dailyBudget < 0)
      throw new CmoConflictError(
        "Check the daily budget of every running campaign before starting another ad.",
      );
    total += campaign.dailyBudget;
  }
  return total;
}

/**
 * Refuses a daily budget that takes the running campaigns past their budget:
 * the plan's managed budget for Google, the account's own for Meta.
 */
export async function requireAdBudgetRoom(input: {
  cuso: Cuso;
  account: { id: string; currency: string; provider: string };
  campaignId?: string;
  dailyBudget: number;
}): Promise<void> {
  const metaAccountId =
    input.account.provider === "meta_ads" ? input.account.id : undefined;
  const budget = await dailyAdBudget(input.cuso, metaAccountId);
  const running = await runningPerDay(
    input.cuso,
    metaAccountId,
    input.campaignId,
  );
  if (
    !(input.dailyBudget > 0) ||
    // Rounded as the micros sent to Google: a float ceiling adds one to 2.01.
    Math.round(running * 1e6) + Math.round(input.dailyBudget * 1e6) >
      Math.round(floorToDecimals(budget.perDay, 6) * 1e6)
  ) {
    throw new CmoConflictError(
      `That would spend ${money(running + input.dailyBudget, budget.currency)} a day, and your ${metaAccountId ? "Meta budget" : "strategy"} allows ${money(budget.perDay, budget.currency)} (${money(budget.monthly, budget.currency)} a month). Pause another ad or raise the budget.`,
    );
  }
}
/** Cents are what Google charges: a budget with more decimals is refused. */
export function roundBudget(amount: number): number {
  return floorToDecimals(amount, 2);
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
