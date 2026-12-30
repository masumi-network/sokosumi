import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  readPiece,
  mayApprove,
  approved,
  files,
  accounts,
  campaigns,
  createCampaign,
  updateCampaign,
  attach,
  finalize,
  complete,
  fileUpdate,
  adConnectionFind,
  adAccountCount,
  adAccountFind,
  adAccountFindMany,
  adAccountUpdateMany,
  strategyUpdate,
  newest,
  lookupIntent,
  initiate,
  choices,
  managedAccount,
  managedCampaigns,
  createManaged,
  setManagedStatus,
  reservation,
  saveReservation,
} = vi.hoisted(() => ({
  readPiece: vi.fn(),
  mayApprove: vi.fn(),
  approved: vi.fn(),
  files: vi.fn(),
  accounts: vi.fn(),
  campaigns: vi.fn(),
  createCampaign: vi.fn(),
  updateCampaign: vi.fn(),
  attach: vi.fn(),
  finalize: vi.fn(),
  complete: vi.fn(),
  fileUpdate: vi.fn(),
  adConnectionFind: vi.fn(),
  adAccountCount: vi.fn(),
  adAccountFind: vi.fn(),
  adAccountFindMany: vi.fn(),
  adAccountUpdateMany: vi.fn(),
  strategyUpdate: vi.fn(),
  newest: vi.fn(),
  lookupIntent: vi.fn(),
  initiate: vi.fn(),
  choices: vi.fn(),
  managedAccount: vi.fn(),
  managedCampaigns: vi.fn(),
  createManaged: vi.fn(),
  setManagedStatus: vi.fn(),
  reservation: vi.fn(),
  saveReservation: vi.fn(),
}));

const { findPackage, launchPackage } = vi.hoisted(() => ({
  findPackage: vi.fn(),
  launchPackage: vi.fn(),
}));
const { reserve, checkPayment, stopSpend, enrollment } = vi.hoisted(() => ({
  reserve: vi.fn(),
  checkPayment: vi.fn(),
  stopSpend: vi.fn(),
  enrollment: vi.fn(),
}));
vi.mock("./cmo-managed-spend.service", () => ({
  reserveAd: reserve,
  requireNoReversal: checkPayment,
  stopManagedSpend: stopSpend,
}));
vi.mock("./cmo-managed-enrollment.service", async (original) => ({
  ...(await original<typeof import("./cmo-managed-enrollment.service")>()),
  manageEnrollment: enrollment,
}));
vi.mock("./cmo-ad-payment.service", () => ({ createAdCheckout: vi.fn() }));
vi.mock("./cmo-managed-campaign.service", async (original) => ({
  ...(await original<typeof import("./cmo-managed-campaign.service")>()),
  listManagedCampaigns: managedCampaigns,
  createManagedCampaign: createManaged,
  setManagedCampaignStatus: setManagedStatus,
}));
vi.mock("@/clients/zernio.client", () => ({
  zernioRequest: vi.fn(),
}));
vi.mock("@/services/sync-lock.service", () => ({
  syncLockService: {
    acquireLock: vi.fn(async () => ({ key: "ads", ownerToken: "me" })),
    releaseLock: vi.fn(),
  },
}));
vi.mock("@/services/cmo-media.service", () => ({
  cmoCalendarMedia: vi.fn(async () => [
    { url: "https://example.com/image.png", kind: "image" },
  ]),
}));
vi.mock("@/services/marketing-strategy-files.service", () => ({
  readMarketingPieceText: readPiece,
}));
vi.mock("@/services/project-ad-market.service", () => ({
  getProjectAdMarketProfile: vi.fn(async () => ({
    countryCode: "DE",
    languageCode: "de",
  })),
}));
vi.mock("@/lib/ads/meta-ads", async (original) => ({
  ...(await original<typeof import("@/lib/ads/meta-ads")>()),
  metaAudience: vi.fn(async () => ({
    locales: [5],
    pages: [{ id: "42", name: "Shop" }],
  })),
  launchMetaPackage: launchPackage,
  createPausedMetaAd: vi.fn(async () => ({ campaignId: "camp-meta-1" })),
}));
vi.mock("@/lib/db/prisma", () => {
  const client = {
    marketingStrategyFile: { update: fileUpdate, findFirst: findPackage },
    projectAdConnection: {
      findUnique: adConnectionFind,
      findFirst: adConnectionFind,
    },
    projectSocialConnectionIntent: { findUnique: lookupIntent },
    cmoManagedAds: { findUnique: managedAccount, update: vi.fn() },
    cmoAdReservation: { findUnique: reservation, update: saveReservation },
    $transaction: vi.fn(
      async (run: (tx: unknown) => Promise<unknown>): Promise<unknown> =>
        run(client),
    ),
    projectAdAccount: {
      count: adAccountCount,
      findFirst: adAccountFind,
      findMany: adAccountFindMany,
      updateMany: adAccountUpdateMany,
    },
    marketingStrategy: { update: strategyUpdate },
  };
  return { default: client };
});
vi.mock("@/services/cmo-cuso.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-cuso.service")>()),
  requireCuso: vi.fn(async () => ({
    businessName: "Acme",
    websiteUrl: "https://acme.de",
    sokoBotId: "bot-1",
    projectId: "project-1",
    workspaceId: "ws-1",
  })),
  cmoPayer: vi.fn(async () => ({ organizationId: "org-1" })),
}));
vi.mock("@/services/composio-callback-completion.service", () => ({
  completeComposioCallback: complete,
}));
vi.mock("@/services/marketing-strategy.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/marketing-strategy.service")
  >()),
  approvedMarketingStrategy: approved,
  newestMarketingStrategy: newest,
  listMarketingStrategyFiles: files,
  mayApproveMarketingStrategy: mayApprove,
  parseMarketingPlan: (plan: unknown) => plan,
}));
vi.mock("@/services/project-ad-accounts.service", () => ({
  requireActiveAdAccount: vi.fn(async () => ({
    currency: "EUR",
    externalAccountId: "act_1",
    connected: {},
  })),
  attachProjectAdAccounts: attach,
  createProjectAdCampaign: createCampaign,
  finalizeProjectAdConnection: finalize,
  initiateProjectAdConnection: initiate,
  listProjectAdAccounts: accounts,
  listProjectAdCampaigns: campaigns,
  listProjectAdConnectionChoices: choices,
  updateProjectAdCampaign: updateCampaign,
}));

