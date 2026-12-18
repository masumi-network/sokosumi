import { createHash } from "node:crypto";
import * as Sentry from "@sentry/node";
import type { CmoSearchAd } from "@sokosumi/soko-bot";
import { isProjectAdProvider } from "@/config/ads-providers";
import { isFirstPartyAppUrl } from "@/config/cors-allow-origin";
import {
  type AdCampaign,
  type AdRange,
  currencyFractionDigits,
} from "@/lib/ads/campaigns";
import type { AvailableAdAccount } from "@/lib/ads/composio-tools";
import { verifyGoogleCurrency } from "@/lib/ads/google-ads";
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
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";
import {
  attachProjectAdAccounts,
  createProjectAdCampaign,
  finalizeProjectAdConnection,
  initiateProjectAdConnection,
  listProjectAdAccounts,
  listProjectAdCampaigns,
  listProjectAdConnectionChoices,
  listProjectAdLanguages,
  requireActiveAdAccount,
  searchProjectAdLocations,
  updateProjectAdCampaign,
} from "@/services/project-ad-accounts.service";
import {
  isTestCopyProject,
  TEST_COPY_NOTHING_AT_ONCE,
} from "@/services/project-test-copy";
import { syncLockService } from "@/services/sync-lock.service";
import { parseBrandBrain } from "./brand-brain.service";
import { cmoCalendarMedia } from "./cmo-media.service";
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
  if (!isProjectAdProvider(input.provider)) {
    throw new CmoNotFoundError("CMO connects Google Ads and Meta Ads only");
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
    select: { id: true },
  });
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

/** The ad accounts a connection reaches, for the owner to pick one. */
export async function listCmoAdChoices(
  input: CusoTarget & {
    adConnectionId: string;
  },
): Promise<AvailableAdAccount[]> {
  const cuso = await requireAdsOwner(input);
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
  await attachProjectAdAccounts({
    ...scopeOf(cuso),
    adConnectionId: input.adConnectionId,
    externalAccountIds: [input.externalAccountId],
  });
}

