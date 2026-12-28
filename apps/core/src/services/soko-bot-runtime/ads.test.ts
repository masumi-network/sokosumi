import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRefusedNetworkScope } from "@/lib/db/network-scope";

const mocks = vi.hoisted(() => ({
  listProjectAdAccounts: vi.fn(),
  listProjectAdCampaigns: vi.fn(),
  getProjectAdCampaignDetails: vi.fn(),
  listManagedCampaigns: vi.fn(),
  resolveManagedTargeting: vi.fn(),
  listProjectAdLanguages: vi.fn(),
  managedReportingAccount: vi.fn(),
  isTestCopyProject: vi.fn(),
  getProjectAdMarketProfile: vi.fn(),
  requireAdsAccess: vi.fn(),
  resolveAdImages: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {},
}));
vi.mock("@/services/project-ad-accounts.service", () => ({
  createProjectAdCampaign: vi.fn(),
  deleteProjectAdCampaign: vi.fn(),
  editProjectAdCampaign: vi.fn(),
  getProjectAdCampaignDetails: mocks.getProjectAdCampaignDetails,
  listProjectAdAccounts: mocks.listProjectAdAccounts,
  listProjectAdCampaigns: mocks.listProjectAdCampaigns,
  listProjectAdLanguages: mocks.listProjectAdLanguages,
  searchProjectAdLocations: vi.fn(),
  updateProjectAdCampaign: vi.fn(),
}));
vi.mock("@/services/cmo-ad-tuning.service", () => ({
  managedReportingAccount: mocks.managedReportingAccount,
  storedSearchReviews: async () => [],
  reviewSummary: vi.fn(),
}));
vi.mock("@/services/cmo-managed-campaign.service", () => ({
  listManagedCampaigns: mocks.listManagedCampaigns,
  resolveManagedTargeting: mocks.resolveManagedTargeting,
}));
vi.mock("@/services/project-test-copy", async (original) => ({
  ...(await original<typeof import("@/services/project-test-copy")>()),
  isTestCopyProject: mocks.isTestCopyProject,
}));
vi.mock("@/services/project-ad-market.service", () => ({
  getProjectAdMarketProfile: mocks.getProjectAdMarketProfile,
  listProjectAdMarketKeywords: vi.fn(),
}));

import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRefusedUnsentError,
} from "../soko-bot-runtime.service";
import { adSettingsPageLabel, executeAdsTool } from "./ads";

// Meta ads are off (META_ADS_OFFERED); these cover the flow for when it is on.
vi.mock("@sokosumi/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/utils")>()),
  META_ADS_OFFERED: true,
}));

const PROJECT_ID = "01960001-0001-7001-8001-000000000010";
const META_ACCOUNT_ID = "01960001-0001-7001-8001-000000000020";

const SEARCH_SPEC = {
  type: "SEARCH" as const,
  locationIds: ["1003854"],
  languageIds: ["1001"],
  finalUrl: "https://example.com/launch",
  keywords: [{ text: "example product", matchType: "PHRASE" as const }],
  headlines: ["Try it today", "Simple setup", "Clear pricing"],
  descriptions: ["Get started in minutes.", "Built for fast teams."],
};

function makeAuthorized(versionId: string | null): AuthorizedSokoBotRuntime {
  return {
    scope: createRefusedNetworkScope(new Error("unused in unit test")),
    provenance: { network: "mainnet" },
    turn: {
      id: "turn-1",
      sokoBotId: "bot-1",
      actingUserId: "user-1",
      requestedByUserId: "user-1",
      workspaceId: "ws-1",
      eveSessionId: "session-1",
      versionId,
      source: "CHAT",
      chainDepth: 0,
    },
    classificationConfidence: 1,
    grant: {
      issuer: "core",
      audience: "runtime",
      subject: "bot-1",
      jwtId: "jwt-1",
      sessionId: "session-1",
      turnId: "turn-1",
      contextSnapshotId: "snap-1",
      memoryRevisionId: null,
      memoryVersion: 0,
      capabilities: [
        "list_ad_accounts",
        "get_market_keywords",
        "create_ad_campaign",
        "edit_ad_campaign",
      ],
      issuedAt: 0,
      expiresAt: 60,
      userId: "user-1",
      workspaceId: "ws-1",
      sokoBotId: "bot-1",
    },
    toolCallLimit: 25,
    reader: {
      userId: "user-1",
      audience: "OWNER",
      sharedScope: null,
    },
  };
}