import { zernioRequest } from "@/clients/zernio.client";
import {
  managedMonthlyBudget,
  metaBudgetStamp,
  metaMonthlyBudget,
} from "./cmo-ad-budget.service";
import {
  chooseCmoAdAccount,
  connectCmoAds,
  createCmoMetaCampaign,
  finalizeCmoAds,
  launchCmoSearchAd,
  listCmoAdCampaigns,
  listCmoAdChoices,
  previewCmoMetaAd,
  setCmoAdCampaignStatus,
  setCmoMetaAdBudget,
} from "./cmo-ads.service";
import { CmoConflictError, CmoForbiddenError } from "./cmo-cuso.service";
import { cmoMaxCpc } from "./cmo-search-ads.service";

const searchAd = {
  keywords: ["fixed wireless internet"],
  headlines: ["Fast internet", "No cable needed", "Check your address"],
  descriptions: ["Internet over the air.", "Check your address in a minute."],
  finalUrl: "https://rst.de/check",
  location: "Germany",
  language: "de",
};

const plan = {
  month: "2026-11",
  summary: "Plan",
  goals: [],
  pillars: [],
  channels: [],
  calendar: [
    {
      id: "ad-1",
      date: "2026-11-05",
      channel: "google_ads",
      title: "Address check ad",
      format: "search",
      status: "draft",
    },
  ],
  ads: {
    monthly: 300,
    currency: "EUR",
    expect: "Orders",
    without: "Organic",
  },
};

const google = {
  id: "account-1",
  name: "RST",
  provider: "google_ads",
  currency: "EUR",
};

const target = { projectId: "project-1", userId: "user-1" };
const launch = { ...target, entryId: "ad-1" };
const managed = {
  id: "managed-1",
  projectId: target.projectId,
  platformAdAccountId: "4051249478",
  managedAccountId: "managed-zernio-1",
  accountId: "connection-1",
  adAccountId: "ad-account-1",
  profileId: "profile-1",
  enrollmentId: "enrollment-1",
  currency: "USD",
  status: "ready",
  tracking: true,
  monthlyCapCents: 30000,
};
const usdPlan = { ...plan, ads: { ...plan.ads, currency: "USD" } };
const skipped = {
  id: "version-1",
  plan: {
    ...usdPlan,
    calendar: [{ ...usdPlan.calendar[0], status: "skipped" }],
  },
};
const hold = {
  id: "reservation-1",
  strategyId: "version-1",
  accountId: managed.id,
  entryId: "ad-1",
  endDate: "2026-11-30",
  reservedCents: 30000,
  dailyCents: 1000,
  campaignId: null,
  providerId: null,
};
const saved = { ...hold, campaignId: "9876543210", providerId: "zernio-1" };
const linked = {
  ...target,
  accountId: managed.id,
  campaignId: saved.campaignId,
};
const testCopy = vi.hoisted(() => ({ is: vi.fn(async () => false) }));
vi.mock("@/services/project-test-copy", async (original) => ({
  ...(await original<typeof import("@/services/project-test-copy")>()),
  isTestCopyProject: testCopy.is,
}));

