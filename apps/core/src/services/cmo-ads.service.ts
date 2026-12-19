import { createHash } from "node:crypto";
import * as Sentry from "@sentry/node";
import { isFirstPartyAppUrl } from "@/config/cors-allow-origin";
import { jsonInput } from "@/helpers/prisma-json";
import {
  type AdCampaign,
  type AdRange,
  currencyFractionDigits,
} from "@/lib/ads/campaigns";
import type { AvailableAdAccount } from "@/lib/ads/composio-tools";
import { AD_MARKET_LANGUAGES, AD_MARKET_LOCATIONS } from "@/lib/ads/markets";
import {
  createPausedMetaAd,
  launchMetaPackage,
  type MetaPackage,
  metaAudience,
  metaPackageSchema,
} from "@/lib/ads/meta-ads";
import prisma from "@/lib/db/prisma";
import {
  CmoConflictError,
  CmoForbiddenError,
  CmoNotFoundError,
  type Cuso,
  type CusoTarget,
  cmoPayer,
  requireCuso,
} from "@/services/cmo-cuso.service";
import { completeComposioCallback } from "@/services/composio-callback-completion.service";
import {
  approvedMarketingStrategy,
  listMarketingStrategyFiles,
  mayApproveMarketingStrategy,
  newestMarketingStrategy,
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";
import {
  attachProjectAdAccounts,
  finalizeProjectAdConnection,
  initiateProjectAdConnection,
  listProjectAdAccounts,
  listProjectAdCampaigns,
  listProjectAdConnectionChoices,
  requireActiveAdAccount,
  updateProjectAdCampaign,
} from "@/services/project-ad-accounts.service";
import {
  isTestCopyProject,
  TEST_COPY_NOTHING_AT_ONCE,
} from "@/services/project-test-copy";
import { syncLockService } from "@/services/sync-lock.service";
import { parseBrandBrain } from "./brand-brain.service";
import {
  dailyAdBudget,
  managedMonthlyBudget,
  metaBudgetStamp,
  metaMonthlyBudget,
  requireAdBudgetRoom,
  roundBudget,
  withMetaBudget,
} from "./cmo-ad-budget.service";
import { listManagedCampaigns } from "./cmo-managed-campaign.service";
import { cmoCalendarMedia } from "./cmo-media.service";
import { changeSearchStatus, launchSearch } from "./cmo-search-ads.service";
import { cmoSeoMarket } from "./cmo-seo-market";
import { readMarketingPieceText } from "./marketing-strategy-files.service";
import { getProjectAdMarketProfile } from "./project-ad-market.service";

/**
 * Sokosumi Ads in CMO (the owner's Project ad accounts, ADR 0062): connect
 * Google Ads or Meta Ads, read the campaigns, and launch the search ads Cuso
 * wrote. Cuso never starts
 * spending: the owner launches, and Core keeps the daily total
 * inside the approved plan's ad budget.
 */

/**
 * Cuso, for an owner or admin: only they connect or spend. A test copy has
 * no ad account and never spends (ADR 0073).
 */
export async function requireAdsOwner(target: CusoTarget): Promise<Cuso> {
  const { userId } = target;
  const cuso = await requireCuso(target);
  if (await isTestCopyProject(cuso.projectId)) {
    throw new CmoConflictError(TEST_COPY_NOTHING_AT_ONCE);
  }
  const { organizationId } = await cmoPayer(cuso);
  const mayApprove = await mayApproveMarketingStrategy(userId, {
    id: cuso.workspaceId,
    userId: null,
    organizationId,
  });
  if (!mayApprove) {
    throw new CmoForbiddenError("Only an owner or admin manages ads");
  }
  return cuso;
}

function scopeOf(cuso: Cuso) {
  return { projectId: cuso.projectId, workspaceId: cuso.workspaceId };
}

/** Starts connecting an ad account; the owner comes back to returnUrl on CMO. */
export async function connectCmoAds(
  input: CusoTarget & {
    provider: string;
    returnUrl: string;
  },
): Promise<{ redirectUrl: string }> {
  if (input.provider !== "meta_ads") {
    throw new CmoNotFoundError("Use managed setup for Google Ads");
  }
  if (!isFirstPartyAppUrl(input.returnUrl)) {
    throw new CmoConflictError("The return address must be CMO's own page");
  }
  const cuso = await requireAdsOwner(input);
  const { redirectUrl } = await initiateProjectAdConnection({
    ...scopeOf(cuso),
    userId: input.userId,
    provider: input.provider,
    callbackUrl: input.returnUrl,
  });
  return { redirectUrl };
}

export type CmoAdsFinalized =
  | { state: "connected" }
  /** The login reaches no ad account: nothing was kept. */
  | { state: "none" }
  /** Several ad accounts: the owner picks the one Cuso's ads run in. */
  | { state: "choose"; adConnectionId: string; accounts: AvailableAdAccount[] };

/**
 * Finishes a connection once the owner is back: redeems the provider's
 * callback, keeps the connection, and attaches its only ad account. Safe to
 * repeat after a reload.
 */
export async function finalizeCmoAds(
  input: CusoTarget & {
    connectionId: string;
    sessionUri: string | null;
  },
): Promise<CmoAdsFinalized> {
  const cuso = await requireAdsOwner(input);
  const scope = scopeOf(cuso);
  const kept = await prisma.projectAdConnection.findUnique({
    where: { composioConnectedAccountId: input.connectionId },
    select: { id: true, provider: true, projectId: true },
  });
  const source =
    kept ??
    (await prisma.projectSocialConnectionIntent.findUnique({
      where: { connectionId: input.connectionId },
      select: { projectId: true, provider: true, initiatingUserId: true },
    }));
  if (
    source?.provider !== "meta_ads" ||
    source.projectId !== cuso.projectId ||
    ("initiatingUserId" in source && source.initiatingUserId !== input.userId)
  )
    throw new CmoNotFoundError("Unknown Meta Ads connection");
  if (!kept && input.sessionUri) {
    await completeComposioCallback({
      connectionId: input.connectionId,
      sessionUri: input.sessionUri,
      userId: input.userId,
    });
  }
  const result = await finalizeProjectAdConnection({
    ...scope,
    userId: input.userId,
    connectionId: input.connectionId,
  });
  if (!result.connection) return { state: "none" };
  const attached = await prisma.projectAdAccount.count({
    where: { connectionId: result.connection.id },
  });
  if (attached > 0) return { state: "connected" };
  const [only, ...more] = result.availableAccounts;
  if (only && more.length === 0) {
    await attachProjectAdAccounts({
      ...scope,
      adConnectionId: result.connection.id,
      externalAccountIds: [only.externalAccountId],
    });
    return { state: "connected" };
  }
  return {
    state: "choose",
    adConnectionId: result.connection.id,
    accounts: result.availableAccounts,
  };
}

async function requireMetaConnection(projectId: string, id: string) {
  const found = await prisma.projectAdConnection.findFirst({
    where: { projectId, id, provider: "meta_ads" },
    select: { id: true },
  });
  if (!found) throw new CmoNotFoundError("Unknown Meta Ads connection");
}

/** The ad accounts a connection reaches, for the owner to pick one. */
export async function listCmoAdChoices(
  input: CusoTarget & {
    adConnectionId: string;
  },
): Promise<AvailableAdAccount[]> {
  const cuso = await requireAdsOwner(input);
  await requireMetaConnection(cuso.projectId, input.adConnectionId);
  return listProjectAdConnectionChoices({
    ...scopeOf(cuso),
    adConnectionId: input.adConnectionId,
  });
}

/** Attaches the ad account the owner picked. */
export async function chooseCmoAdAccount(
  input: CusoTarget & {
    adConnectionId: string;
    externalAccountId: string;
  },
): Promise<void> {
  const cuso = await requireAdsOwner(input);
  await requireMetaConnection(cuso.projectId, input.adConnectionId);
  await attachProjectAdAccounts({
    ...scopeOf(cuso),
    adConnectionId: input.adConnectionId,
    externalAccountIds: [input.externalAccountId],
  });
}

export interface CmoAdAccountCampaigns {
  account: {
    id: string;
    name: string;
    provider: string;
    currency: string;
    /** Meta only: what the owner lets CMO spend a month in this account. */
    monthlyBudget?: number;
  };
  campaigns: AdCampaign[];
  /** The provider did not answer; the other accounts still show. */
  failed: boolean;
}

/** Every attached ad account with its campaigns and numbers over the range. */
export async function listCmoAdCampaigns(
  input: CusoTarget & {
    range: AdRange;
  },
): Promise<CmoAdAccountCampaigns[]> {
  const cuso = await requireCuso(input);
  const scope = scopeOf(cuso);
  const accounts = (await listProjectAdAccounts(scope)).filter(
    (a) => a.provider === "meta_ads",
  );
  const managed = await prisma.cmoManagedAds.findUnique({
    where: { projectId: cuso.projectId },
  });
  const budgets = accounts.length
    ? await prisma.projectAdAccount.findMany({
        where: { id: { in: accounts.map((account) => account.id) } },
        select: { id: true, currency: true, monthlyBudget: true },
      })
    : [];
  const plan = accounts.length
    ? parseMarketingPlan(
        (await approvedMarketingStrategy(cuso.projectId))?.plan,
      )
    : null;
  const rows: CmoAdAccountCampaigns[] = await Promise.all(
    accounts.map(async (account) => {
      const budget = budgets.find((row) => row.id === account.id);
      const summary = {
        id: account.id,
        name: account.name,
        provider: account.provider,
        currency: account.currency,
        monthlyBudget: budget ? metaMonthlyBudget(budget, plan) : 0,
      };
      try {
        const { campaigns } = await listProjectAdCampaigns({
          ...scope,
          accountId: account.id,
          range: input.range,
        });
        return { account: summary, campaigns, failed: false };
      } catch {
        return { account: summary, campaigns: [], failed: true };
      }
    }),
  );
  if (
    managed?.platformAdAccountId &&
    !(await isTestCopyProject(cuso.projectId))
  ) {
    const account = {
      id: managed.id,
      name: cuso.businessName,
      provider: "google_ads",
      currency: "USD",
    };
    try {
      const data = await listManagedCampaigns(
        managed.platformAdAccountId,
        input.range,
      );
      const campaigns = data.map(({ providerId: _, ...row }) => row);
      rows.unshift({ account, campaigns, failed: false });
    } catch {
      rows.unshift({ account, campaigns: [], failed: true });
    }
  }
  return rows;
}

/**
 * What the approved strategy lets search ads spend a day, and how many are
 * written: each gets an equal share at launch. Null without an ad budget.
 */
export async function cmoSearchAdBudget(
  cuso: Cuso,
): Promise<{ currency: string; perDay: number; searchAds: number } | null> {
  const approved = await approvedMarketingStrategy(cuso.projectId);
  const monthly = managedMonthlyBudget(parseMarketingPlan(approved?.plan));
  if (!approved || monthly <= 0) return null;
  const files = await listMarketingStrategyFiles(approved);
  return {
    currency: "USD",
    perDay: roundBudget(monthly / 30),
    searchAds: [...files.values()].filter((file) => file.searchAd).length,
  };
}

const META_AD_CHANNELS = new Set(["meta_ads", "meta", "ads"]);

async function metaDraft(cuso: Cuso, entryId: string) {
  const scope = scopeOf(cuso);
  const account = (await listProjectAdAccounts(scope)).find(
    (a) => a.provider === "meta_ads",
  );
  if (!account) throw new CmoConflictError("Connect a Meta Ads account first");
  // The account's own budget, in the currency Meta bills it in.
  const budget = await dailyAdBudget(cuso, account.id);
  const files = await listMarketingStrategyFiles(budget.approved);
  const piece = files.get(entryId);
  const entry = budget.plan.calendar.find(
    (item) => item.id === entryId && item.status !== "skipped",
  );
  if (
    !entry ||
    !piece ||
    !META_AD_CHANNELS.has(entry.channel.trim().toLowerCase())
  )
    throw new CmoNotFoundError("That Meta ad is not written yet");
  const where = {
    marketingStrategyId_entryId: {
      marketingStrategyId: budget.approved.id,
      entryId,
    },
  };
  const active = await requireActiveAdAccount(
    { ...scope, accountId: account.id },
    { provider: "meta_ads", notFound: "Meta account not found" },
  );
  const provider = {
    ...active.connected,
    adAccountId: active.externalAccountId,
    currency: budget.currency,
  };
  return { where, cuso, entry, piece, budget, account, provider };
}

function metaCopy(
  text: string,
  websiteUrl: string,
  version: string,
  entryId: string,
) {
  const fields = new Map<string, string>();
  let key = "";
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(?:#|(?:-\s*){3,}$|(?:\*\s*){3,}$|(?:_\s*){3,}$)/.test(raw)) {
      key = "";
      continue;
    }
    const line = raw.replaceAll("**", "").trim();
    const match = /^(?:[-*]\s*)?([\p{L}][^:]*):\s*(.*)$/u.exec(line);
    if (match) {
      key = match[1].trim().toLowerCase();
      fields.set(key, match[2]);
      if (
        !["primary text", "description", "visual", "visual brief"].includes(key)
      )
        key = "";
    } else if (key && line) {
      fields.set(key, [fields.get(key), line].filter(Boolean).join("\n"));
    }
  }
  const headline = fields.get("headline");
  const primary = fields.get("primary text");
  if (!headline || !primary)
    throw new CmoConflictError(
      "Ask Cuso to label the headline and primary text in this ad.",
    );
  const button = (fields.get("button") || fields.get("cta") || "Learn more")
    .toUpperCase()
    .replaceAll(" ", "_");
  if (
    ![
      "LEARN_MORE",
      "SIGN_UP",
      "BOOK_NOW",
      "SHOP_NOW",
      "GET_OFFER",
      "CONTACT_US",
      "DOWNLOAD",
      "GET_QUOTE",
    ].includes(button)
  )
    throw new CmoConflictError(
      "Ask Cuso for a supported button such as Learn more or Sign up.",
    );
  const url = URL.parse(
    fields.get("destination url") ||
      fields.get("destination") ||
      fields.get("url") ||
      websiteUrl,
  );
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hostname.replace(/^www\./, "") !==
      URL.parse(websiteUrl)?.hostname.replace(/^www\./, "")
  )
    throw new CmoConflictError(
      "Use an HTTPS destination on your brand's website.",
    );
  url.searchParams.set("utm_source", "meta");
  url.searchParams.set("utm_medium", "paid_social");
  url.searchParams.set("utm_campaign", version);
  url.searchParams.set("utm_content", entryId);
  return {
    headline,
    primary,
    description: fields.get("description") ?? "",
    button,
    url: url.href,
  };
}

