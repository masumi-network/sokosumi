import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRefusedNetworkScope } from "@/lib/db/network-scope";

const mocks = vi.hoisted(() => ({
  listProjectAdAccounts: vi.fn(),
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
  getProjectAdCampaignDetails: vi.fn(),
  listProjectAdAccounts: mocks.listProjectAdAccounts,
  listProjectAdCampaigns: vi.fn(),
  listProjectAdLanguages: vi.fn(),
  searchProjectAdLocations: vi.fn(),
  updateProjectAdCampaign: vi.fn(),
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
      note: "No ad account is connected to this Project. A person connects one on the Channels page; you never connect Google Ads or Meta Ads yourself.",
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
      new SokoBotRefusedUnsentError(
        "Meta campaigns are not created with this tool; manage them in Meta Ads Manager.",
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
        "Meta campaigns are not edited with this tool; manage them in Meta Ads Manager.",
      ),
    );
  });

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