beforeEach(() => {
  vi.clearAllMocks();
  fileUpdate.mockResolvedValue({});
  saveReservation.mockResolvedValue({});
  mayApprove.mockResolvedValue(true);
  approved.mockResolvedValue({ id: "version-1", plan: usdPlan });
  testCopy.is.mockResolvedValue(false);
  managedAccount.mockResolvedValue(managed);
  managedCampaigns.mockResolvedValue([]);
  enrollment.mockResolvedValue({ status: "ready" });
  vi.mocked(zernioRequest).mockResolvedValue({
    results: [{ name: "Germany", type: "country", id: "DE" }],
  });
  reserve.mockResolvedValue(hold);
  reservation.mockResolvedValue(null);
  createManaged.mockResolvedValue({
    id: saved.campaignId,
    providerId: saved.providerId,
    reviewStatus: "pending",
  });
  adConnectionFind.mockResolvedValue(null);
  lookupIntent.mockResolvedValue(null);
  files.mockResolvedValue(
    new Map([
      ["ad-1", { fileId: "file-1", media: [], searchAd, adCampaign: null }],
    ]),
  );
  accounts.mockResolvedValue([google]);
  campaigns.mockResolvedValue({ campaigns: [] });
  // A Meta account from before it had a budget of its own.
  adAccountFind.mockResolvedValue({ currency: "EUR", monthlyBudget: null });
  adAccountFindMany.mockResolvedValue([]);
});

describe("launching a search ad", () => {
  it("reserves prepaid spend, links the paused campaign and only then asks Google to start", async () => {
    await launchCmoSearchAd(launch);
    expect(reserve).toHaveBeenCalledWith(
      expect.objectContaining({
        account: expect.objectContaining({ id: managed.id }),
        strategyId: hold.strategyId,
        entryId: hold.entryId,
        dailyCents: 1000,
      }),
    );
    expect(createManaged).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: managed.platformAdAccountId,
        name: "Address check ad (CMO)",
        dailyBudget: 10,
        idempotencyKey: hold.id,
        tracking: true,
        google: expect.objectContaining({
          type: "SEARCH",
          endDate: hold.endDate,
          locationIds: ["DE"],
          languageIds: ["de"],
          finalUrl: "https://rst.de/check",
          keywords: [{ text: "fixed wireless internet", matchType: "PHRASE" }],
          maxCpc: 3.33,
          negativeKeywords: expect.arrayContaining(["jobs", "torrent"]),
        }),
      }),
    );
    expect(reserve).toHaveBeenCalledBefore(createManaged);
    expect(saveReservation).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: hold.id }),
        data: { campaignId: saved.campaignId, providerId: saved.providerId },
      }),
    );
    expect(fileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { adAccountId: managed.id, adCampaignId: saved.campaignId },
      }),
    );
    expect(fileUpdate).toHaveBeenCalledBefore(setManagedStatus);
    expect(saveReservation).toHaveBeenCalledBefore(setManagedStatus);
    expect(setManagedStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: managed.platformAdAccountId,
        campaignId: saved.campaignId,
        providerId: saved.providerId,
        dailyBudget: 10,
        endDate: hold.endDate,
        status: "ACTIVE",
      }),
    );
    expect(createCampaign).not.toHaveBeenCalled();
    expect(campaigns).not.toHaveBeenCalled();
    expect(updateCampaign).not.toHaveBeenCalled();
  });

  it("will not reserve or launch a skipped calendar item", async () => {
    approved.mockResolvedValue(skipped);
    await expect(launchCmoSearchAd(launch)).rejects.toThrow();
    expect(reserve).not.toHaveBeenCalled();
    expect(createManaged).not.toHaveBeenCalled();
  });

  it("leaves the campaign paused if someone edited or linked the piece during creation", async () => {
    fileUpdate.mockRejectedValueOnce(new Error("No matching draft"));
    await expect(launchCmoSearchAd(launch)).rejects.toThrow();
    expect(fileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          adCampaignId: null,
          searchAd: { equals: searchAd },
        }),
      }),
    );
    expect(setManagedStatus).not.toHaveBeenCalled();
  });

  it("reuses the hold after a timeout and never activates an unlinked ad", async () => {
    createManaged.mockRejectedValueOnce(new Error("timeout"));
    await expect(launchCmoSearchAd(launch)).rejects.toThrow("timeout");
    expect(fileUpdate).not.toHaveBeenCalled();
    expect(setManagedStatus).not.toHaveBeenCalled();
    await launchCmoSearchAd(launch);
    expect(
      createManaged.mock.calls.map(([input]) => input.idempotencyKey),
    ).toEqual([hold.id, hold.id]);
    expect(setManagedStatus).toHaveBeenCalledTimes(1);
  });

  it("keeps a rejected campaign linked but paused", async () => {
    createManaged.mockResolvedValueOnce({
      id: saved.campaignId,
      providerId: saved.providerId,
      reviewStatus: "rejected",
    });
    await expect(launchCmoSearchAd(launch)).rejects.toThrow(/review/);
    expect(fileUpdate).toHaveBeenCalled();
    expect(setManagedStatus).not.toHaveBeenCalled();
  });

  it("stops spending when a reversal arrives during activation", async () => {
    checkPayment
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("payment reversed"));
    await expect(launchCmoSearchAd(launch)).rejects.toThrow("payment reversed");
    expect(stopSpend).toHaveBeenCalledWith(target.projectId);
    expect(setManagedStatus).toHaveBeenCalledBefore(stopSpend);
  });

  it("refuses an ad that does not say where it runs, before reserving funds", async () => {
    files.mockResolvedValue(
      new Map([
        [launch.entryId, { searchAd: { ...searchAd, location: undefined } }],
      ]),
    );
    await expect(launchCmoSearchAd(launch)).rejects.toThrow(/country or city/);
    expect(reserve).not.toHaveBeenCalled();
    expect(createManaged).not.toHaveBeenCalled();
  });

  it("keeps Cuso's click ceiling when it is lower than a third of the day", () => {
    // A third of the 10 EUR day: a few clicks never spend it all.
    expect(cmoMaxCpc(10, 1.5)).toBe(1.5);
    expect(cmoMaxCpc(10, 8)).toBe(3.33);
    expect(cmoMaxCpc(10)).toBe(3.33);
  });

  it("leaves the owner's Meta campaigns out of the managed budget", async () => {
    accounts.mockResolvedValue([
      google,
      { id: "meta-1", currency: "USD", provider: "meta_ads" },
    ]);
    campaigns.mockResolvedValue({
      campaigns: [{ id: "other", status: "ACTIVE", dailyBudget: 500 }],
    });
    await launchCmoSearchAd(launch);
    expect(campaigns).not.toHaveBeenCalled();
    expect(createManaged).toHaveBeenCalledWith(
      expect.objectContaining({ dailyBudget: 10 }),
    );
  });

  it("holds the managed budget to the running managed campaigns", async () => {
    managedCampaigns.mockResolvedValue([
      { id: "other", status: "ACTIVE", dailyBudget: 5 },
    ]);
    await expect(launchCmoSearchAd(launch)).rejects.toThrow(
      /strategy allows USD 10.00/,
    );
    expect(reserve).not.toHaveBeenCalled();
    expect(createManaged).not.toHaveBeenCalled();
  });

  it("never spends a strategy budget in another currency on managed ads", async () => {
    approved.mockResolvedValue({ id: "version-1", plan });
    await expect(launchCmoSearchAd(launch)).rejects.toThrow(/no ad budget/);
    expect(reserve).not.toHaveBeenCalled();
  });

  it("does not fall back to a legacy Google connection while verification is pending", async () => {
    enrollment.mockResolvedValueOnce({ status: "documents" });
    await expect(launchCmoSearchAd(launch)).rejects.toThrow(/business checks/);
    expect(reserve).not.toHaveBeenCalled();
    expect(createCampaign).not.toHaveBeenCalled();
    expect(createManaged).not.toHaveBeenCalled();
  });

  it("never connects, launches or starts an ad on a test copy", async () => {
    testCopy.is.mockResolvedValue(true);
    await expect(launchCmoSearchAd(launch)).rejects.toThrow(
      "A test copy sends nothing at once",
    );
    await expect(
      setCmoAdCampaignStatus({ ...linked, status: "ACTIVE" }),
    ).rejects.toBeInstanceOf(CmoConflictError);
    await expect(
      connectCmoAds({
        ...target,
        provider: "meta_ads",
        returnUrl: "https://app.cmo.xyz/ads/callback",
      }),
    ).rejects.toThrow("A test copy sends nothing at once");
    expect(createManaged).not.toHaveBeenCalled();
    expect(setManagedStatus).not.toHaveBeenCalled();
    expect(initiate).not.toHaveBeenCalled();
  });

  it("is only for owners and admins", async () => {
    mayApprove.mockResolvedValueOnce(false);
    await expect(launchCmoSearchAd(launch)).rejects.toBeInstanceOf(
      CmoForbiddenError,
    );
    expect(reserve).not.toHaveBeenCalled();
  });
});