async function buildPreview(
  draft: Awaited<ReturnType<typeof metaDraft>>,
  userId: string,
) {
  const { provider, cuso, entry, piece, budget, account } = draft;
  if (piece.media.length > 1)
    throw new CmoConflictError(
      "Use one image or video for this ad. Build carousels in Ads Manager.",
    );
  const [imageFileId] = piece.media;
  if (!imageFileId)
    throw new CmoConflictError(
      "Add a picture or video to this ad in Calendar first.",
    );
  const [text, mediaList, market] = await Promise.all([
    readMarketingPieceText(budget.approved, entry.id),
    cmoCalendarMedia({
      strategy: { ...budget.plan, calendar: [{ ...entry, imageFileId }] },
      workspaceId: cuso.workspaceId,
      userId,
      organizationId: (await cmoPayer(cuso)).organizationId,
    }),
    getProjectAdMarketProfile(scopeOf(cuso)),
  ]);
  const media = mediaList[0];
  if (!media)
    throw new CmoConflictError(
      "This picture or video is unavailable. Replace it in Calendar.",
    );
  const copy = metaCopy(
    text ?? "",
    cuso.websiteUrl,
    budget.approved.id,
    entry.id,
  );
  const audience = parseBrandBrain(cuso.brandBrain)?.audience.join(" ") ?? "";
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  const countries = Object.keys(AD_MARKET_LOCATIONS).filter((code) =>
    audience.toLowerCase().includes(names.of(code)?.toLowerCase() ?? code),
  );
  const fallback = market ?? (await cmoSeoMarket(cuso));
  const country =
    market?.countryCode ??
    (countries.length === 1 ? countries[0] : fallback.countryCode);
  const language =
    market?.languageCode ??
    AD_MARKET_LANGUAGES.find(
      (code) =>
        new Intl.DisplayNames(["en"], { type: "language" }).of(code) ===
        budget.plan.contentLanguage,
    ) ??
    fallback.languageCode;
  const targeting = await metaAudience(provider, language);
  const scale = 10 ** currencyFractionDigits(budget.currency);
  const preview = {
    ...copy,
    ...targeting,
    media: { kind: media.kind, url: media.url },
    country,
    language,
    account: provider.adAccountId,
    entryId: entry.id,
    name: entry.title.slice(0, 190) + " (CMO)",
    maxDaily: Math.floor(budget.perDay * scale) / scale,
    currency: budget.currency,
  };
  return {
    ...preview,
    revision: createHash("sha256")
      .update(JSON.stringify([account.id, preview]))
      .digest("hex"),
  };
}

