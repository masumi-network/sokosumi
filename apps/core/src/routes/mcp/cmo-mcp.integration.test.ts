import "@hono/zod-openapi";

import { createHash } from "node:crypto";
import { oauthProvider } from "@better-auth/oauth-provider";
import {
  OAUTH_PROVIDER_SCOPES,
  OAUTH_SCOPE_CMO_MCP,
  OAUTH_SCOPE_MCP,
  OAUTH_SCOPE_OFFLINE_ACCESS,
  OAUTH_SCOPE_OPENID,
} from "@sokosumi/utils";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { jwt } from "better-auth/plugins";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import {
  applyOAuthClientPolicy,
  clientRegistrationOptions,
} from "@/lib/auth-oauth-provider";
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_PREFIX,
} from "@/lib/auth-oauth-token-prefixes";
import { hashCmoAgentToken, mintCmoAgentToken } from "@/lib/cmo-mcp/auth";
import {
  cmoMcpOAuthResources,
  cmoMcpResourceIdentifier,
  cmoMcpResourceIdentifiers,
  isCmoMcpHost,
  resolveCmoMcpHostHeader,
} from "@/lib/cmo-mcp/resource";
import {
  mcpOAuthResource,
  mcpResourceIdentifier,
} from "@/lib/sokosumi-mcp/resource";
import authRouter from "@/routes/auth/index";
import apiV1 from "@/routes/v1/index";
import wellKnownRouter from "@/routes/well-known/index";

import cmoMcpRouter from "./cmo";
import mcpRouter from "./index";

type Row = Record<string, unknown>;
type Store = Record<string, Row[]>;
type TestAuth = ReturnType<typeof createAuth>;

const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_A = "33333333-3333-4333-8333-333333333333";
const BOT_A = "44444444-4444-4444-8444-444444444444";
const STRATEGY_A = "55555555-5555-4555-8555-555555555555";
const POST_A = "66666666-6666-4666-8666-666666666666";