describe("starting a paused campaign", () => {
  beforeEach(() => {
    reservation.mockResolvedValue(saved);
    reserve.mockResolvedValue(saved);
    files.mockResolvedValue(
      new Map([
        [
          hold.entryId,
          {
            searchAd,
            adCampaign: { accountId: managed.id, campaignId: saved.campaignId },
          },
        ],
      ]),
    );
  });

  it("rechecks the reservation without counting the linked campaign twice", async () => {
    managedCampaigns.mockResolvedValue([
      { id: saved.campaignId, status: "ACTIVE", dailyBudget: 10 },
    ]);
    await launchCmoSearchAd(launch);
    expect(createManaged).not.toHaveBeenCalled();
    expect(reserve).toHaveBeenCalledWith(
      expect.objectContaining({ dailyCents: 1000, entryId: hold.entryId }),
    );
    expect(setManagedStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ACTIVE",
        providerId: saved.providerId,
        endDate: saved.endDate,
      }),
    );
  });

  it("blocks resuming an old strategy even if the piece still exists", async () => {
    reservation.mockResolvedValue({ ...saved, strategyId: "old-version" });
    await expect(
      setCmoAdCampaignStatus({ ...linked, status: "ACTIVE" }),
    ).rejects.toThrow(/current approved strategy/);
    expect(setManagedStatus).not.toHaveBeenCalled();
  });

  it("will not resume a campaign that has since been skipped", async () => {
    approved.mockResolvedValue(skipped);
    await expect(
      setCmoAdCampaignStatus({ ...linked, status: "ACTIVE" }),
    ).rejects.toThrow();
    expect(reserve).not.toHaveBeenCalled();
    expect(setManagedStatus).not.toHaveBeenCalled();
  });

  it("will not resume if another managed ad has taken all the daily room", async () => {
    managedCampaigns.mockResolvedValue([
      { id: "other", status: "ACTIVE", dailyBudget: 10 },
    ]);
    await expect(
      setCmoAdCampaignStatus({ ...linked, status: "ACTIVE" }),
    ).rejects.toThrow(/strategy allows/);
    expect(reserve).not.toHaveBeenCalled();
    expect(setManagedStatus).not.toHaveBeenCalled();
  });

  it("never starts after reservation is refused", async () => {
    reserve.mockRejectedValueOnce(new CmoConflictError("No ad balance"));
    await expect(
      setCmoAdCampaignStatus({ ...linked, status: "ACTIVE" }),
    ).rejects.toThrow("No ad balance");
    expect(setManagedStatus).not.toHaveBeenCalled();
  });

  it("pauses without a budget or completed verification", async () => {
    approved.mockResolvedValue(null);
    await setCmoAdCampaignStatus({ ...linked, status: "PAUSED" });
    expect(reserve).not.toHaveBeenCalled();
    expect(enrollment).not.toHaveBeenCalled();
    expect(setManagedStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "PAUSED",
        campaignId: saved.campaignId,
        providerId: saved.providerId,
      }),
    );
  });

  it.each(["ACTIVE", "PAUSED"] as const)(
    "refuses %s on a Composio Google account",
    async (status) => {
      await expect(
        setCmoAdCampaignStatus({ ...linked, accountId: google.id, status }),
      ).rejects.toThrow(/not found/);
      expect(updateCampaign).not.toHaveBeenCalled();
      expect(setManagedStatus).not.toHaveBeenCalled();
    },
  );
});