export async function previewCmoMetaAd(target: CusoTarget, entryId: string) {
  const cuso = await requireAdsOwner(target);
  const draft = await metaDraft(cuso, entryId);
  const linked = draft.piece.adCampaign;
  if (!linked)
    return {
      preview: await buildPreview(draft, target.userId),
      campaign: null,
    };
  const saved = await prisma.marketingStrategyFile.findUnique({
    where: draft.where,
    select: { metaPackage: true },
  });
  const pack = metaPackageSchema.safeParse(saved?.metaPackage).data;
  if (
    !pack ||
    pack.campaignId !== linked.campaignId ||
    linked.accountId !== draft.account.id
  )
    throw new CmoConflictError(
      "Open this earlier campaign in Meta Ads Manager.",
    );
  const { campaigns } = await listProjectAdCampaigns({
    ...scopeOf(draft.cuso),
    accountId: linked.accountId,
    range: "LAST_7_DAYS",
  });
  const campaign = campaigns.find((c) => c.id === linked.campaignId);
  return {
    preview: pack.preview,
    campaign: {
      ...linked,
      pageId: pack.pageId,
      dailyBudget: pack.dailyBudget,
      status: campaign?.status ?? "OTHER",
    },
  };
}

/**
 * Creates a PAUSED Meta Ads campaign shell in the Project's connected Meta Ads
 * account. Meta's campaign-creation endpoint creates only the campaign shell
 * (no ad set, targeting, or creative yet), so it is never auto-activated here
 * and never consumes running daily Google Ads budget room while paused.
 * When linked to a `meta_ads` calendar `entryId`, persists `{ adAccountId, adCampaignId }`
 * on the piece's `MarketingStrategyFile`.
 * The shell is one intermediate step. Only a complete paused package is linked.
 */