const h = vi.hoisted(() => ({
  store: {} as Store,
  auth: undefined as unknown,
  sokoBotStatus: "IDLE" as string,
  paidFor: {
    subscribed: true,
    tier: "growth" as string | null,
    testerCreditsLeft: false,
  },
  overviewCalls: 0,
  requireCuso: vi.fn(),
  listCusosForUser: vi.fn(),
  getCmoOverview: vi.fn(),
  approveMarketingStrategy: vi.fn(),
  requireCmoStrategyFitted: vi.fn(),
  startCmoProductionForProject: vi.fn(),
  newestMarketingStrategy: vi.fn(),
  editCmoDraft: vi.fn(),
  approveCmoDraft: vi.fn(),
  declineCmoDraft: vi.fn(),
  pauseCmoCalendarEntry: vi.fn(),
  initiateProjectSocialConnection: vi.fn(),
  sendCmoMcpChatMessage: vi.fn(),
  listCmoMcpChatHistory: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const find = (model: string, where: Row) =>
    h.store[model]?.find((row) =>
      Object.entries(where).every(([key, value]) => row[key] === value),
    ) ?? null;
  const model = (name: string) => ({
    findUnique: async ({ where }: { where: Row }) => find(name, where),
    findFirst: async ({ where }: { where: Row }) => find(name, where),
    create: async ({ data }: { data: Row }) => {
      const created = {
        id: `row-${(h.store[name]?.length ?? 0) + 1}`,
        ...data,
      };
      h.store[name] = [...(h.store[name] ?? []), created];
      return created;
    },
  });
  return {
    default: {
      user: model("user"),
      apikey: model("apikey"),
      oauthClient: model("oauthClient"),
      oauthConsent: model("oauthConsent"),
      oauthRefreshToken: model("oauthRefreshToken"),
      sokoBot: {
        findUnique: async () => ({ status: h.sokoBotStatus }),
      },
      oauthAccessToken: {
        findUnique: async ({ where }: { where: Row }) => {
          const token = find("oauthAccessToken", where);
          return (
            token && {
              ...token,
              refreshToken: find("oauthRefreshToken", { id: token.refreshId }),
              user: find("user", { id: token.userId }),
              client: find("oauthClient", { clientId: token.clientId }),
            }
          );
        },
      },
    },
  };
});

vi.mock("@/lib/auth", () => ({
  auth: new Proxy(
    {},
    {
      get: (_target, key) => {
        const auth = h.auth as Record<PropertyKey, unknown>;
        return key === "api"
          ? {
              ...(auth.api as object),
              verifyApiKey: async ({
                body,
              }: {
                body: { key?: string; configId?: string };
              }) => {
                // Simulate Better Auth `configId: "default"` only keys.
                const rawKey = body?.key;
                if (typeof rawKey !== "string") return { valid: false };
                const found = h.store.apikey?.find(
                  (row) =>
                    row.configId === "default" &&
                    row.key === hashCmoAgentToken(rawKey),
                );
                return found ? { valid: true, key: found } : { valid: false };
              },
            }
          : auth[key];
      },
    },
  ),
}));

vi.mock("@/services/cmo-cuso.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-cuso.service")>();
  return {
    ...actual,
    requireCuso: h.requireCuso,
    listCusosForUser: h.listCusosForUser,
    startCmoProductionForProject: h.startCmoProductionForProject,
  };
});
vi.mock("@/services/cmo-overview.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-overview.service")>();
  return {
    ...actual,
    getCmoOverview: h.getCmoOverview,
  };
});
vi.mock("@/services/cmo-billing.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-billing.service")>();
  return {
    ...actual,
    cmoPaidFor: async () => h.paidFor,
  };
});
vi.mock("@/services/marketing-strategy.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/marketing-strategy.service")
    >();
  return {
    ...actual,
    approveMarketingStrategy: h.approveMarketingStrategy,
    newestMarketingStrategy: h.newestMarketingStrategy,
    answerMarketingStrategyQuestion: vi.fn(),
  };
});
vi.mock("@/services/cmo-strategy.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-strategy.service")>();
  return {
    ...actual,
    requireCmoStrategyFitted: h.requireCmoStrategyFitted,
    pauseCmoCalendarEntry: h.pauseCmoCalendarEntry,
    requestCmoStrategy: vi.fn(),
    applyCmoPlanAnswers: vi.fn(),
    answerCmoBrandQuestion: vi.fn(),
    fixCmoBrandSection: vi.fn(),
  };
});
vi.mock("@/services/cmo-drafts.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-drafts.service")>();
  return {
    ...actual,
    editCmoDraft: h.editCmoDraft,
    approveCmoDraft: h.approveCmoDraft,
    declineCmoDraft: h.declineCmoDraft,
  };
});
vi.mock(
  "@/services/project-social-connections.service",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/services/project-social-connections.service")
      >();
    return {
      ...actual,
      initiateProjectSocialConnection: h.initiateProjectSocialConnection,
    };
  },
);
vi.mock("@/lib/cmo-mcp/chat", () => ({
  sendCmoMcpChatMessage: h.sendCmoMcpChatMessage,
  listCmoMcpChatHistory: h.listCmoMcpChatHistory,
}));

const CORE = "https://core.example.test";
const WEB = "https://web.example.test";
const MCP = mcpResourceIdentifier(CORE);
const CMO_MCP = cmoMcpResourceIdentifier(CORE);
const CMO_MCP_RESOURCES = cmoMcpResourceIdentifiers(CORE);
const REDIRECT_URI = "http://127.0.0.1:33418/callback";

function createAuth(store: Store) {
  return betterAuth({
    baseURL: CORE,
    basePath: "/auth",
    secret: "owned-offline-auth-fixture-secret-32-characters",
    database: memoryAdapter(store),
    trustedOrigins: [WEB, CORE],
    emailAndPassword: { enabled: true },
    hooks: {
      before: createAuthMiddleware(async (ctx) =>
        applyOAuthClientPolicy(ctx, MCP, CMO_MCP_RESOURCES),
      ),
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      oauthProvider({
        loginPage: `${WEB}/signin`,
        consentPage: `${WEB}/oauth/consent`,
        scopes: [
          ...OAUTH_PROVIDER_SCOPES,
          OAUTH_SCOPE_MCP,
          OAUTH_SCOPE_CMO_MCP,
        ],
        resources: [mcpOAuthResource(CORE), ...cmoMcpOAuthResources(CORE)],
        ...clientRegistrationOptions(MCP, CMO_MCP_RESOURCES),
        grantTypes: ["authorization_code", "refresh_token"],
        prefix: {
          opaqueAccessToken: OAUTH_ACCESS_TOKEN_PREFIX,
          refreshToken: OAUTH_REFRESH_TOKEN_PREFIX,
        },
      }),
    ],
    rateLimit: { enabled: false },
  });
}