describe("listing CMO campaigns", () => {
  it("hides legacy Google connections and keeps internal provider ids on the server", async () => {
    managedCampaigns.mockResolvedValue([
      {
        id: saved.campaignId,
        providerId: saved.providerId,
        reviewStatus: "in_review",
        ctr: 0.1,
      },
    ]);
    const result = await listCmoAdCampaigns({
      ...target,
      range: "LAST_30_DAYS",
    });
    expect(result).toHaveLength(1);
    expect(result[0].account.id).toBe(managed.id);
    expect(result[0].campaigns).toEqual([
      { id: saved.campaignId, reviewStatus: "in_review", ctr: 0.1 },
    ]);
    expect(campaigns).not.toHaveBeenCalled();
  });
  it("keeps Meta visible when managed Google reporting fails", async () => {
    accounts.mockResolvedValue([
      { id: "meta-1", name: "Store", provider: "meta_ads", currency: "EUR" },
    ]);
    managedCampaigns.mockRejectedValueOnce(new Error("rate limited"));
    const result = await listCmoAdCampaigns({
      ...target,
      range: "LAST_7_DAYS",
    });
    expect(result).toMatchObject([
      { account: { id: managed.id }, campaigns: [], failed: true },
      { account: { id: "meta-1", monthlyBudget: 0 }, failed: false },
    ]);
    adAccountFindMany.mockResolvedValue([
      { id: "meta-1", currency: "EUR", monthlyBudget: 250 },
    ]);
    const [, meta] = await listCmoAdCampaigns({
      ...target,
      range: "LAST_7_DAYS",
    });
    expect(meta?.account.monthlyBudget).toBe(250);
  });
});