async function createMeta(
  input: CusoTarget & {
    entryId: string;
    dailyBudget: number;
    pageId: string;
    revision: string;
  },
  cuso: Cuso,
) {
  const draft = await metaDraft(cuso, input.entryId);
  if (!(input.dailyBudget > 0 && input.dailyBudget <= draft.budget.perDay))
    throw new CmoConflictError("That exceeds your Meta budget for a day.");
  if (draft.piece.adCampaign)
    throw new CmoConflictError("A Meta campaign already exists for this ad.");
  const preview = await buildPreview(draft, input.userId);
  if (input.revision !== preview.revision)
    throw new CmoConflictError(
      "This ad changed. Review it again before creating it.",
    );
  const pack = await createPausedMetaAd(
    draft.provider,
    preview,
    input.pageId,
    input.dailyBudget,
  );
  const accountId = draft.account.id;
  const { campaignId } = pack;
  try {
    await prisma.marketingStrategyFile.update({
      where: { ...draft.where, adCampaignId: null },
      data: {
        adAccountId: accountId,
        adCampaignId: campaignId,
        metaPackage: pack,
      },
    });
  } catch (error) {
    Sentry.captureException(error, {
      tags: { context: "cmo_meta_campaign_link" },
      extra: {
        projectId: input.projectId,
        entryId: input.entryId,
        accountId,
        campaignId,
      },
    });
    throw new CmoConflictError(
      `Campaign ${campaignId} is paused in Meta. Check Ads Manager before retrying.`,
    );
  }
  return { accountId, campaignId };
}