const app = new Hono();
app.use(requestId());
app.onError(errorHandler);
app.use("*", async (c, next) => {
  if (!isCmoMcpHost(resolveCmoMcpHostHeader(c.req.raw.headers))) {
    return next();
  }
  const url = new URL(c.req.url);
  if (url.pathname === "/" || url.pathname.startsWith("/callbacks/")) {
    return cmoMcpRouter.fetch(c.req.raw, c.env);
  }
  return next();
});
app.route("/", wellKnownRouter);
app.route("/auth", authRouter);
app.route("/v1", apiV1);
app.route("/mcp/cmo", cmoMcpRouter);
app.route("/mcp", mcpRouter);

let auth: TestAuth;
let cookie: string;
let userId: string;

function makeOverview(overrides: Record<string, unknown> = {}) {
  return {
    cuso: {
      sokoBotId: BOT_A,
      projectId: PROJECT_A,
      createdAt: new Date("2026-11-29T10:00:00.000Z"),
      workspaceId: WORKSPACE_A,
      websiteUrl: "https://acme.io/",
      businessName: "acme.io",
      brandBrain: { summary: "Acme builds developer tools" },
      brandBrainUpdatedAt: new Date("2026-11-29T10:05:00.000Z"),
      brandBrainConfirmedAt: new Date("2026-11-29T10:06:00.000Z"),
    },
    onboardingStep: "accounts",
    media: [],
    postRevisions: { [POST_A]: 2 },
    organizationSlug: "acme",
    projectName: "CMO.xyz · acme.io",
    learning: "done",
    work: null,
    activity: null,
    brandVisual: null,
    brandMedia: null,
    projectLogo: null,
    presenterSet: false,
    upgrade: null,
    routines: [],
    timeZone: "UTC",
    roomId: "77777777-7777-4777-8777-777777777777",
    subscriptionActive: true,
    viewerCanApprove: true,
    brandBrain: { summary: "Acme builds developer tools", questions: [] },
    strategy: {
      summary: "4-week launch plan",
      channels: [],
      funnel: [],
      calendar: [],
      questions: [],
    },
    strategyShort: null,
    strategyCalendarIncomplete: false,
    approvedStrategy: null,
    strategyVersions: [
      {
        id: STRATEGY_A,
        createdAt: new Date("2026-11-29T10:10:00.000Z"),
        approvedAt: null,
      },
    ],
    hiredAt: null,
    botStatus: h.sokoBotStatus,
    updates: [],
    drafts: [
      {
        id: POST_A,
        provider: "x",
        text: "Launch post draft",
        status: "NEEDS_APPROVAL",
        revision: 2,
        scheduledAt: null,
        publishedUrl: null,
        media: [],
      },
    ],
    channels: [],
    upNext: [],
    // Deliberately include a Sokosumi URL on Core's internal overview to prove
    // CMO MCP strips it completely before responding!
    connectChannelUrl: "https://app.sokosumi.com/social?projectId=" + PROJECT_A,
    tiktokEnabled: false,
    adProviders: [],
    measurement: [],
    production: {
      state: "waiting",
      ready: 0,
      total: 0,
      written: 0,
      pictured: 0,
      needPictures: 0,
      withoutPicture: [],
    },
    mailingListSize: 0,
    comments: [],
    billing: {
      tier: "growth",
      interval: "month",
      status: "active",
      periodEnd: new Date("2026-12-29T10:00:00.000Z"),
      cancelAtPeriodEnd: false,
      pendingTier: null,
      hasTesterCredits: false,
      availableCredits: 15000,
      viewerCanManage: true,
      maySkipSubscription: false,
    },
    posts: { NEEDS_APPROVAL: 1 },
    ...overrides,
  };
}