describe("finishing an ad connection", () => {
  const callback = {
    ...target,
    connectionId: "ca_1",
    sessionUri: "https://composio/session",
  };
  const metaIntent = {
    provider: "meta_ads",
    projectId: target.projectId,
    initiatingUserId: target.userId,
  };
  it("refuses Google OAuth, including retained connections and old pending intents", async () => {
    await expect(
      connectCmoAds({
        ...target,
        provider: "google_ads",
        returnUrl: "https://app.cmo.xyz/ads/callback",
      }),
    ).rejects.toThrow(/managed setup/);
    lookupIntent.mockResolvedValue({ ...metaIntent, provider: "google_ads" });
    await expect(finalizeCmoAds(callback)).rejects.toThrow(/Meta Ads/);
    adConnectionFind.mockResolvedValue({
      id: "connection-1",
      provider: "google_ads",
      projectId: target.projectId,
    });
    await expect(finalizeCmoAds(callback)).rejects.toThrow(/Meta Ads/);
    expect(initiate).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(finalize).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  it.each([
    { projectId: "unrelated-project" },
    { initiatingUserId: "other-user" },
  ])(
    "refuses a Meta callback outside the authorized scope %o",
    async (change) => {
      lookupIntent.mockResolvedValue({ ...metaIntent, ...change });
      await expect(finalizeCmoAds(callback)).rejects.toThrow(/Meta Ads/);
      expect(complete).not.toHaveBeenCalled();
      expect(finalize).not.toHaveBeenCalled();
    },
  );

  it("restricts choices and attaching accounts to the project's Meta connection", async () => {
    const input = { ...target, adConnectionId: "old-google" };
    await expect(listCmoAdChoices(input)).rejects.toThrow(/Meta Ads/);
    await expect(
      chooseCmoAdAccount({ ...input, externalAccountId: "123" }),
    ).rejects.toThrow(/Meta Ads/);
    expect(adConnectionFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId: target.projectId,
          id: input.adConnectionId,
          provider: "meta_ads",
        },
      }),
    );
    expect(attach).not.toHaveBeenCalled();
    expect(choices).not.toHaveBeenCalled();
  });

  it("redeems the callback and attaches the only Meta ad account", async () => {
    lookupIntent.mockResolvedValue(metaIntent);
    finalize.mockResolvedValue({
      connection: { id: "connection-1", provider: "meta_ads" },
      availableAccounts: [{ externalAccountId: "123", name: "RST" }],
    });
    adAccountCount.mockResolvedValue(0);
    await expect(finalizeCmoAds(callback)).resolves.toEqual({
      state: "connected",
    });
    expect(complete).toHaveBeenCalled();
    expect(attach).toHaveBeenCalledWith(
      expect.objectContaining({ externalAccountIds: ["123"] }),
    );
  });

  it("asks the owner to choose among several", async () => {
    adConnectionFind.mockResolvedValue({
      id: "connection-1",
      provider: "meta_ads",
      projectId: target.projectId,
    });
    finalize.mockResolvedValue({
      connection: { id: "connection-1", provider: "meta_ads" },
      availableAccounts: [
        { externalAccountId: "1", name: "A" },
        { externalAccountId: "2", name: "B" },
      ],
    });
    adAccountCount.mockResolvedValue(0);
    const result = await finalizeCmoAds({ ...callback, sessionUri: null });
    expect(result.state).toBe("choose");
    expect(complete).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });
});

