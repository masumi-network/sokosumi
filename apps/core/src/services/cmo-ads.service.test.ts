import { beforeEach, describe, expect, it, vi } from "vitest";

const {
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
} = vi.hoisted(() => ({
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
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    marketingStrategyFile: { update: fileUpdate },
    projectAdConnection: { findUnique: adConnectionFind },
    projectAdAccount: { count: adAccountCount },
  },
}));
vi.mock("@/services/cmo-cuso.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-cuso.service")>()),
  requireCuso: vi.fn(async () => ({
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
  listMarketingStrategyFiles: files,
  mayApproveMarketingStrategy: mayApprove,
  parseMarketingPlan: (plan: unknown) => plan,
}));
vi.mock("@/services/project-ad-accounts.service", () => ({
  attachProjectAdAccounts: attach,
  createProjectAdCampaign: createCampaign,
  finalizeProjectAdConnection: finalize,
  initiateProjectAdConnection: vi.fn(),
  listProjectAdAccounts: accounts,
  listProjectAdCampaigns: campaigns,
  listProjectAdConnectionChoices: vi.fn(),
  listProjectAdLanguages: vi.fn(async () => ({
    languages: [{ id: "1001", code: "de", name: "German" }],
  })),
  searchProjectAdLocations: vi.fn(async () => ({
    locations: [{ id: "2276", name: "Germany" }],
  })),
  updateProjectAdCampaign: updateCampaign,
}));

import {
  cmoMaxCpc,
  connectCmoAds,
  createCmoMetaCampaign,
  finalizeCmoAds,
  launchCmoSearchAd,
  setCmoAdCampaignStatus,
} from "./cmo-ads.service";
import { CmoConflictError, CmoForbiddenError } from "./cmo-cuso.service";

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

const testCopy = vi.hoisted(() => ({ is: vi.fn(async () => false) }));
vi.mock("@/services/project-test-copy", async (original) => ({
  ...(await original<typeof import("@/services/project-test-copy")>()),
  isTestCopyProject: testCopy.is,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mayApprove.mockResolvedValue(true);
  approved.mockResolvedValue({ id: "version-1", plan });
  files.mockResolvedValue(
    new Map([
      ["ad-1", { fileId: "file-1", media: [], searchAd, adCampaign: null }],
    ]),
  );
  accounts.mockResolvedValue([google]);
  campaigns.mockResolvedValue({ campaigns: [] });
  createCampaign.mockResolvedValue({ id: "campaign-1" });
});

describe("launching a search ad", () => {
  it("builds the Google campaign from Cuso's parts, keeps it, then starts it", async () => {
    await launchCmoSearchAd({
      projectId: "project-1",
      userId: "user-1",
      entryId: "ad-1",
    });

    expect(createCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: "account-1",
        name: "Address check ad (CMO)",
        dailyBudget: 10,
        google: expect.objectContaining({
          type: "SEARCH",
          locationIds: ["2276"],
          languageIds: ["1001"],
          finalUrl: "https://rst.de/check",
          keywords: [{ text: "fixed wireless internet", matchType: "PHRASE" }],
          // A third of the 10 EUR day: a few clicks never spend it all.
          maxCpc: 3.33,
          negativeKeywords: expect.arrayContaining(["jobs", "torrent"]),
        }),
      }),
    );
    expect(fileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { adAccountId: "account-1", adCampaignId: "campaign-1" },
      }),
    );
    expect(updateCampaign).toHaveBeenCalledWith(
      expect.objectContaining({ campaignId: "campaign-1", status: "ACTIVE" }),
    );
  });

  it("refuses an ad that does not say where it runs, before spending", async () => {
    files.mockResolvedValue(
      new Map([
        [
          "ad-1",
          {
            fileId: "file-1",
            media: [],
            searchAd: { ...searchAd, location: undefined },
            adCampaign: null,
          },
        ],
      ]),
    );
    await expect(
      launchCmoSearchAd({
        projectId: "project-1",
        userId: "user-1",
        entryId: "ad-1",
      }),
    ).rejects.toThrow(/does not say where it runs/);
    expect(createCampaign).not.toHaveBeenCalled();
  });

  it("keeps Cuso's click ceiling when it is lower than a third of the day", () => {
    expect(cmoMaxCpc(10, 1.5)).toBe(1.5);
    expect(cmoMaxCpc(10, 8)).toBe(3.33);
    expect(cmoMaxCpc(10)).toBe(3.33);
  });

  it("refuses past the plan's daily ad budget and spends nothing", async () => {
    campaigns.mockResolvedValue({
      campaigns: [{ id: "other", status: "ACTIVE", dailyBudget: 5 }],
    });
    await expect(
      launchCmoSearchAd({
        projectId: "project-1",
        userId: "user-1",
        entryId: "ad-1",
      }),
    ).rejects.toThrow(/strategy allows EUR 10.00/);
    expect(createCampaign).not.toHaveBeenCalled();
  });

  it("refuses an ad account that bills in another currency", async () => {
    accounts.mockResolvedValue([{ ...google, currency: "USD" }]);
    await expect(
      launchCmoSearchAd({
        projectId: "project-1",
        userId: "user-1",
        entryId: "ad-1",
      }),
    ).rejects.toBeInstanceOf(CmoConflictError);
  });

  it("never connects, launches or starts an ad on a test copy", async () => {
    testCopy.is.mockResolvedValue(true);
    const target = { projectId: "project-1", userId: "user-1" };

    await expect(
      launchCmoSearchAd({ ...target, entryId: "ad-1" }),
    ).rejects.toThrow("A test copy sends nothing at once");
    await expect(
      setCmoAdCampaignStatus({
        ...target,
        accountId: "account-1",
        campaignId: "campaign-1",
        status: "ACTIVE",
      }),
    ).rejects.toBeInstanceOf(CmoConflictError);
    await expect(
      connectCmoAds({
        ...target,
        provider: "google_ads",
        returnUrl: "https://app.cmo.xyz/ads/callback",
      }),
    ).rejects.toThrow("A test copy sends nothing at once");
    expect(createCampaign).not.toHaveBeenCalled();
    expect(updateCampaign).not.toHaveBeenCalled();
    testCopy.is.mockResolvedValue(false);
  });

  it("is only for owners and admins", async () => {
    mayApprove.mockResolvedValueOnce(false);
    await expect(
      launchCmoSearchAd({
        projectId: "project-1",
        userId: "user-1",
        entryId: "ad-1",
      }),
    ).rejects.toBeInstanceOf(CmoForbiddenError);
  });
});