export interface CmoAdAccountCampaigns {
  account: { id: string; name: string; provider: string; currency: string };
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
  const accounts = await listProjectAdAccounts(scope);
  return Promise.all(
    accounts.map(async (account) => {
      const summary = {
        id: account.id,
        name: account.name,
        provider: account.provider,
        currency: account.currency,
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
}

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

/**
 * What the approved strategy lets search ads spend a day, and how many are
 * written: each gets an equal share at launch. Null without an ad budget.
 */
export async function cmoSearchAdBudget(
  cuso: Cuso,
): Promise<{ currency: string; perDay: number; searchAds: number } | null> {
  const approved = await approvedMarketingStrategy(cuso.projectId);
  const ads = parseMarketingPlan(approved?.plan)?.ads;
  if (!approved || !ads || ads.monthly <= 0) return null;
  const files = await listMarketingStrategyFiles(approved);
  return {
    currency: ads.currency.toUpperCase(),
    perDay: roundBudget(ads.monthly / 30),
    searchAds: [...files.values()].filter((file) => file.searchAd).length,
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
  const scope = scopeOf(cuso);
  const accounts = await listProjectAdAccounts(scope);
  let total = 0;
  for (const account of accounts) {
    const { campaigns } = await listProjectAdCampaigns({
      ...scope,
      accountId: account.id,
      range: "LAST_7_DAYS",
    });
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
  if (input.account.provider === "google_ads") {
    const active = await requireActiveAdAccount(
      { ...scopeOf(input.cuso), accountId: input.account.id },
      { provider: "google_ads", notFound: "Google Ads account not found" },
    );
    await verifyGoogleCurrency({
      ...active.connected,
      customerId: active.externalAccountId,
      currency: budget.currency,
    });
  }
}

/** Google's ids for where and in which language the ad runs. */
async function googleTargeting(
  scope: { projectId: string; workspaceId: string; accountId: string },
  ad: CmoSearchAd,
): Promise<{ locationIds: string[]; languageIds: string[] }> {
  const location = ad.location
    ? (await searchProjectAdLocations({ ...scope, q: ad.location }))
        .locations[0]
    : undefined;
  const language = ad.language
    ? (await listProjectAdLanguages(scope)).languages.find(
        (candidate) => candidate.code.toLowerCase() === ad.language,
      )
    : undefined;
  return {
    locationIds: location ? [location.id] : [],
    languageIds: language ? [language.id] : [],
  };
}

/** Cents are what Google charges: a budget with more decimals is refused. */
function roundBudget(amount: number): number {
  return Math.floor(amount * 100) / 100;
}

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
async function launchSearch(
  input: CusoTarget & {
    entryId: string;
  },
  cuso: Cuso,
): Promise<void> {
  const scope = scopeOf(cuso);
  const budget = await dailyAdBudget(cuso);
  const files = await listMarketingStrategyFiles(budget.approved);
  const piece = files.get(input.entryId);
  const entry = budget.plan.calendar.find((item) => item.id === input.entryId);
  if (!piece?.searchAd || !entry) {
    throw new CmoNotFoundError("That ad is not written yet");
  }
  if (piece.adCampaign) {
    await changeStatus(
      {
        userId: input.userId,
        projectId: input.projectId,
        ...piece.adCampaign,
        status: "ACTIVE",
      },
      cuso,
    );
    return;
  }
  const account = (await listProjectAdAccounts(scope)).find(
    (candidate) => candidate.provider === "google_ads",
  );
  if (!account) {
    throw new CmoConflictError("Connect a Google Ads account first");
  }
  // Every search ad in the plan gets the same share of the daily budget.
  const searchAds = [...files.values()].filter((file) => file.searchAd).length;
  const dailyBudget = roundBudget(budget.perDay / Math.max(searchAds, 1));
  if (dailyBudget <= 0) {
    throw new CmoConflictError("Your ad budget is too small for a daily ad");
  }
  await requireAdBudgetRoom({ cuso, account, dailyBudget });
  const ad = piece.searchAd;
  const targeting = await googleTargeting(
    { ...scope, accountId: account.id },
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
  const { id: campaignId } = await createProjectAdCampaign({
    ...scope,
    accountId: account.id,
    userId: input.userId,
    organizationId: (await cmoPayer(cuso)).organizationId,
    name: `${entry.title} (CMO)`,
    dailyBudget,
    google: {
      type: "SEARCH",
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
  await prisma.marketingStrategyFile.update({
    where: {
      marketingStrategyId_entryId: {
        marketingStrategyId: budget.approved.id,
        entryId: input.entryId,
      },
    },
    data: { adAccountId: account.id, adCampaignId: campaignId },
  });
  await updateProjectAdCampaign({
    ...scope,
    accountId: account.id,
    campaignId,
    status: "ACTIVE",
  });
}

const META_AD_CHANNELS = new Set(["meta_ads", "meta", "ads"]);

async function metaDraft(cuso: Cuso, entryId: string) {
  const scope = scopeOf(cuso);
  const budget = await dailyAdBudget(cuso);
  const account = (await listProjectAdAccounts(scope)).find(
    (a) => a.provider === "meta_ads",
  );
  if (!account) throw new CmoConflictError("Connect a Meta Ads account first");
  if (account.currency.toUpperCase() !== budget.currency)
    throw new CmoConflictError(
      `Your strategy uses ${budget.currency}, but Meta bills in ${account.currency}.`,
    );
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
    throw new CmoConflictError("That exceeds your strategy's daily budget.");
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
  const budget = await dailyAdBudget(cuso);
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
  if (input.status === "ACTIVE") {
    const account = (await listProjectAdAccounts(scope)).find(
      (candidate) => candidate.id === input.accountId,
    );
    if (!account) throw new CmoNotFoundError("Ad account not found");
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
      const budget = await dailyAdBudget(cuso);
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