describe("createCmoMetaCampaign", () => {
  const target = { projectId: "project-1", userId: "user-1" };
  const request = {
    ...target,
    entryId: "m1",
    pageId: "42",
    dailyBudget: 5,
    revision: "stale",
  };
  const account = { ...google, id: "acc-meta", provider: "meta_ads" };
  const piece = {
    fileId: "f1",
    media: ["file"],
    searchAd: null,
    adCampaign: null,
  };
  beforeEach(() => {
    readPiece.mockResolvedValue(
      "Primary text: Order today\nHeadline: Autumn\nDescription: Limited\nButton: Shop now",
    );
    accounts.mockResolvedValue([account]);
    files.mockResolvedValue(new Map([["m1", piece]]));
    approved.mockResolvedValue({
      id: "s1",
      plan: {
        ...plan,
        calendar: [{ id: "m1", channel: "meta_ads", title: "Spring" }],
      },
    });
  });
  it("keeps Markdown sections and unrelated notes out of Meta ad fields", async () => {
    readPiece.mockResolvedValueOnce(
      [
        "**Primary text:** Meet your team",
        "Pick a time.",
        "## Production",
        "Keep this private.",
        "Headline: Book a demo",
        "Internal note",
        "Description: Reserve a slot",
        "Free this month.",
        "Audience notes: Founders",
        "Do not publish.",
        "Button: Book now",
        "More instructions",
        "Destination URL: https://acme.de/demo",
        "Draft only",
      ].join("\n"),
    );
    const { preview } = await previewCmoMetaAd(target, "m1");
    expect(preview).toMatchObject({
      primary: "Meet your team\nPick a time.",
      headline: "Book a demo",
      description: "Reserve a slot\nFree this month.",
      button: "BOOK_NOW",
    });
    expect(new URL(preview.url).pathname).toBe("/demo");
  });
  it.each(["---", "***", "_ _ _"])(
    "ends multi-line Meta copy at %s",
    async (rule) => {
      readPiece.mockResolvedValueOnce(
        ["Headline: Demo", "Primary text: Book now", rule, "Design notes"].join(
          "\n",
        ),
      );
      expect((await previewCmoMetaAd(target, "m1")).preview.primary).toBe(
        "Book now",
      );
    },
  );
  it.each(["meta_ads", "meta", "ads"])(
    "links the reviewed %s package and never starts spending",
    async (channel) => {
      approved.mockResolvedValue({
        id: "s1",
        plan: { ...plan, calendar: [{ id: "m1", channel, title: "Spring" }] },
      });
      const { preview } = await previewCmoMetaAd(target, "m1");
      expect(preview).toMatchObject({
        country: "DE",
        language: "de",
        headline: "Autumn",
        primary: "Order today",
        button: "SHOP_NOW",
        maxDaily: 10,
      });
      expect(preview.url).toContain("utm_content=m1");
      const result = await createCmoMetaCampaign({
        ...request,
        revision: preview.revision,
      });
      expect(result).toEqual({
        accountId: "acc-meta",
        campaignId: "camp-meta-1",
      });
      // Must stay PAUSED: never auto-activated.
      expect(updateCampaign).not.toHaveBeenCalled();
      expect(campaigns).not.toHaveBeenCalled();
      expect(fileUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metaPackage: { campaignId: "camp-meta-1" },
          }),
        }),
      );
    },
  );
  // Prisma 8 answers null where Prisma 7 throws.
  it("reports a paused campaign when the piece was linked in the meantime", async () => {
    approved.mockResolvedValue({
      id: "s1",
      plan: {
        ...plan,
        calendar: [{ id: "m1", channel: "meta", title: "Spring" }],
      },
    });
    const { preview } = await previewCmoMetaAd(target, "m1");
    fileUpdate.mockResolvedValueOnce(null);
    await expect(
      createCmoMetaCampaign({ ...request, revision: preview.revision }),
    ).rejects.toThrow(/paused in Meta/);
  });
  it("refuses stale copy, missing media, unrelated entries and duplicates", async () => {
    await expect(createCmoMetaCampaign(request)).rejects.toThrow(/changed/);
    await expect(
      createCmoMetaCampaign({ ...request, entryId: "other" }),
    ).rejects.toThrow(/not written/);
    files.mockResolvedValue(new Map([["m1", { ...piece, media: [] }]]));
    await expect(createCmoMetaCampaign(request)).rejects.toThrow(
      /picture or video/,
    );
    files.mockResolvedValue(
      new Map([["m1", { ...piece, adCampaign: { campaignId: "duplicate" } }]]),
    );
    await expect(createCmoMetaCampaign(request)).rejects.toThrow(
      /already exists/,
    );
    expect(fileUpdate).not.toHaveBeenCalled();
  });
  it("requires owner, connected account, currency and the exact cap", async () => {
    mayApprove.mockResolvedValueOnce(false);
    await expect(createCmoMetaCampaign(request)).rejects.toThrow(
      /owner or admin/,
    );
    accounts.mockResolvedValueOnce([]);
    await expect(createCmoMetaCampaign(request)).rejects.toThrow(
      /Connect a Meta/,
    );
    // A US dollar strategy budget is the managed one, never Meta's.
    adAccountFind.mockResolvedValueOnce({
      currency: "USD",
      monthlyBudget: null,
    });
    await expect(createCmoMetaCampaign(request)).rejects.toThrow(
      /Meta ad account has no budget/,
    );
    // The account's own budget wins over the strategy's old one: 4 a day.
    adAccountFind.mockResolvedValueOnce({
      currency: "EUR",
      monthlyBudget: 120,
    });
    await expect(createCmoMetaCampaign(request)).rejects.toThrow(/exceeds/);
    adAccountFind.mockResolvedValueOnce({ currency: "EUR", monthlyBudget: 0 });
    await expect(createCmoMetaCampaign(request)).rejects.toThrow(
      /Meta ad account has no budget/,
    );
    await expect(
      createCmoMetaCampaign({ ...request, dailyBudget: 10.001 }),
    ).rejects.toThrow(/exceeds/);
    expect(fileUpdate).not.toHaveBeenCalled();
  });
  it("launches a budget equal to the limit", async () => {
    // 60.30 a month is 2.01 a day, which a float ceiling reads as more.
    adAccountFind.mockResolvedValue({ currency: "EUR", monthlyBudget: 60.3 });
    const { preview } = await previewCmoMetaAd(target, "m1");
    expect(preview.maxDaily).toBe(2.01);
    const dailyBudget = 2.01;
    campaigns.mockResolvedValue({
      campaigns: [{ id: "22", status: "PAUSED", dailyBudget }],
    });
    findPackage.mockResolvedValue({
      metaPackage: {
        preview,
        campaignId: "22",
        adSetId: "33",
        creativeId: "44",
        adId: "55",
        pageId: "42",
        dailyBudget,
      },
    });
    await setCmoAdCampaignStatus({
      ...target,
      accountId: account.id,
      campaignId: "22",
      status: "ACTIVE",
    });
    expect(launchPackage).toHaveBeenCalled();
  });
  it("launches only a linked package with room under the shared cap", async () => {
    const { preview } = await previewCmoMetaAd(target, "m1");
    const campaign = { id: "22", status: "PAUSED", dailyBudget: 5 };
    const pack = {
      preview,
      campaignId: "22",
      adSetId: "33",
      creativeId: "44",
      adId: "55",
      pageId: "42",
      dailyBudget: 5,
    };
    const launch = () =>
      setCmoAdCampaignStatus({
        ...target,
        accountId: account.id,
        campaignId: "22",
        status: "ACTIVE",
      });
    const other = { id: "11", status: "ACTIVE", dailyBudget: 5 };
    campaigns.mockResolvedValue({ campaigns: [campaign, other] });
    findPackage
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ metaPackage: { ...pack, dailyBudget: 4 } })
      .mockResolvedValue({ metaPackage: pack });
    await expect(launch()).rejects.toThrow(/Ads Manager/);
    await expect(launch()).rejects.toThrow(/Ads Manager/);
    other.dailyBudget = 5.01;
    await expect(launch()).rejects.toThrow(/Meta budget allows EUR 10.00/);
    // Managed Google campaigns spend the managed budget, not this one.
    expect(managedCampaigns).not.toHaveBeenCalled();
    expect(launchPackage).not.toHaveBeenCalled();
    other.dailyBudget = 5;
    await launch();
    expect(launchPackage).toHaveBeenCalledWith(
      expect.objectContaining({ currency: "EUR", adAccountId: "act_1" }),
      pack,
    );
    expect(updateCampaign).not.toHaveBeenCalled();
  });

  it("never treats an unknown daily budget as free", async () => {
    campaigns.mockResolvedValue({
      campaigns: [{ id: "42", status: "PAUSED", dailyBudget: null }],
    });
    await expect(
      setCmoAdCampaignStatus({
        ...target,
        accountId: "acc-meta",
        campaignId: "42",
        status: "ACTIVE",
      }),
    ).rejects.toThrow();
    expect(updateCampaign).not.toHaveBeenCalled();
  });
});

