import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";

const mocks = vi.hoisted(() => ({
  chooseCmoAdAccount: vi.fn(),
  launchCmoSearchAd: vi.fn(),
  createCmoMetaCampaign: vi.fn(),
  setCmoAdCampaignStatus: vi.fn(),
  requireOverview: vi.fn(),
}));

vi.mock("@/services/cmo-ads.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-ads.service")>()),
  chooseCmoAdAccount: mocks.chooseCmoAdAccount,
  launchCmoSearchAd: mocks.launchCmoSearchAd,
  createCmoMetaCampaign: mocks.createCmoMetaCampaign,
  setCmoAdCampaignStatus: mocks.setCmoAdCampaignStatus,
}));

vi.mock("@/routes/v1/cmo/helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/routes/v1/cmo/helpers")>()),
  requireOverview: mocks.requireOverview,
}));

import mountChoose from "./accounts/post";
import mountStatus from "./campaigns/status/post";
import mountLaunch from "./launch/post";
import mountManagedGoogle from "./managed-google/post";
import mountCreateMeta from "./meta/post";

function createApp(role: string, firstPartyClient = true) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user-1",
      organizationId: null,
      role,
      authenticationMethod: "oauth",
      oauthClientId: "cmo-oauth-client",
      firstPartyClient,
    });
    return await next();
  });
  mountManagedGoogle(app);
  mountChoose(app);
  mountLaunch(app);
  mountCreateMeta(app);
  mountStatus(app);
  app.onError(errorHandler);
  return app;
}

describe("CMO Ads mutation routes propagate canAdminRestart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.chooseCmoAdAccount.mockResolvedValue(undefined);
    mocks.launchCmoSearchAd.mockResolvedValue(undefined);
    mocks.createCmoMetaCampaign.mockResolvedValue(undefined);
    mocks.setCmoAdCampaignStatus.mockResolvedValue(undefined);
    mocks.requireOverview.mockImplementation(
      async (_target: unknown, options?: { canAdminRestart?: boolean }) => ({
        projectId: PROJECT_ID,
        canAdminRestart: options?.canAdminRestart ?? false,
      }),
    );
  });

  it.each([
    ["managed-google", { action: "limit", monthlyCapCents: 10000 }],
    ["launch", { entryId: "article" }],
    ["campaigns/status", { accountId: ID, campaignId: "1", status: "ACTIVE" }],
  ] as const)(
    "refuses third-party OAuth for %s even with an admin role",
    async (path, body) => {
      const res = await createApp("admin", false).request(
        `/projects/${PROJECT_ID}/ads/${path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      expect(res.status).toBe(403);
      expect(mocks.launchCmoSearchAd).not.toHaveBeenCalled();
      expect(mocks.setCmoAdCampaignStatus).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "POST /ads/accounts",
      `/projects/${PROJECT_ID}/ads/accounts`,
      { adConnectionId: ID, externalAccountId: "1" },
    ],
    [
      "POST /ads/launch",
      `/projects/${PROJECT_ID}/ads/launch`,
      { entryId: "article" },
    ],
    [
      "POST /ads/meta",
      `/projects/${PROJECT_ID}/ads/meta`,
      {
        entryId: "article",
        pageId: "123",
        revision: "a".repeat(64),
        dailyBudget: 5,
      },
    ],
    [
      "POST /ads/campaigns/status",
      `/projects/${PROJECT_ID}/ads/campaigns/status`,
      { accountId: ID, campaignId: "1", status: "PAUSED" },
    ],
  ])(
    "%s passes canAdminRestart based on caller role",
    async (_label, path, body) => {
      const adminRes = await createApp("admin").request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(adminRes.status).toBe(200);
      expect(mocks.requireOverview).toHaveBeenLastCalledWith(
        { userId: "user-1", projectId: PROJECT_ID },
        { canAdminRestart: true },
      );

      const userRes = await createApp("user").request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(userRes.status).toBe(200);
      expect(mocks.requireOverview).toHaveBeenLastCalledWith(
        { userId: "user-1", projectId: PROJECT_ID },
        { canAdminRestart: false },
      );
    },
  );
});