function makeRuntime() {
  return {
    requireAdsAccess: mocks.requireAdsAccess,
    resolveAdImages: mocks.resolveAdImages,
  };
}

function makeCall(
  capability:
    | "list_ad_accounts"
    | "list_ad_campaigns"
    | "get_ad_campaign"
    | "find_ad_targeting"
    | "update_ad_campaign"
    | "delete_ad_campaign"
    | "get_market_keywords"
    | "create_ad_campaign"
    | "edit_ad_campaign",
  input: Record<string, unknown>,
): ExecuteSokoBotToolInput {
  return {
    capability,
    input,
    sessionId: "session-1",
    turnId: "turn-1",
    toolCallId: `call-${capability}`,
  };
}

describe("adSettingsPageLabel", () => {
  it("returns Channels page for CMO versions and Ads page for personal, missing, or unknown versions", () => {
    expect(adSettingsPageLabel("cmo-v30")).toBe("Channels page");
    expect(adSettingsPageLabel("v40")).toBe("Ads page");
    expect(adSettingsPageLabel("v42")).toBe("Ads page");
    expect(adSettingsPageLabel(null)).toBe("Ads page");
    expect(adSettingsPageLabel(undefined)).toBe("Ads page");
    expect(adSettingsPageLabel("unknown-v99")).toBe("Ads page");
  });
});