describe("the Meta ad account's own budget", () => {
  const set = { ...target, accountId: "acc-meta", monthly: 250 };

  it("reads the account's budget, and an old strategy budget only in its currency", () => {
    const old = { ads: { ...plan.ads, setByOwner: true } };
    const eur = { currency: "eur", monthlyBudget: null };
    const usd = { ads: { ...usdPlan.ads, setByOwner: true } };
    expect(metaMonthlyBudget(eur, old)).toBe(300);
    expect(metaMonthlyBudget({ ...eur, monthlyBudget: 0 }, old)).toBe(0);
    expect(metaMonthlyBudget({ ...eur, monthlyBudget: "120.50" }, old)).toBe(
      120.5,
    );
    expect(metaMonthlyBudget({ ...eur, currency: "GBP" }, old)).toBe(0);
    // US dollars are the managed budget, never Meta's.
    expect(
      metaMonthlyBudget({ currency: "USD", monthlyBudget: null }, usd),
    ).toBe(0);
    expect(metaMonthlyBudget(eur, null)).toBe(0);
    expect(managedMonthlyBudget(usd)).toBe(usdPlan.ads.monthly);
    expect(managedMonthlyBudget(old)).toBe(0);
    expect(managedMonthlyBudget(null)).toBe(0);
  });

  it("stores the owner's budget on the account, and writes no strategy", async () => {
    adAccountUpdateMany.mockResolvedValue({ count: 1 });
    await setCmoMetaAdBudget(set);
    expect(adAccountUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "acc-meta",
        projectId: target.projectId,
        provider: "meta_ads",
      },
      data: { monthlyBudget: 250 },
    });
    expect(strategyUpdate).not.toHaveBeenCalled();
  });

  it("stamps the account's budget, and an approved plan's only without one", async () => {
    adAccountFind.mockResolvedValue({ currency: "EUR", monthlyBudget: 250 });
    await expect(metaBudgetStamp(target.projectId)).resolves.toEqual({
      monthly: 250,
      currency: "EUR",
    });
    expect(approved).not.toHaveBeenCalled();
    // No budget of its own: the approved plan's, never a draft's.
    adAccountFind.mockResolvedValue({ currency: "EUR", monthlyBudget: null });
    approved.mockResolvedValue({ id: "version-1", plan });
    await expect(metaBudgetStamp(target.projectId)).resolves.toEqual({
      monthly: 300,
      currency: "EUR",
    });
    approved.mockResolvedValue(null);
    await expect(metaBudgetStamp(target.projectId)).resolves.toBeUndefined();
    adAccountFind.mockResolvedValue(null);
    await expect(metaBudgetStamp(target.projectId)).resolves.toBeUndefined();
  });

  it("is the owner's or an admin's to set, on a Meta account of this Project", async () => {
    mayApprove.mockResolvedValueOnce(false);
    await expect(setCmoMetaAdBudget(set)).rejects.toThrow(/owner or admin/);
    expect(adAccountUpdateMany).not.toHaveBeenCalled();
    adAccountUpdateMany.mockResolvedValue({ count: 0 });
    await expect(setCmoMetaAdBudget(set)).rejects.toThrow(/not found/);
    expect(strategyUpdate).not.toHaveBeenCalled();
  });
});