/**
 * Verifies daily budget headroom and, for Meta campaigns, a complete matching
 * `MarketingStrategyFile.metaPackage` before launching or minting an approval link.
 */
export async function assertCmoAdCampaignLaunchable(input: {
  cuso: Cuso;
  account: { id: string; provider: string; currency: string };
  campaign: { id: string; dailyBudget: number | null };
}): Promise<{ metaPack: MetaPackage | null }> {
  const { cuso, account, campaign } = input;
  await requireAdBudgetRoom({
    cuso,
    account,
    campaignId: campaign.id,
    dailyBudget: campaign.dailyBudget ?? 0,
  });
  if (account.provider !== "meta_ads") {
    return { metaPack: null };
  }
  const budget = await dailyAdBudget(cuso, account.id);
  const file = await prisma.marketingStrategyFile.findFirst({
    where: {
      marketingStrategyId: budget.approved.id,
      adAccountId: account.id,
      adCampaignId: campaign.id,
    },
    select: { metaPackage: true },
  });
  const pack = metaPackageSchema.safeParse(file?.metaPackage).data;
  if (
    !pack ||
    pack.campaignId !== campaign.id ||
    pack.dailyBudget !== campaign.dailyBudget ||
    pack.preview.currency !== budget.currency
  ) {
    throw new CmoConflictError(
      "Review this campaign in Meta Ads Manager before launching.",
    );
  }
  return { metaPack: pack };
}