describe("executeAdsTool profile-specific messages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdsAccess.mockResolvedValue({
      id: "ws-1",
      organizationId: null,
    });
    mocks.listProjectAdAccounts.mockResolvedValue([]);
    mocks.managedReportingAccount.mockResolvedValue(null);
    mocks.isTestCopyProject.mockResolvedValue(false);
    mocks.getProjectAdMarketProfile.mockResolvedValue(null);
  });

  it("uses CMO-accurate wording across all four ad tool messages", async () => {
    const authorized = makeAuthorized("cmo-v30");
    const runtime = makeRuntime();

    const emptyAccounts = await executeAdsTool(
      runtime,
      makeCall("list_ad_accounts", { projectId: PROJECT_ID }),
      authorized,
    );
    expect(emptyAccounts).toEqual({
      accounts: [],
      note: "The owner can set up managed Google Ads in CMO or connect Meta Ads on the Channels page.",
    });

    const emptyMarket = await executeAdsTool(
      runtime,
      makeCall("get_market_keywords", { projectId: PROJECT_ID }),
      authorized,
    );
    expect(emptyMarket).toEqual({
      keywords: [],
      note: "No Market profile is set for this Project; keyword numbers are not set up yet.",
    });

    mocks.listProjectAdAccounts.mockResolvedValue([
      {
        id: META_ACCOUNT_ID,
        provider: "meta_ads",
        externalAccountId: "act_123",
        name: "Meta Account",
        currency: "USD",
      },
    ]);

    await expect(
      executeAdsTool(
        runtime,
        makeCall("create_ad_campaign", {
          projectId: PROJECT_ID,
          accountId: META_ACCOUNT_ID,
          name: "Launch",
          dailyBudget: 25,
          google: SEARCH_SPEC,
        }),
        authorized,
      ),
    ).rejects.toThrow(
      new SokoBotRefusedUnsentError("Only the owner can change an ad in CMO."),
    );

    await expect(
      executeAdsTool(
        runtime,
        makeCall("edit_ad_campaign", {
          projectId: PROJECT_ID,
          accountId: META_ACCOUNT_ID,
          campaignId: "123",
          name: "Launch",
          dailyBudget: 25,
          google: SEARCH_SPEC,
        }),
        authorized,
      ),
    ).rejects.toThrow(
      new SokoBotRefusedUnsentError("Only the owner can change an ad in CMO."),
    );
  });

  const managed = {
    id: "01960001-0001-7001-8001-000000000030",
    platformAdAccountId: "1234567890",
    provider: "google_ads",
    name: "Managed Google Ads",
    currency: "USD",
  };
  const legacy = {
    id: "01960001-0001-7001-8001-000000000040",
    provider: "google_ads",
    externalAccountId: "555",
    name: "Legacy",
    currency: "EUR",
  };
  const meta = {
    id: META_ACCOUNT_ID,
    provider: "meta_ads",
    externalAccountId: "act_123",
    name: "Meta",
    currency: "EUR",
  };
  const campaign = {
    id: "456",
    name: "Search",
    status: "PAUSED",
    reviewStatus: "in_review",
    dailyBudget: 15,
  };
  function cmo(
    capability: Parameters<typeof makeCall>[0],
    params: Record<string, unknown> = {},
  ) {
    return executeAdsTool(
      makeRuntime(),
      makeCall(capability, { projectId: PROJECT_ID, ...params }),
      makeAuthorized("cmo-v30"),
    );
  }

  it("uses only the private managed Google account alongside Meta and omits provider identifiers", async () => {
    mocks.listProjectAdAccounts.mockResolvedValue([legacy, meta]);
    mocks.managedReportingAccount.mockResolvedValue(managed);
    mocks.listManagedCampaigns.mockResolvedValue([
      { ...campaign, providerId: "private-record" },
    ]);
    expect(await cmo("list_ad_accounts")).toEqual({
      accounts: [
        {
          id: managed.id,
          provider: "google_ads",
          name: managed.name,
          currency: "USD",
        },
        meta,
      ],
    });
    expect(
      await cmo("list_ad_campaigns", {
        accountId: managed.id,
        range: "LAST_7_DAYS",
      }),
    ).toMatchObject({
      campaigns: [campaign],
      currency: "USD",
      range: "LAST_7_DAYS",
    });
    expect(mocks.listManagedCampaigns).toHaveBeenCalledWith(
      managed.platformAdAccountId,
      "LAST_7_DAYS",
    );
    const detail = await cmo("get_ad_campaign", {
      accountId: managed.id,
      campaignId: campaign.id,
    });
    expect(detail).toMatchObject({
      campaign: { ...campaign, currency: "USD", editable: false },
    });
    expect(JSON.stringify(detail)).not.toContain("private-record");
    await expect(
      cmo("get_ad_campaign", { accountId: managed.id, campaignId: "777" }),
    ).rejects.toThrow("Campaign not found");
    expect(mocks.listProjectAdCampaigns).not.toHaveBeenCalled();
    expect(mocks.getProjectAdCampaignDetails).not.toHaveBeenCalled();
  });

  it("never falls through to a legacy Google provider for explicit or unknown account ids", async () => {
    mocks.listProjectAdAccounts.mockResolvedValue([legacy]);
    mocks.managedReportingAccount.mockResolvedValue(managed);
    await expect(
      cmo("list_ad_campaigns", { accountId: legacy.id }),
    ).rejects.toThrow("Ad account not found");
    await expect(
      cmo("get_ad_campaign", { accountId: legacy.id, campaignId: "456" }),
    ).rejects.toThrow("Ad account not found");
    await expect(
      cmo("find_ad_targeting", { accountId: legacy.id }),
    ).rejects.toThrow("Ad account not found");
    mocks.isTestCopyProject.mockResolvedValue(true);
    await expect(
      cmo("list_ad_campaigns", { accountId: managed.id }),
    ).rejects.toThrow("Ad account not found");
    expect(mocks.listManagedCampaigns).not.toHaveBeenCalled();
    expect(mocks.listProjectAdCampaigns).not.toHaveBeenCalled();
    expect(mocks.getProjectAdCampaignDetails).not.toHaveBeenCalled();
    expect(mocks.listProjectAdLanguages).not.toHaveBeenCalled();
  });

  it("resolves one managed location without reading a legacy language list", async () => {
    mocks.managedReportingAccount.mockResolvedValue(managed);
    mocks.resolveManagedTargeting.mockResolvedValue({
      locationIds: ["US"],
      locationType: "country",
    });
    expect(
      await cmo("find_ad_targeting", {
        accountId: managed.id,
        locationQuery: "United States",
      }),
    ).toMatchObject({
      locations: [{ id: "US", targetType: "country" }],
    });
    expect(mocks.resolveManagedTargeting).toHaveBeenCalledWith(
      managed.platformAdAccountId,
      { location: "United States" },
    );
    expect(mocks.listProjectAdLanguages).not.toHaveBeenCalled();
  });

  it("checks workspace access before looking up the private managed account", async () => {
    mocks.listProjectAdAccounts.mockRejectedValueOnce(
      new Error("Project not found"),
    );
    await expect(
      cmo("get_ad_campaign", { accountId: managed.id, campaignId: "456" }),
    ).rejects.toThrow("Project not found");
    expect(mocks.managedReportingAccount).not.toHaveBeenCalled();
    expect(mocks.listManagedCampaigns).not.toHaveBeenCalled();
  });

  it("leaves CMO Meta reporting and personal Google reporting on the existing route", async () => {
    mocks.listProjectAdAccounts.mockResolvedValue([legacy, meta]);
    mocks.listProjectAdCampaigns.mockResolvedValue({
      campaigns: [campaign],
      range: "LAST_30_DAYS",
      currency: "EUR",
    });
    expect(
      await cmo("list_ad_campaigns", { accountId: meta.id }),
    ).toMatchObject({ campaigns: [campaign], currency: "EUR" });
    const personal = await executeAdsTool(
      makeRuntime(),
      makeCall("list_ad_campaigns", {
        projectId: PROJECT_ID,
        accountId: legacy.id,
      }),
      makeAuthorized("v42"),
    );
    expect(personal).toMatchObject({
      campaigns: [
        { ...campaign, link: expect.stringContaining("/ads/campaigns/456") },
      ],
    });
    expect(mocks.listProjectAdCampaigns).toHaveBeenCalledTimes(2);
    expect(mocks.listManagedCampaigns).not.toHaveBeenCalled();
  });

  it.each(["update_ad_campaign", "delete_ad_campaign"] as const)(
    "blocks %s even for a managed account",
    async (capability) => {
      await expect(
        cmo(capability, {
          accountId: managed.id,
          campaignId: "456",
          status: "ACTIVE",
        }),
      ).rejects.toThrow("Only the owner");
      expect(mocks.managedReportingAccount).not.toHaveBeenCalled();
    },
  );

  it.each(["v40", "v42", null, "unknown-v99"] as const)(
    "keeps Ads page wording for non-CMO version %s across all four ad tool messages",
    async (versionId) => {
      const authorized = makeAuthorized(versionId);
      const runtime = makeRuntime();

      const emptyAccounts = await executeAdsTool(
        runtime,
        makeCall("list_ad_accounts", { projectId: PROJECT_ID }),
        authorized,
      );
      expect(emptyAccounts).toEqual({
        accounts: [],
        note: "No ad account is connected to this Project. A person connects one on the Ads page; you never connect Google Ads or Meta Ads yourself.",
      });

      const emptyMarket = await executeAdsTool(
        runtime,
        makeCall("get_market_keywords", { projectId: PROJECT_ID }),
        authorized,
      );
      expect(emptyMarket).toEqual({
        keywords: [],
        note: "No Market profile is set for this Project. A person sets one on the Ads page's Market tab.",
      });

      mocks.listProjectAdAccounts.mockResolvedValue([
        {
          id: META_ACCOUNT_ID,
          provider: "meta_ads",
          externalAccountId: "act_123",
          name: "Meta Account",
          currency: "USD",
        },
      ]);

      await expect(
        executeAdsTool(
          runtime,
          makeCall("create_ad_campaign", {
            projectId: PROJECT_ID,
            accountId: META_ACCOUNT_ID,
            name: "Launch",
            dailyBudget: 25,
            google: SEARCH_SPEC,
          }),
          authorized,
        ),
      ).rejects.toThrow(
        new SokoBotRefusedUnsentError(
          "Meta campaigns can be created on the Ads page",
        ),
      );

      await expect(
        executeAdsTool(
          runtime,
          makeCall("edit_ad_campaign", {
            projectId: PROJECT_ID,
            accountId: META_ACCOUNT_ID,
            campaignId: "123",
            name: "Launch",
            dailyBudget: 25,
            google: SEARCH_SPEC,
          }),
          authorized,
        ),
      ).rejects.toThrow(
        new SokoBotRefusedUnsentError(
          "Meta campaigns are edited on the Ads page",
        ),
      );
    },
  );
});
