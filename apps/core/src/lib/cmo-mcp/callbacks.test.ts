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
  sendCmoNewsletterIssue: vi.fn(),
  listCmoAdCampaigns: vi.fn(),
  setCmoAdCampaignStatus: vi.fn(),
  storedSearchReviews: vi.fn(),
  decideCmoAdChange: vi.fn(),
  verificationCreate: vi.fn(),
  verificationFindFirst: vi.fn(),
  verificationDeleteMany: vi.fn(),
  marketingStrategyFindFirst: vi.fn(),
  socialPostFindFirst: vi.fn(),
  newsletterIssueFindFirst: vi.fn(),
  newsletterSendingDomainFindUnique: vi.fn(),
  newsletterSubscriberCount: vi.fn(),
  assertCmoAdCampaignLaunchable: vi.fn(),
  getProjectAdCampaignDetails: vi.fn(),
  renderNewsletterIssuePreview: vi.fn(),
  publicDriveUrl: vi.fn(),
  CmoError: class CmoError extends Error {},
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
    newsletterIssue: {
      findFirst: mocks.newsletterIssueFindFirst,
    },
    newsletterSendingDomain: {
      findUnique: mocks.newsletterSendingDomainFindUnique,
    },
    newsletterSubscriber: {
      count: mocks.newsletterSubscriberCount,
    },
  },
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  CmoError: mocks.CmoError,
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
vi.mock("@/services/cmo-newsletter.service", () => ({
  sendCmoNewsletterIssue: mocks.sendCmoNewsletterIssue,
}));
vi.mock("@/services/cmo-ads.service", () => ({
  assertCmoAdCampaignLaunchable: mocks.assertCmoAdCampaignLaunchable,
  listCmoAdCampaigns: mocks.listCmoAdCampaigns,
  setCmoAdCampaignStatus: mocks.setCmoAdCampaignStatus,
}));
vi.mock("@/services/project-ad-accounts.service", () => ({
  getProjectAdCampaignDetails: mocks.getProjectAdCampaignDetails,
}));
vi.mock("@/services/newsletter-issues.service", () => ({
  renderNewsletterIssuePreview: mocks.renderNewsletterIssuePreview,
}));
vi.mock("@/lib/drive-blob", () => ({
  publicDriveUrl: mocks.publicDriveUrl,
}));
vi.mock("@/services/cmo-ad-tuning.service", () => ({
  storedSearchReviews: mocks.storedSearchReviews,
  decideCmoAdChange: mocks.decideCmoAdChange,
}));

import { SocialAccountChoiceRequiredError } from "@/helpers/social-account-choice";
import type { Cuso } from "@/services/cmo-cuso.service";

import {
  buildCmoPolarDoneUrls,
  createCmoHumanApprovalLink,
  createCmoMcpCallbacksRouter,
  readAdResumeApprovalSnapshot,
  readDraftApprovalSnapshot,
  readNewsletterSendApprovalSnapshot,
  signCmoPolarDoneState,
  signCmoSocialCallbackState,
  verifyCmoPolarDoneState,
  verifyCmoSocialCallbackState,
} from "./callbacks";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const STRATEGY_ID = "44444444-4444-4444-8444-444444444444";
const POST_ID = "55555555-5555-4555-8555-555555555555";
const ISSUE_ID = "66666666-6666-4666-8666-666666666666";
const NEWSLETTER_ID = "77777777-7777-4777-8777-777777777777";
const ACCOUNT_ID = "88888888-8888-4888-8888-888888888888";
const REVIEW_ID = "99999999-9999-4999-8999-999999999999";
const USER_ID = "user-cmo-1";
const STRATEGY_UPDATED_AT = new Date("2026-11-29T12:00:00.000Z");
const FUTURE_SEND = "2099-12-20T15:00:00.000Z";
const CUSO = {
  projectId: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  businessName: "acme.io",
  sokoBotId: "33333333-3333-4333-8333-333333333333",
} as Cuso;

function media(name: string, kind: string) {
  return { name, kind, pathname: `drive/${name}` };
}