describe("starting a paused campaign", () => {
  it("counts its own budget once, not twice", async () => {
    campaigns.mockResolvedValue({
      campaigns: [{ id: "campaign-1", status: "ACTIVE", dailyBudget: 10 }],
    });
    await setCmoAdCampaignStatus({
      projectId: "project-1",
      userId: "user-1",
      accountId: "account-1",
      campaignId: "campaign-1",
      status: "ACTIVE",
    });
    expect(updateCampaign).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ACTIVE" }),
    );
  });

  it("pauses without checking the budget", async () => {
    approved.mockResolvedValue(null);
    await setCmoAdCampaignStatus({
      projectId: "project-1",
      userId: "user-1",
      accountId: "account-1",
      campaignId: "campaign-1",
      status: "PAUSED",
    });
    expect(updateCampaign).toHaveBeenCalled();
  });
});

describe("finishing an ad connection", () => {
  it("redeems the callback and attaches the only ad account", async () => {
    adConnectionFind.mockResolvedValue(null);
    finalize.mockResolvedValue({
      connection: { id: "connection-1" },
      availableAccounts: [{ externalAccountId: "123", name: "RST" }],
    });
    adAccountCount.mockResolvedValue(0);
    await expect(
      finalizeCmoAds({
        projectId: "project-1",
        userId: "user-1",
        connectionId: "ca_1",
        sessionUri: "https://composio/session",
      }),
    ).resolves.toEqual({ state: "connected" });
    expect(complete).toHaveBeenCalled();
    expect(attach).toHaveBeenCalledWith(
      expect.objectContaining({ externalAccountIds: ["123"] }),
    );
  });

  it("asks the owner to choose among several", async () => {
    adConnectionFind.mockResolvedValue({ id: "connection-1" });
    finalize.mockResolvedValue({
      connection: { id: "connection-1" },
      availableAccounts: [
        { externalAccountId: "1", name: "A" },
        { externalAccountId: "2", name: "B" },
      ],
    });
    adAccountCount.mockResolvedValue(0);
    const result = await finalizeCmoAds({
      projectId: "project-1",
      userId: "user-1",
      connectionId: "ca_1",
      sessionUri: null,
    });
    expect(result.state).toBe("choose");
    expect(complete).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });
});

