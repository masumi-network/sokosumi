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
}));

const { findPackage, launchPackage } = vi.hoisted(() => ({
  findPackage: vi.fn(),
  launchPackage: vi.fn(),
}));
const verifyCurrency = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ads/google-ads", () => ({
  verifyGoogleCurrency: verifyCurrency,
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
vi.mock("@/lib/db/prisma", () => ({
  default: {
    marketingStrategyFile: { update: fileUpdate, findFirst: findPackage },
    projectAdConnection: { findUnique: adConnectionFind },
    projectAdAccount: { count: adAccountCount },
  },
}));
vi.mock("@/services/cmo-cuso.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-cuso.service")>()),
  requireCuso: vi.fn(async () => ({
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
  previewCmoMetaAd,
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

  it("checks Google's actual billing currency before launch", async () => {
    verifyCurrency.mockRejectedValueOnce(new Error("different currency"));
    await expect(
      launchCmoSearchAd({
        projectId: "project-1",
        userId: "user-1",
        entryId: "ad-1",
      }),
    ).rejects.toThrow("different currency");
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
    accounts.mockResolvedValueOnce([{ ...account, currency: "USD" }]);
    await expect(createCmoMetaCampaign(request)).rejects.toThrow(
      /bills in USD/,
    );
    await expect(
      createCmoMetaCampaign({ ...request, dailyBudget: 10.001 }),
    ).rejects.toThrow(/exceeds/);
    expect(fileUpdate).not.toHaveBeenCalled();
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
    await expect(launch()).rejects.toThrow(/strategy allows/);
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