function draftPost() {
  return {
    id: POST_ID,
    provider: "x",
    status: "NEEDS_APPROVAL",
    revision: 3,
    text: "Launch day post copy",
    firstComment: "Link in the first comment",
    media: [media("launch.png", "image")],
    quotedPostId: "quoted-post",
    quotedPost: { text: "The post being quoted" },
    scheduledAt: new Date("2099-12-01T14:00:00.000Z"),
    timezone: "Europe/Zurich",
    socialConnectionId: "connection-1",
    socialConnection: { externalHandle: "@acme", displayName: "Acme" },
    threadParts: [
      {
        position: 0,
        text: "Second part of the thread",
        media: [media("part-two.mp4", "video")],
      },
    ],
  };
}

function newsletterRow() {
  return {
    senderName: "Acme Founder",
    replyTo: "hello@acme.io",
    brand: { primaryColor: "#111111" },
  };
}

function newsletterIssue() {
  return {
    id: ISSUE_ID,
    newsletterId: NEWSLETTER_ID,
    subject: "December product update",
    previewText: "What shipped this month",
    template: "TEXT",
    content: [{ type: "text", text: "Hello subscribers." }],
    status: "DRAFT",
    revision: 2,
    newsletter: newsletterRow(),
  };
}

function adAccounts(campaign: { dailyBudget?: number; name?: string } = {}) {
  return [
    {
      account: {
        id: ACCOUNT_ID,
        name: "Acme Search",
        provider: "google_ads",
        currency: "USD",
      },
      campaigns: [
        {
          id: "camp-1",
          name: "Search Core",
          status: "PAUSED",
          dailyBudget: 25,
          ...campaign,
        },
      ],
      failed: false,
    },
  ];
}

function campaignDetails() {
  return {
    campaign: {
      startDate: null as string | null,
      endDate: null as string | null,
    },
    targeting: {
      locations: [] as { canonicalName: string }[],
      languages: [] as { name: string }[],
    },
    callouts: [] as { text: string }[],
    keywords: [
      {
        id: "kw-1",
        text: "invoice software",
        matchType: "PHRASE",
        status: "ENABLED",
        approvalStatus: null,
      },
    ],
    ad: {
      id: "ad-1",
      finalUrl: "https://acme.io/invoices",
      search: {
        headlines: ["Invoices in one click"],
        descriptions: ["Send your first invoice today."],
        path1: null,
        path2: null,
      },
    },
    sitelinks: [],
  };
}

function postApproval(
  app: ReturnType<typeof createCmoMcpCallbacksRouter>,
  token: string,
) {
  return app.request("https://mcp.cmo.xyz/approve", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }).toString(),
  });
}