/**
 * Pauses or starts a campaign in the Project's ad account. Starting one is
 * held to the plan's daily ad budget.
 */
async function changeStatus(
  input: CusoTarget & {
    accountId: string;
    campaignId: string;
    status: "ACTIVE" | "PAUSED";
  },
  cuso: Cuso,
): Promise<void> {
  const scope = scopeOf(cuso);
  const account = (await listProjectAdAccounts(scope)).find(
    (candidate) =>
      candidate.id === input.accountId && candidate.provider === "meta_ads",
  );
  if (!account)
    return changeSearchStatus(
      cuso,
      input.accountId,
      input.campaignId,
      input.status,
    );
  if (input.status === "ACTIVE") {
    const { campaigns } = await listProjectAdCampaigns({
      ...scope,
      accountId: account.id,
      range: "LAST_7_DAYS",
    });
    const campaign = campaigns.find((item) => item.id === input.campaignId);
    if (!campaign) throw new CmoNotFoundError("Campaign not found");
    const { metaPack } = await assertCmoAdCampaignLaunchable({
      cuso,
      account,
      campaign,
    });
    if (account.provider === "meta_ads" && metaPack) {
      const budget = await dailyAdBudget(cuso, account.id);
      const active = await requireActiveAdAccount(
        { ...scope, accountId: account.id },
        { provider: "meta_ads", notFound: "Meta account not found" },
      );
      await launchMetaPackage(
        {
          ...active.connected,
          adAccountId: active.externalAccountId,
          currency: budget.currency,
        },
        metaPack,
      );
      return;
    }
  }
  await updateProjectAdCampaign({
    ...scope,
    accountId: input.accountId,
    campaignId: input.campaignId,
    status: input.status,
  });
}

export async function withAdLock<T>(
  projectId: string,
  run: () => Promise<T>,
): Promise<T> {
  const lock = await syncLockService
    .acquireLock(`cmo-ads:${projectId}`)
    .catch((error) => {
      if (error instanceof Error && error.message === "LOCK_IS_LOCKED")
        throw new CmoConflictError(
          "Another ad change is in progress. Try again shortly.",
        );
      throw error;
    });
  try {
    return await run();
  } finally {
    await syncLockService.releaseLock(lock.key, lock.ownerToken);
  }
}

export async function launchCmoSearchAd(
  input: Parameters<typeof launchSearch>[0],
) {
  const cuso = await requireAdsOwner(input);
  return withAdLock(cuso.projectId, () => launchSearch(input, cuso));
}
export async function createCmoMetaCampaign(
  input: Parameters<typeof createMeta>[0],
) {
  const cuso = await requireAdsOwner(input);
  return withAdLock(cuso.projectId, () => createMeta(input, cuso));
}
export async function setCmoAdCampaignStatus(
  input: Parameters<typeof changeStatus>[0],
) {
  const cuso = await requireAdsOwner(input);
  return withAdLock(cuso.projectId, () => changeStatus(input, cuso));
}

/**
 * The owner's monthly budget for their own Meta ad account, in its currency.
 * They pay Meta directly, so it is apart from the managed budget. It counts
 * at once: the next launch is held to it, and Cuso plans Meta ads inside it
 * from his next save. Zero stops CMO from starting Meta ads.
 */
export async function setCmoMetaAdBudget(
  input: CusoTarget & { accountId: string; monthly: number },
): Promise<void> {
  const cuso = await requireAdsOwner(input);
  await withAdLock(cuso.projectId, async () => {
    const { count } = await prisma.projectAdAccount.updateMany({
      where: {
        id: input.accountId,
        projectId: cuso.projectId,
        provider: "meta_ads",
      },
      data: { monthlyBudget: input.monthly },
    });
    if (count === 0) throw new CmoNotFoundError("Meta account not found");
    const newest = await newestMarketingStrategy(cuso.projectId);
    const plan = parseMarketingPlan(newest?.plan);
    if (!newest || !plan) return;
    await prisma.marketingStrategy.update({
      where: { id: newest.id },
      data: {
        plan: jsonInput(
          withMetaBudget(plan, await metaBudgetStamp(cuso.projectId, plan)),
        ),
      },
    });
  });
}