describe("createCmoMetaCampaign", () => {
  it("creates a PAUSED Meta campaign linked to a calendar entry without activating or consuming Google budget room", async () => {
    mayApprove.mockResolvedValue(true);
    approved.mockResolvedValue({
      id: "strat-1",
      plan: {
        ads: { monthly: 600, currency: "EUR" },
        calendar: [{ id: "m1", channel: "meta_ads", title: "Spring offer" }],
      },
    });
    files.mockResolvedValue(
      new Map([
        ["m1", { fileId: "f1", media: [], searchAd: null, adCampaign: null }],
      ]),
    );
    accounts.mockResolvedValue([
      {
        id: "acc-meta",
        provider: "meta_ads",
        currency: "EUR",
        name: "Acme Meta",
      },
    ]);
    createCampaign.mockResolvedValue({ id: "camp-meta-1" });

    const res = await createCmoMetaCampaign({
      projectId: "project-1",
      userId: "user-1",
      entryId: "m1",
      objective: "OUTCOME_LEADS",
      dailyBudget: 15,
    });

    expect(res).toEqual({ accountId: "acc-meta", campaignId: "camp-meta-1" });
    expect(createCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: "acc-meta",
        name: "Spring offer (CMO)",
        dailyBudget: 15,
        objective: "OUTCOME_LEADS",
      }),
    );
    // Must stay PAUSED: never auto-activated.
    expect(updateCampaign).not.toHaveBeenCalled();
    expect(campaigns).not.toHaveBeenCalled();
    expect(fileUpdate).toHaveBeenCalledWith({
      where: {
        marketingStrategyId_entryId: {
          marketingStrategyId: "strat-1",
          entryId: "m1",
        },
      },
      data: { adAccountId: "acc-meta", adCampaignId: "camp-meta-1" },
    });
  });

  it("refuses daily budgets above the plan's daily cap or duplicate entry campaigns", async () => {
    mayApprove.mockResolvedValue(true);
    approved.mockResolvedValue({
      id: "strat-1",
      plan: {
        ads: { monthly: 300, currency: "EUR" },
        calendar: [{ id: "m1", channel: "meta_ads", title: "Spring offer" }],
      },
    });
    accounts.mockResolvedValue([
      {
        id: "acc-meta",
        provider: "meta_ads",
        currency: "EUR",
        name: "Acme Meta",
      },
    ]);
    await expect(
      createCmoMetaCampaign({
        projectId: "project-1",
        userId: "user-1",
        name: "Spring",
        objective: "OUTCOME_TRAFFIC",
        dailyBudget: 25,
      }),
    ).rejects.toThrow(/exceeds your strategy's/i);

    files.mockResolvedValue(
      new Map([
        [
          "m1",
          {
            fileId: "f1",
            media: [],
            searchAd: null,
            adCampaign: { accountId: "acc-meta", campaignId: "existing" },
          },
        ],
      ]),
    );
    await expect(
      createCmoMetaCampaign({
        projectId: "project-1",
        userId: "user-1",
        entryId: "m1",
        objective: "OUTCOME_TRAFFIC",
        dailyBudget: 5,
      }),
    ).rejects.toThrow(/already exists/i);
    expect(createCampaign).not.toHaveBeenCalled();
  });

  it("refuses non-owners, missing Meta account, currency mismatch, and non-Meta calendar entries", async () => {
    mayApprove.mockResolvedValue(false);
    await expect(
      createCmoMetaCampaign({
        projectId: "project-1",
        userId: "user-1",
        name: "Spring",
        objective: "OUTCOME_TRAFFIC",
        dailyBudget: 5,
      }),
    ).rejects.toThrow(/owner or admin/i);

    mayApprove.mockResolvedValue(true);
    approved.mockResolvedValue({
      id: "strat-1",
      plan: {
        ads: { monthly: 600, currency: "EUR" },
        calendar: [{ id: "g1", channel: "google_ads", title: "Search ad" }],
      },
    });
    accounts.mockResolvedValue([
      { id: "acc-g", provider: "google_ads", currency: "EUR", name: "Google" },
    ]);
    await expect(
      createCmoMetaCampaign({
        projectId: "project-1",
        userId: "user-1",
        name: "Spring",
        objective: "OUTCOME_TRAFFIC",
        dailyBudget: 5,
      }),
    ).rejects.toThrow(/Connect a Meta Ads account first/i);

    accounts.mockResolvedValue([
      { id: "acc-m", provider: "meta_ads", currency: "USD", name: "Meta USD" },
    ]);
    await expect(
      createCmoMetaCampaign({
        projectId: "project-1",
        userId: "user-1",
        name: "Spring",
        objective: "OUTCOME_TRAFFIC",
        dailyBudget: 5,
      }),
    ).rejects.toThrow(/bills in USD/i);

    accounts.mockResolvedValue([
      { id: "acc-m", provider: "meta_ads", currency: "EUR", name: "Meta EUR" },
    ]);
    files.mockResolvedValue(
      new Map([
        ["g1", { fileId: "f1", media: [], searchAd: null, adCampaign: null }],
      ]),
    );
    await expect(
      createCmoMetaCampaign({
        projectId: "project-1",
        userId: "user-1",
        entryId: "g1",
        objective: "OUTCOME_TRAFFIC",
        dailyBudget: 5,
      }),
    ).rejects.toThrow(/not written yet/i);
    expect(createCampaign).not.toHaveBeenCalled();
  });

  it("accepts legacy meta and ads calendar channel keys", async () => {
    mayApprove.mockResolvedValue(true);
    approved.mockResolvedValue({
      id: "strat-1",
      plan: {
        ads: { monthly: 600, currency: "EUR" },
        calendar: [{ id: "legacy-1", channel: "meta", title: "Legacy Meta" }],
      },
    });
    files.mockResolvedValue(
      new Map([
        [
          "legacy-1",
          { fileId: "f1", media: [], searchAd: null, adCampaign: null },
        ],
      ]),
    );
    accounts.mockResolvedValue([
      { id: "acc-meta", provider: "meta_ads", currency: "EUR", name: "Meta" },
    ]);
    createCampaign.mockResolvedValue({ id: "camp-legacy" });

    const res = await createCmoMetaCampaign({
      projectId: "project-1",
      userId: "user-1",
      entryId: "legacy-1",
      objective: "OUTCOME_AWARENESS",
      dailyBudget: 10,
    });
    expect(res).toEqual({ accountId: "acc-meta", campaignId: "camp-legacy" });
  });
});
