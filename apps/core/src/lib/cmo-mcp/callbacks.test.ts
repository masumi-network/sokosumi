import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireCuso: vi.fn(),
  startCmoProductionForProject: vi.fn(),
  cmoPaidFor: vi.fn(),
  completeComposioCallback: vi.fn(),
  finalizeProjectSocialConnection: vi.fn(),
  scheduleSocialAccountRefresh: vi.fn(),
  requireCmoStrategyFitted: vi.fn(),
  approveMarketingStrategy: vi.fn(),
  approveCmoDraft: vi.fn(),
  verificationCreate: vi.fn(),
  verificationFindFirst: vi.fn(),
  verificationDeleteMany: vi.fn(),
  marketingStrategyFindFirst: vi.fn(),
  socialPostFindFirst: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    verification: {
      create: mocks.verificationCreate,
      findFirst: mocks.verificationFindFirst,
      deleteMany: mocks.verificationDeleteMany,
    },
    marketingStrategy: {
      findFirst: mocks.marketingStrategyFindFirst,
    },
    socialPost: {
      findFirst: mocks.socialPostFindFirst,
    },
  },
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  requireCuso: mocks.requireCuso,
  startCmoProductionForProject: mocks.startCmoProductionForProject,
}));
vi.mock("@/services/cmo-billing.service", () => ({
  cmoPaidFor: mocks.cmoPaidFor,
}));
vi.mock("@/services/composio-callback-completion.service", () => ({
  completeComposioCallback: mocks.completeComposioCallback,
}));
vi.mock("@/services/project-social-connections.service", () => ({
  finalizeProjectSocialConnection: mocks.finalizeProjectSocialConnection,
}));
vi.mock("@/services/social-account-sync", () => ({
  scheduleSocialAccountRefresh: mocks.scheduleSocialAccountRefresh,
}));
vi.mock("@/services/cmo-strategy.service", () => ({
  requireCmoStrategyFitted: mocks.requireCmoStrategyFitted,
}));
vi.mock("@/services/marketing-strategy.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/marketing-strategy.service")
    >();
  return {
    ...actual,
    approveMarketingStrategy: mocks.approveMarketingStrategy,
  };
});
vi.mock("@/services/cmo-drafts.service", () => ({
  approveCmoDraft: mocks.approveCmoDraft,
}));

import { SocialAccountChoiceRequiredError } from "@/helpers/social-account-choice";

import {
  buildCmoPolarDoneUrls,
  createCmoHumanApprovalLink,
  createCmoMcpCallbacksRouter,
  signCmoPolarDoneState,
  signCmoSocialCallbackState,
  verifyCmoPolarDoneState,
  verifyCmoSocialCallbackState,
} from "./callbacks";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const STRATEGY_ID = "44444444-4444-4444-8444-444444444444";
const POST_ID = "55555555-5555-4555-8555-555555555555";
const USER_ID = "user-cmo-1";
const STRATEGY_UPDATED_AT = new Date("2026-11-29T12:00:00.000Z");