describe("CMO MCP zero-website browser callbacks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCuso.mockResolvedValue(CUSO);
    mocks.assertCmoAdCampaignLaunchable.mockResolvedValue({ metaPack: null });
    mocks.getProjectAdCampaignDetails.mockResolvedValue(campaignDetails());
    mocks.publicDriveUrl.mockImplementation(
      async (pathname: string) => `https://blob.example/${pathname}`,
    );
    mocks.renderNewsletterIssuePreview.mockResolvedValue({
      subject: "December product update",
      html: "<p>Hello subscribers.</p>",
      text: "Rendered body: Hello subscribers.",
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
    mocks.sendCmoNewsletterIssue.mockResolvedValue({});
    mocks.setCmoAdCampaignStatus.mockResolvedValue(undefined);
    mocks.decideCmoAdChange.mockResolvedValue(undefined);
    mocks.listCmoAdCampaigns.mockResolvedValue(adAccounts());
    mocks.storedSearchReviews.mockResolvedValue([
      {
        id: REVIEW_ID,
        accountId: ACCOUNT_ID,
        campaignId: "camp-1",
        name: "Search Core",
        currency: "USD",
        dailyBudget: 25,
        reviewedAt: new Date().toISOString(),
        clicks: 20,
        impressions: 200,
        spend: 18.5,
        conversions: 0,
        costPerConversion: null,
        qualifiedLeads: 0,
        costPerQualifiedLead: null,
        terms: [],
        keywords: [],
        proposals: [
          {
            action: "exclude",
            text: "free template",
            criterion: null,
            clicks: 8,
            impressions: 90,
            spend: 12.4,
            conversions: 0,
            costPerConversion: null,
            fromMicros: null,
            toMicros: null,
          },
        ],
        decisions: [],
      },
    ]);
    mocks.newsletterIssueFindFirst.mockResolvedValue(newsletterIssue());
    mocks.newsletterSendingDomainFindUnique.mockResolvedValue({
      status: "VERIFIED",
      fromAddress: "founder@acme.io",
      warmupPausedAt: null,
    });
    mocks.newsletterSubscriberCount.mockResolvedValue(42);
    mocks.verificationCreate.mockResolvedValue({ id: "ver-1" });
    mocks.verificationFindFirst.mockResolvedValue({ id: "ver-1" });
    mocks.verificationDeleteMany.mockResolvedValue({ count: 1 });
    mocks.marketingStrategyFindFirst.mockResolvedValue({
      id: STRATEGY_ID,
      updatedAt: STRATEGY_UPDATED_AT,
      approvedAt: null,
      plan: { goal: "Grow inbound demos", calendar: [] },
    });
    mocks.socialPostFindFirst.mockResolvedValue(draftPost());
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

  it("enforces read-only GET preview and atomic single-use POST consumption on /approve (strategy)", async () => {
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
    const postRes = await postApproval(app, strategyLink.token);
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
    const replayRes = await postApproval(app, strategyLink.token);
    expect(replayRes.status).toBe(409);
    expect(mocks.approveMarketingStrategy).toHaveBeenCalledTimes(1);
  });

  async function draftLink() {
    const snapshot = await readDraftApprovalSnapshot(PROJECT_ID, POST_ID);
    return createCmoHumanApprovalLink({
      action: "approve_draft",
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      postId: POST_ID,
      expectedRevision: 3,
      digest: snapshot!.digest,
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });
  }

  it("shows the whole post on the draft approval page and approves a matching draft once", async () => {
    const app = createCmoMcpCallbacksRouter();
    const link = await draftLink();

    const getRes = await app.request(
      `https://mcp.cmo.xyz/approve?token=${encodeURIComponent(link.token)}`,
    );
    const html = await getRes.text();
    expect(getRes.status).toBe(200);
    expect(html).toContain("Launch day post copy");
    expect(html).toContain("Second part of the thread");
    expect(html).toContain("Link in the first comment");
    expect(html).toContain("launch.png (image)");
    expect(html).toContain("part-two.mp4 (video)");
    expect(html).toContain("The post being quoted");
    expect(html).toContain("X (@acme)");
    expect(html).toContain("2099-12-01T14:00:00.000Z (Europe/Zurich)");
    expect(html).toContain("Approve and schedule post");
    expect(html).toContain(
      '<img class="media" alt="launch.png" src="https://blob.example/drive/launch.png" />',
    );
    expect(html).toContain(
      '<video class="media" controls preload="metadata" src="https://blob.example/drive/part-two.mp4"></video>',
    );
    expect(getRes.headers.get("Content-Security-Policy")).toContain(
      "img-src https:; media-src https:;",
    );
    expect(mocks.approveCmoDraft).not.toHaveBeenCalled();

    const postRes = await postApproval(app, link.token);
    expect(postRes.status).toBe(200);
    expect(await postRes.text()).toContain("Post approved");
    expect(mocks.approveCmoDraft).toHaveBeenCalledWith({
      userId: USER_ID,
      projectId: PROJECT_ID,
      postId: POST_ID,
      revision: 3,
    });
  });

  it.each([
    ["text", { text: "Tampered post copy" }],
    ["first comment", { firstComment: "Buy from this other link" }],
    ["media", { media: [media("swapped.png", "image")] }],
    [
      "thread part",
      {
        threadParts: [
          { position: 0, text: "A different second part", media: [] },
        ],
      },
    ],
    ["quoted post", { quotedPostId: "another-post", quotedPost: null }],
    ["schedule time", { scheduledAt: new Date("2026-12-02T09:00:00.000Z") }],
    ["timezone", { timezone: "America/New_York" }],
    ["channel", { socialConnectionId: "another-connection" }],
  ])(
    "refuses a draft approval when the %s changed after the link was made",
    async (_what, change) => {
      const app = createCmoMcpCallbacksRouter();
      const link = await draftLink();

      mocks.socialPostFindFirst.mockResolvedValue({
        ...draftPost(),
        ...change,
      });
      const getRes = await app.request(
        `https://mcp.cmo.xyz/approve?token=${encodeURIComponent(link.token)}`,
      );
      expect(getRes.status).toBe(409);
      const postRes = await postApproval(app, link.token);
      expect(postRes.status).toBe(409);
      expect(mocks.verificationDeleteMany).not.toHaveBeenCalled();
      expect(mocks.approveCmoDraft).not.toHaveBeenCalled();
    },
  );

  it("names the cause when an approval fails, without internal names", async () => {
    const app = createCmoMcpCallbacksRouter();
    const link = await draftLink();

    mocks.approveCmoDraft.mockRejectedValueOnce(
      new mocks.CmoError("Sokosumi says this channel is disconnected."),
    );
    const known = await postApproval(app, link.token);
    const knownHtml = await known.text();
    expect(known.status).toBe(409);
    expect(knownHtml).toContain("says this channel is disconnected.");
    expect(knownHtml).not.toMatch(/sokosumi/i);

    mocks.approveCmoDraft.mockRejectedValueOnce(
      new Error("connect ECONNREFUSED 10.0.0.4:5432"),
    );
    const unknown = await postApproval(app, link.token);
    const unknownHtml = await unknown.text();
    expect(unknown.status).toBe(409);
    expect(unknownHtml).not.toContain("ECONNREFUSED");
    expect(unknownHtml).toContain("Could not complete approval");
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

  async function newsletterLink(scheduledAt = FUTURE_SEND) {
    const snapshot = await readNewsletterSendApprovalSnapshot(
      PROJECT_ID,
      ISSUE_ID,
    );
    return createCmoHumanApprovalLink({
      action: "send_newsletter_issue",
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      issueId: ISSUE_ID,
      expectedRevision: 2,
      digest: snapshot!.digest,
      scheduledAt,
      timezone: "America/New_York",
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });
  }

  it("shows the whole newsletter on the send approval page and sends a matching issue once", async () => {
    const app = createCmoMcpCallbacksRouter();
    const link = await newsletterLink();

    const getRes = await app.request(
      `https://mcp.cmo.xyz/approve?token=${encodeURIComponent(link.token)}`,
    );
    const getHtml = await getRes.text();
    expect(getRes.status).toBe(200);
    expect(getHtml).toContain("December product update");
    expect(getHtml).toContain("42 active subscribers");
    expect(getHtml).toContain("Acme Founder &lt;founder@acme.io&gt;");
    expect(getHtml).toContain("Replies go to: hello@acme.io");
    expect(getHtml).toContain("Layout: TEXT");
    expect(getHtml).toContain("Rendered body: Hello subscribers.");
    expect(mocks.renderNewsletterIssuePreview).toHaveBeenCalledWith(
      { projectId: PROJECT_ID, workspaceId: WORKSPACE_ID },
      expect.objectContaining({ subject: "December product update" }),
    );
    expect(mocks.sendCmoNewsletterIssue).not.toHaveBeenCalled();

    const postRes = await postApproval(app, link.token);
    expect(postRes.status).toBe(200);
    expect(await postRes.text()).toContain("Newsletter scheduled");
    expect(mocks.verificationDeleteMany).toHaveBeenCalledTimes(1);
    expect(mocks.sendCmoNewsletterIssue).toHaveBeenCalledWith(
      { userId: USER_ID, projectId: PROJECT_ID },
      ISSUE_ID,
      {
        revision: 2,
        scheduledAt: FUTURE_SEND,
        timezone: "America/New_York",
      },
    );
  });

  it.each([
    ["subject", { subject: "Changed subject" }],
    ["body", { content: [{ type: "text", text: "A different body." }] }],
    ["layout", { template: "BUTTONS" }],
    [
      "sender name",
      { newsletter: { ...newsletterRow(), senderName: "Mallory" } },
    ],
    [
      "reply address",
      { newsletter: { ...newsletterRow(), replyTo: "mallory@example.com" } },
    ],
    [
      "design",
      {
        newsletter: { ...newsletterRow(), brand: { primaryColor: "#ff0000" } },
      },
    ],
  ])(
    "refuses a newsletter send when the %s changed after the link was made",
    async (_what, change) => {
      const app = createCmoMcpCallbacksRouter();
      const link = await newsletterLink();

      mocks.newsletterIssueFindFirst.mockResolvedValue({
        ...newsletterIssue(),
        ...change,
      });
      const res = await postApproval(app, link.token);
      expect(res.status).toBe(409);
      expect(mocks.verificationDeleteMany).not.toHaveBeenCalled();
      expect(mocks.sendCmoNewsletterIssue).not.toHaveBeenCalled();
    },
  );

  it("refuses a newsletter send when the subscriber count or sending address changed, or the send time passed", async () => {
    const app = createCmoMcpCallbacksRouter();
    const link = await newsletterLink();

    mocks.newsletterSubscriberCount.mockResolvedValueOnce(4_200);
    expect((await postApproval(app, link.token)).status).toBe(409);

    mocks.newsletterSendingDomainFindUnique.mockResolvedValueOnce({
      status: "VERIFIED",
      fromAddress: "someone-else@acme.io",
      warmupPausedAt: null,
    });
    expect((await postApproval(app, link.token)).status).toBe(409);

    const stale = await newsletterLink("2020-01-01T00:00:00.000Z");
    const staleRes = await postApproval(app, stale.token);
    expect(staleRes.status).toBe(409);
    expect(await staleRes.text()).toContain("send time has passed");

    expect(mocks.verificationDeleteMany).not.toHaveBeenCalled();
    expect(mocks.sendCmoNewsletterIssue).not.toHaveBeenCalled();
  });

  async function resumeLink() {
    const snapshot = await readAdResumeApprovalSnapshot(CUSO, USER_ID, {
      accountId: ACCOUNT_ID,
      campaignId: "camp-1",
    });
    if (!snapshot.ok) throw new Error(snapshot.message);
    return createCmoHumanApprovalLink({
      action: "resume_ad_campaign",
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      accountId: ACCOUNT_ID,
      campaignId: "camp-1",
      digest: snapshot.digest,
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });
  }

  it("shows budget, keywords, ad texts and landing page on the resume page and resumes once", async () => {
    const app = createCmoMcpCallbacksRouter();
    const link = await resumeLink();

    const getRes = await app.request(
      `https://mcp.cmo.xyz/approve?token=${encodeURIComponent(link.token)}`,
    );
    const getHtml = await getRes.text();
    expect(getRes.status).toBe(200);
    expect(getHtml).toContain("Search Core");
    expect(getHtml).toContain("USD 25.00/day");
    expect(getHtml).toContain("Keyword (PHRASE, ENABLED): invoice software");
    expect(getHtml).toContain("Headline: Invoices in one click");
    expect(getHtml).toContain("Description: Send your first invoice today.");
    expect(getHtml).toContain("Landing page: https://acme.io/invoices");
    expect(getHtml).toContain("Countries: all countries");
    expect(getHtml).toContain("Languages: all languages");
    expect(getHtml).toContain("Starts: when you approve");
    expect(getHtml).toContain("Ends: no end date");
    expect(mocks.setCmoAdCampaignStatus).not.toHaveBeenCalled();

    const postRes = await postApproval(app, link.token);
    expect(postRes.status).toBe(200);
    expect(await postRes.text()).toContain("Ad campaign resumed");
    expect(mocks.setCmoAdCampaignStatus).toHaveBeenCalledWith({
      userId: USER_ID,
      projectId: PROJECT_ID,
      accountId: ACCOUNT_ID,
      campaignId: "camp-1",
      status: "ACTIVE",
    });
  });

  it("refuses to resume when the budget or campaign name changed after the link was made", async () => {
    const app = createCmoMcpCallbacksRouter();
    const link = await resumeLink();

    mocks.listCmoAdCampaigns.mockResolvedValueOnce(
      adAccounts({ dailyBudget: 99 }),
    );
    expect((await postApproval(app, link.token)).status).toBe(409);

    mocks.listCmoAdCampaigns.mockResolvedValueOnce(
      adAccounts({ name: "Search Core (renamed)" }),
    );
    expect((await postApproval(app, link.token)).status).toBe(409);

    expect(mocks.verificationDeleteMany).not.toHaveBeenCalled();
    expect(mocks.setCmoAdCampaignStatus).not.toHaveBeenCalled();
  });

  it.each([
    [
      "keywords",
      {
        keywords: [
          {
            id: "kw-2",
            text: "free crypto giveaway",
            matchType: "BROAD",
            status: "ENABLED",
            approvalStatus: null,
          },
        ],
      },
    ],
    [
      "ad texts",
      {
        ad: {
          ...campaignDetails().ad,
          search: {
            headlines: ["Something else entirely"],
            descriptions: ["Send your first invoice today."],
            path1: null,
            path2: null,
          },
        },
      },
    ],
    [
      "landing page",
      { ad: { ...campaignDetails().ad, finalUrl: "https://evil.example/" } },
    ],
    [
      "countries",
      {
        targeting: {
          locations: [{ canonicalName: "Berlin,Berlin,Germany" }],
          languages: [],
        },
      },
    ],
    [
      "languages",
      { targeting: { locations: [], languages: [{ name: "German" }] } },
    ],
    ["dates", { campaign: { startDate: null, endDate: "2027-01-31" } }],
    ["callouts", { callouts: [{ text: "Free shipping" }] }],
    [
      "shown address",
      {
        ad: {
          ...campaignDetails().ad,
          search: { ...campaignDetails().ad.search, path1: "deals" },
        },
      },
    ],
  ])(
    "refuses to resume when the %s changed after the link was made",
    async (_what, change) => {
      const app = createCmoMcpCallbacksRouter();
      const link = await resumeLink();

      mocks.getProjectAdCampaignDetails.mockResolvedValue({
        ...campaignDetails(),
        ...change,
      });
      const res = await postApproval(app, link.token);
      expect(res.status).toBe(409);
      expect(await res.text()).toContain("Campaign changed");
      expect(mocks.verificationDeleteMany).not.toHaveBeenCalled();
      expect(mocks.setCmoAdCampaignStatus).not.toHaveBeenCalled();
    },
  );

  it("names the launch check's reason when a campaign cannot be resumed", async () => {
    const app = createCmoMcpCallbacksRouter();
    const link = await resumeLink();

    mocks.assertCmoAdCampaignLaunchable.mockRejectedValueOnce(
      new mocks.CmoError(
        "Review this campaign in Meta Ads Manager before launching.",
      ),
    );
    const res = await postApproval(app, link.token);
    expect(res.status).toBe(409);
    expect(await res.text()).toContain(
      "Review this campaign in Meta Ads Manager before launching.",
    );
    expect(mocks.setCmoAdCampaignStatus).not.toHaveBeenCalled();
  });

  it("keeps a resume link valid when Google only reorders texts or reviews a keyword", async () => {
    const two = {
      ...campaignDetails(),
      ad: {
        ...campaignDetails().ad,
        search: {
          ...campaignDetails().ad.search,
          headlines: ["Invoices in one click", "Get paid faster"],
        },
      },
    };
    mocks.getProjectAdCampaignDetails.mockResolvedValue(two);
    const app = createCmoMcpCallbacksRouter();
    const link = await resumeLink();

    mocks.getProjectAdCampaignDetails.mockResolvedValue({
      ...two,
      keywords: [{ ...two.keywords[0], approvalStatus: "APPROVED" }],
      ad: {
        ...two.ad,
        search: {
          ...two.ad.search,
          headlines: ["Get paid faster", "Invoices in one click"],
        },
      },
    });
    expect((await postApproval(app, link.token)).status).toBe(200);
  });

  it("mints no resume snapshot for a campaign whose ads it cannot show", async () => {
    mocks.getProjectAdCampaignDetails.mockResolvedValue({
      ...campaignDetails(),
      ad: null,
    });
    const snapshot = await readAdResumeApprovalSnapshot(CUSO, USER_ID, {
      accountId: ACCOUNT_ID,
      campaignId: "camp-1",
    });
    expect(snapshot.ok).toBe(false);
    expect(snapshot.ok ? "" : snapshot.message).toContain(
      "no ad or more than one",
    );
  });

  it("gives the click back when the ad network fails to start the campaign", async () => {
    const app = createCmoMcpCallbacksRouter();
    const link = await resumeLink();
    mocks.verificationCreate.mockClear();

    mocks.setCmoAdCampaignStatus.mockRejectedValueOnce(
      new mocks.CmoError("Google Ads did not answer. Try again."),
    );
    const res = await postApproval(app, link.token);
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("Google Ads did not answer");
    expect(mocks.verificationCreate).toHaveBeenCalledTimes(1);
    expect(mocks.verificationCreate.mock.calls[0]?.[0].data.identifier).toMatch(
      /^cmo_mcp_approval:/,
    );

    expect((await postApproval(app, link.token)).status).toBe(200);
    expect(mocks.verificationCreate).toHaveBeenCalledTimes(1);
  });

  it("says a post without a far enough time goes out in two minutes", async () => {
    mocks.socialPostFindFirst.mockResolvedValue({
      ...draftPost(),
      scheduledAt: new Date(Date.now() + 30_000),
    });
    const app = createCmoMcpCallbacksRouter();
    const link = await draftLink();

    const html = await (
      await app.request(
        `https://mcp.cmo.xyz/approve?token=${encodeURIComponent(link.token)}`,
      )
    ).text();
    expect(html).toContain("Goes out about two minutes after you approve");
    expect(html).toContain("Approve and publish in two minutes");
    expect(html).not.toContain("Scheduled for");
  });

  it("shows the TikTok choices and says approving publishes now", async () => {
    mocks.socialPostFindFirst.mockResolvedValue({
      ...draftPost(),
      provider: "tiktok",
    });
    mocks.publicDriveUrl.mockResolvedValue(null);
    const app = createCmoMcpCallbacksRouter();
    const snapshot = await readDraftApprovalSnapshot(PROJECT_ID, POST_ID);
    const tikTokSettings = {
      privacyLevel: "PUBLIC_TO_EVERYONE" as const,
      allowComment: true,
      allowDuet: false,
      allowStitch: false,
      promotesOwnBrand: true,
      acceptedMusicUsage: true as const,
    };
    const link = await createCmoHumanApprovalLink({
      action: "approve_draft",
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      postId: POST_ID,
      expectedRevision: 3,
      digest: snapshot!.digest,
      tikTokSettings,
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });

    const html = await (
      await app.request(
        `https://mcp.cmo.xyz/approve?token=${encodeURIComponent(link.token)}`,
      )
    ).text();
    expect(html).toContain("Who can see it: everyone");
    expect(html).toContain("Comments: allowed");
    expect(html).toContain("Duets: off");
    expect(html).toContain("Stitches: off");
    expect(html).toContain("Approve and publish on TikTok now");
    expect(html).toContain("Approving publishes it on TikTok right away");
    expect(html).not.toContain("<img");

    const done = await postApproval(app, link.token);
    expect(await done.text()).toContain("being published on TikTok now");
  });

  it("enforces proposal digest and single-use execution for apply_ad_tuning", async () => {
    const app = createCmoMcpCallbacksRouter();
    const link = await createCmoHumanApprovalLink({
      action: "apply_ad_tuning",
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      reviewId: REVIEW_ID,
      index: 0,
      campaignId: "camp-1",
      campaignName: "Search Core",
      proposalAction: "exclude",
      text: "free template",
      criterion: null,
      fromMicros: null,
      toMicros: null,
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    });

    const getRes = await app.request(
      `https://mcp.cmo.xyz/approve?token=${encodeURIComponent(link.token)}`,
    );
    const getHtml = await getRes.text();
    expect(getRes.status).toBe(200);
    expect(getHtml).toContain("Search Core");
    expect(getHtml).toContain("free template");
    expect(getHtml).toContain("exclude");
    expect(mocks.decideCmoAdChange).not.toHaveBeenCalled();

    const [review] = await mocks.storedSearchReviews();
    mocks.storedSearchReviews.mockResolvedValueOnce([
      { ...review, name: "Another campaign" },
    ]);
    expect((await postApproval(app, link.token)).status).toBe(409);
    mocks.storedSearchReviews.mockResolvedValueOnce([
      {
        ...review,
        proposals: [{ ...review.proposals[0], text: "our own brand name" }],
      },
    ]);
    expect((await postApproval(app, link.token)).status).toBe(409);
    expect(mocks.verificationDeleteMany).not.toHaveBeenCalled();

    const postRes = await postApproval(app, link.token);
    expect(postRes.status).toBe(200);
    expect(await postRes.text()).toContain("Ad change applied");
    expect(mocks.decideCmoAdChange).toHaveBeenCalledWith(
      { userId: USER_ID, projectId: PROJECT_ID },
      { reviewId: REVIEW_ID, index: 0, decision: "apply" },
    );
  });
});