async function postCmoMcp(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  url = `${CORE}/mcp/cmo`,
) {
  return app.request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
  });
}

async function readMcpJson<T = Record<string, unknown>>(
  res: Response,
): Promise<{ raw: string; data: T }> {
  const raw = await res.text();
  if (res.headers.get("content-type")?.includes("text/event-stream")) {
    const dataLines = raw
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    const last = dataLines.at(-1) ?? "{}";
    return { raw, data: JSON.parse(last) as T };
  }
  return { raw, data: JSON.parse(raw) as T };
}

async function issueOAuthAccessToken(options: {
  scope: string;
  resource?: string;
}): Promise<string> {
  const regRes = await app.request(`${CORE}/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Test MCP Client",
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: options.scope,
    }),
  });
  expect(regRes.status).toBe(201);
  const { client_id: clientId } = (await regRes.json()) as {
    client_id: string;
  };

  const verifier = "pkce-verifier-value-that-is-plenty-long-for-oauth-2-1";
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authUrl = new URL(`${CORE}/auth/oauth2/authorize`);
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", options.scope);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", "st-1");
  if (options.resource) {
    authUrl.searchParams.set("resource", options.resource);
  }

  let location = (
    await app.request(authUrl.href, { headers: { cookie } })
  ).headers.get("location");
  expect(location).toBeTruthy();

  if (location?.startsWith(`${WEB}/oauth/consent`)) {
    const query = new URL(location).searchParams.toString();
    const consentRes = await app.request(`${CORE}/auth/oauth2/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ accept: true, oauth_query: query }),
    });
    expect(consentRes.status).toBe(200);
    const body = (await consentRes.json()) as {
      redirect_uri?: string;
      url?: string;
    };
    location = body.redirect_uri ?? body.url ?? null;
  }

  const code = new URL(location ?? "").searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenParams = new URLSearchParams({
    grant_type: "authorization_code",
    code: code ?? "",
    redirect_uri: REDIRECT_URI,
    client_id: clientId,
    code_verifier: verifier,
  });
  if (options.resource) {
    tokenParams.set("resource", options.resource);
  }
  const tokenRes = await app.request(`${CORE}/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenParams.toString(),
  });
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as { access_token: string };
  return tokens.access_token;
}

beforeEach(async () => {
  vi.clearAllMocks();
  h.sokoBotStatus = "IDLE";
  h.paidFor = { subscribed: true, tier: "growth", testerCreditsLeft: false };
  h.overviewCalls = 0;
  h.store = {
    user: [],
    account: [],
    session: [],
    verification: [],
    jwks: [],
    apikey: [],
    oauthAccessToken: [],
    oauthRefreshToken: [],
    oauthResource: [],
    oauthClient: [],
    oauthClientResource: [],
    oauthConsent: [],
  };
  auth = createAuth(h.store);
  h.auth = auth;

  const signUp = await auth.api.signUpEmail({
    body: {
      email: "owner@acme.io",
      name: "Acme Owner",
      password: "fixture-password-long",
    },
    asResponse: true,
  });
  cookie = signUp.headers
    .getSetCookie()
    .map((header) => header.split(";", 1)[0])
    .join("; ");
  userId = String(h.store.user[0]?.id ?? "");

  h.requireCuso.mockResolvedValue({
    sokoBotId: BOT_A,
    projectId: PROJECT_A,
    workspaceId: WORKSPACE_A,
    websiteUrl: "https://acme.io/",
    businessName: "acme.io",
    createdAt: new Date("2026-11-29T10:00:00.000Z"),
    brandBrain: null,
    brandBrainUpdatedAt: null,
    brandBrainConfirmedAt: null,
  });
  h.listCusosForUser.mockResolvedValue([
    {
      projectId: PROJECT_A,
      businessName: "acme.io",
      websiteUrl: "https://acme.io/",
      projectLogo: null,
      organizationId: "org-a",
      organizationName: "Acme",
      hiring: true,
      createdAt: new Date("2026-11-29T10:00:00.000Z"),
    },
    {
      projectId: PROJECT_B,
      businessName: "other.io",
      websiteUrl: "https://other.io/",
      projectLogo: null,
      organizationId: "org-b",
      organizationName: "Other",
      hiring: false,
      createdAt: new Date("2026-11-28T10:00:00.000Z"),
    },
  ]);
  h.getCmoOverview.mockImplementation(async () => {
    h.overviewCalls += 1;
    return makeOverview();
  });
  h.newestMarketingStrategy.mockResolvedValue({ id: STRATEGY_A });
  h.requireCmoStrategyFitted.mockResolvedValue(undefined);
  h.approveMarketingStrategy.mockResolvedValue({
    id: STRATEGY_A,
    approvedAt: new Date("2026-11-29T11:00:00.000Z"),
  });
  h.startCmoProductionForProject.mockResolvedValue(undefined);
  h.initiateProjectSocialConnection.mockResolvedValue({
    connectionId: "conn-x-1",
    redirectUrl: "https://connect.composio.dev/link_xyz",
  });
  h.sendCmoMcpChatMessage.mockResolvedValue({
    messageId: "msg-1",
    roomId: "room-1",
    createdAt: "2026-11-29T11:05:00.000Z",
    deduplicated: false,
  });
  h.listCmoMcpChatHistory.mockResolvedValue({
    roomId: "room-1",
    messages: [
      {
        id: "msg-0",
        senderRole: "cuso",
        senderName: "Cuso",
        content: "Brand Brain is ready for review.",
        createdAt: "2026-11-29T10:05:00.000Z",
        source: null,
      },
    ],
  });
});

describe("CMO.xyz MCP server (/mcp/cmo and https://mcp.cmo.xyz)", () => {
  it("supports unauthenticated initialize, tools/list, SEP-2640 skills/list & skills/get, and skill:// resource reads with zero Sokosumi branding", async () => {
    const initRes = await postCmoMcp({
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "agent", version: "1.0.0" },
      },
    });
    expect(initRes.status).toBe(200);
    const { data: initJson } = await readMcpJson<{
      result: {
        serverInfo: { name: string };
        instructions: string;
        capabilities: { extensions?: Record<string, unknown> };
      };
    }>(initRes);
    expect(initJson.result.serverInfo.name).toBe("cmo-xyz");
    expect(initJson.result.capabilities.extensions).toHaveProperty(
      "io.modelcontextprotocol/skills",
    );
    expect(initJson.result.instructions).not.toMatch(/sokosumi/i);

    const toolsRes = await postCmoMcp({ method: "tools/list", params: {} });
    expect(toolsRes.status).toBe(200);
    const { raw: toolsText, data: toolsJson } = await readMcpJson<{
      result: { tools: Array<{ name: string }> };
    }>(toolsRes);
    expect(toolsText).not.toMatch(/sokosumi/i);
    expect(toolsText).not.toMatch(/✨|sparkles/i);
    const toolNames = toolsJson.result.tools.map((tool) => tool.name);
    expect(toolNames).toHaveLength(14);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "cuso_register",
        "cuso_list",
        "cuso_get_status",
        "cuso_wait",
        "cuso_brand_update",
        "cuso_strategy_request",
        "cuso_strategy_answer_question",
        "cuso_strategy_approve",
        "cuso_get_checkout_link",
        "cuso_connect_channel",
        "cuso_chat_send",
        "cuso_chat_history",
        "cuso_draft_manage",
        "cuso_skills_read",
      ]),
    );

    const skillsRes = await postCmoMcp({ method: "skills/list", params: {} });
    expect(skillsRes.status).toBe(200);
    const { data: skillsJson } = await readMcpJson<{
      result: {
        skills: Array<{
          uri: string;
          resources: Array<{ uri: string; digest: string }>;
        }>;
      };
    }>(skillsRes);
    expect(skillsJson.result.skills).toHaveLength(5);
    expect(skillsJson.result.skills[0]?.resources[0]?.digest).toMatch(
      /^sha256:[a-f0-9]{64}$/,
    );

    const getSkillRes = await postCmoMcp({
      method: "skills/get",
      params: { uri: "skill://cuso/onboarding/SKILL.md" },
    });
    expect(getSkillRes.status).toBe(200);
    const { data: getSkillJson } = await readMcpJson<{
      result: { skill: { uri: string; frontmatter: { name: string } } };
    }>(getSkillRes);
    expect(getSkillJson.result.skill.frontmatter.name).toBe("onboarding");

    const readSkillRes = await postCmoMcp({
      method: "resources/read",
      params: { uri: "skill://cuso/onboarding/SKILL.md" },
    });
    expect(readSkillRes.status).toBe(200);
    const readSkillText = await readSkillRes.text();
    expect(readSkillText).toContain("Cuso Onboarding");
    expect(readSkillText).not.toMatch(/sokosumi/i);

    const promptsRes = await postCmoMcp({ method: "prompts/list", params: {} });
    expect(promptsRes.status).toBe(200);
    const { data: promptsJson } = await readMcpJson<{
      result: { prompts: Array<{ name: string }> };
    }>(promptsRes);
    expect(promptsJson.result.prompts.map((p) => p.name)).toEqual(
      expect.arrayContaining([
        "onboard-cuso",
        "daily-cmo-briefing",
        "review-waiting-drafts",
      ]),
    );
  });

  it("challenges unauthenticated project calls with RFC 9728 metadata and supports custom host mcp.cmo.xyz", async () => {
    const coreUnauth = await postCmoMcp({
      method: "tools/call",
      params: { name: "cuso_list", arguments: {} },
    });
    expect(coreUnauth.status).toBe(401);
    expect(coreUnauth.headers.get("WWW-Authenticate")).toBe(
      `Bearer resource_metadata="${CORE}/.well-known/oauth-protected-resource/mcp/cmo", scope="${OAUTH_SCOPE_CMO_MCP}"`,
    );

    const customHostMeta = await app.request(
      "https://mcp.cmo.xyz/.well-known/oauth-protected-resource",
      { headers: { Host: "mcp.cmo.xyz" } },
    );
    expect(customHostMeta.status).toBe(200);
    expect(await customHostMeta.json()).toEqual({
      resource: "https://mcp.cmo.xyz",
      resource_name: "CMO.xyz (Cuso) MCP",
      authorization_servers: [`${CORE}/auth`],
      scopes_supported: [OAUTH_SCOPE_CMO_MCP, OAUTH_SCOPE_OFFLINE_ACCESS],
      bearer_methods_supported: ["header"],
    });

    const customHostUnauth = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      { Host: "mcp.cmo.xyz" },
      "https://mcp.cmo.xyz/",
    );
    expect(customHostUnauth.status).toBe(401);
    expect(customHostUnauth.headers.get("WWW-Authenticate")).toBe(
      `Bearer resource_metadata="https://mcp.cmo.xyz/.well-known/oauth-protected-resource", scope="${OAUTH_SCOPE_CMO_MCP}"`,
    );

    const getRes = await app.request(`${CORE}/mcp/cmo`, { method: "GET" });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("Allow")).toBe("POST");
  });

  it("enforces strict credential isolation across /mcp/cmo, /mcp, and /v1/**", async () => {
    const { token: agentToken } = await mintCmoAgentToken({
      userId,
      projectId: PROJECT_A,
    });

    // 1. cmo_agent_ token works on /mcp/cmo and is strictly pinned to PROJECT_A
    const listRes = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      { Authorization: `Bearer ${agentToken}` },
    );
    expect(listRes.status).toBe(200);
    const { data: listJson } = await readMcpJson<{
      result: { structuredContent: { cusos: Array<{ projectId: string }> } };
    }>(listRes);
    expect(
      listJson.result.structuredContent.cusos.map((c) => c.projectId),
    ).toEqual([PROJECT_A]);

    // Cross-project access with pinned cmo_agent_ token is refused
    const crossProjectRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_get_status",
          arguments: { projectId: PROJECT_B, section: "overview" },
        },
      },
      { Authorization: `Bearer ${agentToken}` },
    );
    const { data: crossProjectJson } = await readMcpJson<{
      result: { isError?: boolean; content: Array<{ text: string }> };
    }>(crossProjectRes);
    expect(crossProjectJson.result.isError).toBe(true);
    expect(crossProjectJson.result.content[0]?.text).toContain("forbidden");

    // 2. cmo_agent_ token is REJECTED on /v1/** and /mcp
    const v1WithAgent = await app.request(`${CORE}/v1/users/me`, {
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    expect(v1WithAgent.status).toBe(401);

    const mcpWithAgent = await app.request(`${CORE}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${agentToken}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpWithAgent.status).toBe(401);

    // 3. Generic default Sokosumi API key is REJECTED on /mcp/cmo
    const defaultKey = "sk_live_default_sokosumi_api_key";
    h.store.apikey.push({
      id: "default-key-1",
      configId: "default",
      key: hashCmoAgentToken(defaultKey),
      referenceId: userId,
      enabled: true,
    });
    const cmoWithDefaultKey = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      { Authorization: `Bearer ${defaultKey}` },
    );
    expect(cmoWithDefaultKey.status).toBe(401);

    // 4. sokosumi:mcp OAuth JWT (aud: /mcp) is REJECTED on /mcp/cmo
    const sokosumiMcpJwt = await issueOAuthAccessToken({
      scope: `${OAUTH_SCOPE_OPENID} ${OAUTH_SCOPE_MCP} ${OAUTH_SCOPE_OFFLINE_ACCESS}`,
      resource: MCP,
    });
    const cmoWithSokosumiJwt = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      { Authorization: `Bearer ${sokosumiMcpJwt}` },
    );
    expect(cmoWithSokosumiJwt.status).toBe(401);

    // 5. cmo:mcp OAuth JWT (aud: /mcp/cmo) is ACCEPTED on /mcp/cmo and REJECTED on /mcp and /v1/**
    const cmoMcpJwt = await issueOAuthAccessToken({
      scope: `${OAUTH_SCOPE_OPENID} ${OAUTH_SCOPE_CMO_MCP} ${OAUTH_SCOPE_OFFLINE_ACCESS}`,
      resource: CMO_MCP,
    });
    const cmoWithCmoJwt = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      { Authorization: `Bearer ${cmoMcpJwt}` },
    );
    expect(cmoWithCmoJwt.status).toBe(200);
    const { data: cmoListJson } = await readMcpJson<{
      result: { structuredContent: { cusos: Array<{ projectId: string }> } };
    }>(cmoWithCmoJwt);
    expect(
      cmoListJson.result.structuredContent.cusos.map((c) => c.projectId),
    ).toEqual([PROJECT_A, PROJECT_B]);

    const mcpWithCmoJwt = await app.request(`${CORE}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cmoMcpJwt}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpWithCmoJwt.status).toBe(401);

    const v1WithCmoJwt = await app.request(`${CORE}/v1/users/me`, {
      headers: { Authorization: `Bearer ${cmoMcpJwt}` },
    });
    expect(v1WithCmoJwt.status).toBe(401);

    // 6. Opaque sokosumi:api OAuth token is REJECTED on /mcp/cmo
    const apiOpaqueToken = `${OAUTH_ACCESS_TOKEN_PREFIX}opaque_token_123`;
    const cmoWithOpaqueApi = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      { Authorization: `Bearer ${apiOpaqueToken}` },
    );
    expect(cmoWithOpaqueApi.status).toBe(401);
  });

  it("enforces ADR 0077 confirmation gates, zero-Sokosumi status stripping, paid gate before chat, and SSE progress on cuso_wait", async () => {
    const { token: agentToken } = await mintCmoAgentToken({
      userId,
      projectId: PROJECT_A,
    });
    const authHeaders = { Authorization: `Bearer ${agentToken}` };

    // Status strips Sokosumi connectChannelUrl completely
    const statusRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_get_status",
          arguments: { projectId: PROJECT_A, section: "overview" },
        },
      },
      authHeaders,
    );
    const statusText = await statusRes.text();
    expect(statusRes.status).toBe(200);
    expect(statusText).not.toMatch(/sokosumi/i);
    expect(statusText).toContain("strategy_ready");

    // ADR 0077: strategy approval refused without confirm: true
    const approveDenied = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_strategy_approve",
          arguments: { projectId: PROJECT_A, confirm: false },
        },
      },
      authHeaders,
    );
    const { data: approveDeniedJson } = await readMcpJson<{
      result: { isError?: boolean; content: Array<{ text: string }> };
    }>(approveDenied);
    expect(approveDeniedJson.result.isError).toBe(true);
    expect(approveDeniedJson.result.content[0]?.text).toContain(
      "confirmation_required",
    );
    expect(h.approveMarketingStrategy).not.toHaveBeenCalled();

    const approveOk = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_strategy_approve",
          arguments: { projectId: PROJECT_A, confirm: true },
        },
      },
      authHeaders,
    );
    expect(approveOk.status).toBe(200);
    expect(h.approveMarketingStrategy).toHaveBeenCalledTimes(1);
    expect(h.startCmoProductionForProject).toHaveBeenCalledWith(PROJECT_A);

    // ADR 0077: draft approve refused without confirm: true; edit enforces revision
    const draftDenied = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_draft_manage",
          arguments: {
            projectId: PROJECT_A,
            postId: POST_A,
            action: "approve",
            expectedRevision: 2,
          },
        },
      },
      authHeaders,
    );
    expect(
      (await readMcpJson<{ result: { isError?: boolean } }>(draftDenied)).data
        .result.isError,
    ).toBe(true);
    expect(h.approveCmoDraft).not.toHaveBeenCalled();

    const draftEdit = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_draft_manage",
          arguments: {
            projectId: PROJECT_A,
            postId: POST_A,
            action: "edit",
            expectedRevision: 2,
            text: "Updated launch copy",
          },
        },
      },
      authHeaders,
    );
    expect(draftEdit.status).toBe(200);
    expect(h.editCmoDraft).toHaveBeenCalledWith({
      userId,
      projectId: PROJECT_A,
      postId: POST_A,
      revision: 2,
      text: "Updated launch copy",
    });

    // Unpaid PAUSED project cannot burn LLM tokens via cuso_chat_send
    h.sokoBotStatus = "PAUSED";
    h.paidFor = { subscribed: false, tier: null, testerCreditsLeft: false };
    const unpaidChat = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_chat_send",
          arguments: { projectId: PROJECT_A, message: "Hello Cuso" },
        },
      },
      authHeaders,
    );
    expect(
      (await readMcpJson<{ result: { isError?: boolean } }>(unpaidChat)).data
        .result.isError,
    ).toBe(true);
    expect(h.sendCmoMcpChatMessage).not.toHaveBeenCalled();

    // Paid project can send chat and connect channels with signed callback
    h.sokoBotStatus = "IDLE";
    h.paidFor = { subscribed: true, tier: "growth", testerCreditsLeft: false };
    const paidChat = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_chat_send",
          arguments: {
            projectId: PROJECT_A,
            message: "Focus on product demos",
          },
        },
      },
      authHeaders,
    );
    expect(paidChat.status).toBe(200);
    expect(h.sendCmoMcpChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        userId,
        content: "Focus on product demos",
      }),
    );

    const connectRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_connect_channel",
          arguments: { projectId: PROJECT_A, provider: "x" },
        },
      },
      { ...authHeaders, Host: "mcp.cmo.xyz" },
      "https://mcp.cmo.xyz/",
    );
    expect(connectRes.status).toBe(200);
    expect(h.initiateProjectSocialConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT_A,
        provider: "x",
        accountChoice: true,
        callbackUrl: expect.stringMatching(
          /^https:\/\/mcp\.cmo\.xyz\/callbacks\/social\?state=/,
        ),
      }),
    );

    // cuso_wait emits notifications/progress over SSE when progressToken is provided
    const waitRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_wait",
          arguments: {
            projectId: PROJECT_A,
            target: "research",
            timeoutSeconds: 5,
          },
          _meta: { progressToken: "prog-1" },
        },
      },
      authHeaders,
    );
    expect(waitRes.status).toBe(200);
    expect(waitRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await waitRes.text();
    expect(sseText).toContain("notifications/progress");
    expect(sseText).toContain("prog-1");
    expect(sseText).toContain('"reached":true');

    // Live read-only cuso:// resources
    const overviewResource = await postCmoMcp(
      {
        method: "resources/read",
        params: { uri: `cuso://projects/${PROJECT_A}/overview` },
      },
      authHeaders,
    );
    const overviewResourceText = await overviewResource.text();
    expect(overviewResource.status).toBe(200);
    expect(overviewResourceText).toContain("acme.io");
    expect(overviewResourceText).not.toMatch(/sokosumi/i);
  });
});