describe("CMO MCP zero-website browser callbacks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCuso.mockResolvedValue({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      businessName: "acme.io",
      sokoBotId: "33333333-3333-4333-8333-333333333333",
    });
    mocks.cmoPaidFor.mockResolvedValue({
      subscribed: true,
      tier: "growth",
      testerCreditsLeft: false,
    });
    mocks.completeComposioCallback.mockResolvedValue(undefined);
    mocks.scheduleSocialAccountRefresh.mockResolvedValue(undefined);
    mocks.requireCmoStrategyFitted.mockResolvedValue(undefined);
    mocks.approveMarketingStrategy.mockResolvedValue({
      id: STRATEGY_ID,
      approvedAt: new Date(),
    });
    mocks.startCmoProductionForProject.mockResolvedValue(undefined);
    mocks.approveCmoDraft.mockResolvedValue(undefined);
    mocks.verificationCreate.mockResolvedValue({ id: "ver-1" });
    mocks.verificationFindFirst.mockResolvedValue({ id: "ver-1" });
    mocks.verificationDeleteMany.mockResolvedValue({ count: 1 });
    mocks.marketingStrategyFindFirst.mockResolvedValue({
      id: STRATEGY_ID,
      updatedAt: STRATEGY_UPDATED_AT,
      approvedAt: null,
      plan: { goal: "Grow inbound demos", calendar: [] },
    });
    mocks.socialPostFindFirst.mockResolvedValue({
      id: POST_ID,
      provider: "x",
      status: "NEEDS_APPROVAL",
      revision: 3,
      text: "Launch day post copy",
      scheduledAt: new Date("2026-12-01T14:00:00.000Z"),
    });
  });

  it("signs and verifies HMAC-SHA256 social callback state and rejects tampered or expired tokens", () => {
    const now = Date.now();
    const token = signCmoSocialCallbackState(
      {
        userId: USER_ID,
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        provider: "x",
      },
      now,
    );

    expect(verifyCmoSocialCallbackState(token, now + 1_000)).toMatchObject({
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      provider: "x",
    });

    const tampered = `${token.slice(0, -2)}aa`;
    expect(verifyCmoSocialCallbackState(tampered, now + 1_000)).toBeNull();
    expect(
      verifyCmoSocialCallbackState(token, now + 16 * 60 * 1_000),
    ).toBeNull();
  });

  it("renders honest /polar-done states only for a valid signed state token and refuses unsigned projectId probing", async () => {
    const app = createCmoMcpCallbacksRouter();
    const { returnUrl, backUrl } = buildCmoPolarDoneUrls({
      projectId: PROJECT_ID,
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });
    const signedState = new URL(returnUrl).searchParams.get("state");
    expect(signedState).toBeTruthy();
    expect(verifyCmoPolarDoneState(signedState)?.projectId).toBe(PROJECT_ID);
    expect(returnUrl).not.toContain("projectId=");
    expect(backUrl).not.toContain("projectId=");

    const paid = await app.request(
      `https://mcp.cmo.xyz/polar-done?state=${encodeURIComponent(signedState ?? "")}`,
    );
    const paidHtml = await paid.text();
    expect(paid.status).toBe(200);
    expect(paid.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(paid.headers.get("Content-Security-Policy")).toContain(
      "default-src 'none'",
    );
    expect(paidHtml).toContain("Subscription active");
    expect(paidHtml).not.toMatch(/sokosumi/i);
    expect(mocks.cmoPaidFor).toHaveBeenCalledTimes(1);

    // Unsigned raw projectId or tampered state must NEVER query or disclose paid status
    const rawProbe = await app.request(
      `https://mcp.cmo.xyz/polar-done?projectId=${PROJECT_ID}`,
    );
    const rawProbeHtml = await rawProbe.text();
    expect(rawProbe.status).toBe(200);
    expect(rawProbeHtml).toContain("Payment received, activating now");
    expect(rawProbeHtml).not.toContain("Subscription active");
    expect(mocks.cmoPaidFor).toHaveBeenCalledTimes(1);

    const tamperedState = `${signedState?.slice(0, -2) ?? ""}aa`;
    const tamperedProbe = await app.request(
      `https://mcp.cmo.xyz/polar-done?state=${encodeURIComponent(tamperedState)}`,
    );
    expect(await tamperedProbe.text()).not.toContain("Subscription active");
    expect(mocks.cmoPaidFor).toHaveBeenCalledTimes(1);

    // Expired state is rejected
    const expired = signCmoPolarDoneState(
      { projectId: PROJECT_ID },
      Date.now() - 25 * 60 * 60 * 1_000,
    );
    expect(verifyCmoPolarDoneState(expired)).toBeNull();

    mocks.cmoPaidFor.mockResolvedValueOnce({
      subscribed: false,
      tier: null,
      testerCreditsLeft: false,
    });
    const pending = await app.request(
      `https://mcp.cmo.xyz/polar-done?state=${encodeURIComponent(signedState ?? "")}`,
    );
    const pendingHtml = await pending.text();
    expect(pending.status).toBe(200);
    expect(pendingHtml).toContain("Payment received, activating now");
    expect(pendingHtml).not.toContain("Subscription active");
    expect(pendingHtml).not.toMatch(/sokosumi/i);

    const cancelled = await app.request(
      `https://mcp.cmo.xyz/polar-done?state=${encodeURIComponent(signedState ?? "")}&cancelled=1`,
    );
    expect(await cancelled.text()).toContain("Checkout cancelled");
  });

  it("returns 409 on GET and POST /approve when the marketing strategy is already approved", async () => {
    const app = createCmoMcpCallbacksRouter();
    const strategyLink = await createCmoHumanApprovalLink({
      action: "approve_strategy",
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      strategyId: STRATEGY_ID,
      strategyUpdatedAt: STRATEGY_UPDATED_AT.toISOString(),
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });

    mocks.marketingStrategyFindFirst.mockResolvedValue({
      id: STRATEGY_ID,
      updatedAt: STRATEGY_UPDATED_AT,
      approvedAt: new Date("2026-11-29T12:05:00.000Z"),
      plan: { goal: "Grow inbound demos", calendar: [] },
    });

    const getRes = await app.request(
      `https://mcp.cmo.xyz/approve?token=${encodeURIComponent(strategyLink.token)}`,
    );
    expect(getRes.status).toBe(409);
    expect(await getRes.text()).toContain("Strategy already approved");

    const postRes = await app.request("https://mcp.cmo.xyz/approve", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: strategyLink.token }).toString(),
    });
    expect(postRes.status).toBe(409);
    expect(await postRes.text()).toContain("Strategy already approved");
    expect(mocks.approveMarketingStrategy).not.toHaveBeenCalled();
    expect(mocks.verificationDeleteMany).not.toHaveBeenCalled();
  });

  it("enforces read-only GET preview and atomic single-use POST consumption on /approve (strategy and draft)", async () => {
    const app = createCmoMcpCallbacksRouter();
    const strategyLink = await createCmoHumanApprovalLink({
      action: "approve_strategy",
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      strategyId: STRATEGY_ID,
      strategyUpdatedAt: STRATEGY_UPDATED_AT.toISOString(),
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });

    // GET is strictly read-only (never approves or deletes verification row)
    const getRes = await app.request(
      `https://mcp.cmo.xyz/approve?token=${encodeURIComponent(strategyLink.token)}`,
    );
    const getHtml = await getRes.text();
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(getHtml).toContain("Approve acme.io strategy");
    expect(getHtml).toContain(STRATEGY_ID);
    expect(getHtml).not.toMatch(/sokosumi/i);
    expect(mocks.approveMarketingStrategy).not.toHaveBeenCalled();
    expect(mocks.verificationDeleteMany).not.toHaveBeenCalled();

    // First POST consumes single-use nonce and approves strategy
    const postRes = await app.request("https://mcp.cmo.xyz/approve", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: strategyLink.token }).toString(),
    });
    expect(postRes.status).toBe(200);
    expect(await postRes.text()).toContain("Strategy approved");
    expect(mocks.verificationDeleteMany).toHaveBeenCalledTimes(1);
    expect(mocks.approveMarketingStrategy).toHaveBeenCalledWith({
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      strategyId: STRATEGY_ID,
    });
    expect(mocks.startCmoProductionForProject).toHaveBeenCalledWith(PROJECT_ID);

    // Replay POST fails 409 because single-use nonce was already consumed
    mocks.verificationDeleteMany.mockResolvedValueOnce({ count: 0 });
    const replayRes = await app.request("https://mcp.cmo.xyz/approve", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: strategyLink.token }).toString(),
    });
    expect(replayRes.status).toBe(409);
    expect(mocks.approveMarketingStrategy).toHaveBeenCalledTimes(1);

    // Draft approval rejects if copy/revision drifted after link creation
    const draftLink = await createCmoHumanApprovalLink({
      action: "approve_draft",
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      postId: POST_ID,
      expectedRevision: 3,
      text: "Launch day post copy",
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });

    mocks.socialPostFindFirst.mockResolvedValueOnce({
      id: POST_ID,
      provider: "x",
      status: "NEEDS_APPROVAL",
      revision: 3,
      text: "Tampered post copy",
      scheduledAt: null,
    });
    const driftedRes = await app.request("https://mcp.cmo.xyz/approve", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: draftLink.token }).toString(),
    });
    expect(driftedRes.status).toBe(409);
    expect(mocks.approveCmoDraft).not.toHaveBeenCalled();

    // Matching draft approves cleanly
    const draftApproveRes = await app.request("https://mcp.cmo.xyz/approve", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: draftLink.token }).toString(),
    });
    expect(draftApproveRes.status).toBe(200);
    expect(await draftApproveRes.text()).toContain("Post approved");
    expect(mocks.approveCmoDraft).toHaveBeenCalledWith({
      userId: USER_ID,
      projectId: PROJECT_ID,
      postId: POST_ID,
      revision: 3,
    });
  });

  it("redeems Composio session_uri before finalizing and rejects missing session_uri", async () => {
    mocks.finalizeProjectSocialConnection.mockResolvedValue({ id: "conn-1" });
    const state = signCmoSocialCallbackState({
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      provider: "x",
    });
    const app = createCmoMcpCallbacksRouter();

    // Missing session_uri for Composio fails cleanly 400
    const missingSession = await app.request(
      `https://mcp.cmo.xyz/social?state=${encodeURIComponent(state)}&connectedAccountId=ca_123`,
    );
    expect(missingSession.status).toBe(400);
    expect(mocks.completeComposioCallback).not.toHaveBeenCalled();
    expect(mocks.finalizeProjectSocialConnection).not.toHaveBeenCalled();

    // With session_uri, redeems via completeComposioCallback BEFORE finalization
    const callOrder: string[] = [];
    mocks.completeComposioCallback.mockImplementation(async () => {
      callOrder.push("redeem");
    });
    mocks.finalizeProjectSocialConnection.mockImplementation(async () => {
      callOrder.push("finalize");
      return { id: "conn-1" };
    });

    const response = await app.request(
      `https://mcp.cmo.xyz/social?state=${encodeURIComponent(state)}&connectedAccountId=ca_123&session_uri=su_once`,
    );
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(html).toContain("X connected");
    expect(callOrder).toEqual(["redeem", "finalize"]);
    expect(mocks.completeComposioCallback).toHaveBeenCalledWith({
      connectionId: "ca_123",
      sessionUri: "su_once",
      userId: USER_ID,
    });
  });

  it.each([
    "connection_status=awaiting_selection&profileId=other",
    "connected=linkedin&accountId=a&profileId=other",
    "error_message=denied",
    "connection_status=failed",
  ])("rejects invalid Zernio state with %s", async (query) => {
    const state = signCmoSocialCallbackState({
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      provider: "linkedin",
    });
    const response = await createCmoMcpCallbacksRouter().request(
      `https://mcp.cmo.xyz/social?state=${encodeURIComponent(state)}&connection=zernio:p1&proof=secret&${query}`,
    );
    expect(response.status).toBe(400);
    expect(mocks.finalizeProjectSocialConnection).not.toHaveBeenCalled();
  });

  it.each(["youtube", "instagram", "facebook", "x"] as const)(
    "never routes a %s handoff to the Zernio picker",
    async (provider) => {
      const state = signCmoSocialCallbackState({
        userId: USER_ID,
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        provider,
      });
      const response = await createCmoMcpCallbacksRouter().request(
        `https://mcp.cmo.xyz/social?state=${encodeURIComponent(state)}&connection=zernio:p1&proof=secret&connection_status=awaiting_selection&connectionId=conn_1`,
      );
      expect(response.status).toBe(400);
      expect(mocks.finalizeProjectSocialConnection).not.toHaveBeenCalled();
    },
  );

  it("completes Zernio multi-page account picker via POST /social/choose without calling Composio redemption", async () => {
    mocks.finalizeProjectSocialConnection
      .mockRejectedValueOnce(
        new SocialAccountChoiceRequiredError([
          {
            id: "page-1",
            name: "Acme Corp",
            handle: "acme",
            kind: "page",
          },
          {
            id: "profile-1",
            name: "Founder",
            handle: "founder",
            kind: "profile",
          },
        ]),
      )
      .mockResolvedValueOnce({ id: "conn-li-1" });

    const state = signCmoSocialCallbackState({
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      provider: "linkedin",
    });
    const app = createCmoMcpCallbacksRouter();

    const pickerResponse = await app.request(
      `https://mcp.cmo.xyz/social?state=${encodeURIComponent(state)}&connection=zernio:507f1f77bcf86cd799439011&proof=pf_1&connectionId=conn_1&connection_status=awaiting_selection`,
    );
    const pickerHtml = await pickerResponse.text();
    expect(pickerResponse.status).toBe(200);
    expect(pickerHtml).toContain("Acme Corp");
    expect(mocks.completeComposioCallback).not.toHaveBeenCalled();

    const tokenMatch = /name="choiceToken" value="([^"]+)"/.exec(pickerHtml);
    expect(tokenMatch?.[1]).toBeTruthy();

    const submitResponse = await app.request(
      "https://mcp.cmo.xyz/social/choose",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          choiceToken: tokenMatch?.[1] ?? "",
          accountChoiceId: "page-1",
        }).toString(),
      },
    );
    expect(submitResponse.status).toBe(200);
    expect(await submitResponse.text()).toContain("LinkedIn connected");
    expect(mocks.finalizeProjectSocialConnection).toHaveBeenLastCalledWith({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      connectionId: "zernio:507f1f77bcf86cd799439011",
      callbackProof: "pf_1",
      zernioConnectionId: "conn_1",
      accountChoiceId: "page-1",
      offerChoice: true,
    });
  });

  it("rejects tampered social callback state without calling finalize", async () => {
    const app = createCmoMcpCallbacksRouter();
    const response = await app.request(
      "https://mcp.cmo.xyz/social?state=invalid.token&connectedAccountId=ca_123&session_uri=su_1",
    );
    expect(response.status).toBe(400);
    expect(mocks.finalizeProjectSocialConnection).not.toHaveBeenCalled();
  });
});
