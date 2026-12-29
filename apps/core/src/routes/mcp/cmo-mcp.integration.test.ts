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
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notFound } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import {
  alignCmoMcpAuthorizeIssuer,
  applyOAuthClientPolicy,
  clientRegistrationOptions,
  narrowRegisteredOAuthClientScopes,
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

import cmoMcpRouter, { resolveClientIp } from "./cmo";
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
const POST_TIKTOK = "66666666-6666-4666-8666-666666666667";

const h = vi.hoisted(() => ({
  store: {} as Store,
  auth: undefined as unknown,
  sokoBotStatus: "IDLE" as string,
  strategyApprovedAt: null as Date | null,
  paidFor: {
    subscribed: true,
    tier: "growth" as string | null,
    testerCreditsLeft: false,
  },
  overviewCalls: 0,
  sendEmail: vi.fn(),
  requireCuso: vi.fn(),
  listCusosForUser: vi.fn(),
  getCmoOverview: vi.fn(),
  getCmoCatalog: vi.fn(),
  approveMarketingStrategy: vi.fn(),
  requireCmoStrategyFitted: vi.fn(),
  startCmoProductionForProject: vi.fn(),
  newestMarketingStrategy: vi.fn(),
  approveCmoDraft: vi.fn(),
  requireCmoDraftApprovable: vi.fn(),
  declineCmoDraft: vi.fn(),
  readCmoTikTokCreator: vi.fn(),
  pauseCmoCalendarEntry: vi.fn(),
  readCmoPieceText: vi.fn(),
  initiateProjectSocialConnection: vi.fn(),
  disconnectProjectSocialConnection: vi.fn(),
  postCusoMemberMessage: vi.fn(),
  listCmoMcpChatHistory: vi.fn(),
  mayApproveMarketingStrategy: vi.fn(),
  projectSocialConnectionFindFirst: vi.fn(),
  updateSocialPost: vi.fn(),
  cmoPayer: vi.fn(),
  cmoOrganizationId: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const matchesWhere = (row: Row, where: Row) =>
    Object.entries(where).every(([key, value]) => {
      if (value === undefined) return true;
      if (
        value &&
        typeof value === "object" &&
        "contains" in value &&
        typeof (value as { contains: unknown }).contains === "string"
      ) {
        return (
          typeof row[key] === "string" &&
          (row[key] as string).includes(
            (value as { contains: string }).contains,
          )
        );
      }
      if (
        value &&
        typeof value === "object" &&
        "gt" in value &&
        (value as { gt: unknown }).gt instanceof Date
      ) {
        return (
          row[key] instanceof Date &&
          (row[key] as Date).getTime() >
            ((value as { gt: Date }).gt as Date).getTime()
        );
      }
      return row[key] === value;
    });
  const find = (model: string, where: Row) =>
    h.store[model]?.find((row) => matchesWhere(row, where)) ?? null;
  const model = (name: string) => ({
    findUnique: async ({ where }: { where: Row }) => find(name, where),
    findFirst: async ({ where }: { where: Row }) => find(name, where),
    findMany: async ({ where }: { where?: Row } = {}) =>
      (h.store[name] ?? []).filter((row) =>
        where ? matchesWhere(row, where) : true,
      ),
    create: async ({ data }: { data: Row }) => {
      const created = {
        id: `row-${(h.store[name]?.length ?? 0) + 1}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      h.store[name] = [...(h.store[name] ?? []), created];
      return created;
    },
    update: async ({ where, data }: { where: Row; data: Row }) => {
      const row = find(name, where);
      if (row) Object.assign(row, data);
      return row;
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      let count = 0;
      for (const row of h.store[name] ?? []) {
        if (matchesWhere(row, where)) {
          Object.assign(row, data);
          count += 1;
        }
      }
      return { count };
    },
    deleteMany: async ({ where }: { where: Row }) => {
      const rows = h.store[name] ?? [];
      const remaining = rows.filter((row) => !matchesWhere(row, where));
      const count = rows.length - remaining.length;
      h.store[name] = remaining;
      return { count };
    },
  });
  return {
    default: {
      user: model("user"),
      apikey: model("apikey"),
      verification: model("verification"),
      oauthClient: model("oauthClient"),
      oauthConsent: model("oauthConsent"),
      oauthRefreshToken: model("oauthRefreshToken"),
      project: {
        findFirst: async () => ({
          id: PROJECT_A,
          workspaceId: WORKSPACE_A,
          workspace: {
            id: WORKSPACE_A,
            userId,
            organizationId: null,
          },
        }),
      },
      marketingStrategy: {
        findFirst: async ({ where }: { where: Row }) =>
          where.id === STRATEGY_A
            ? {
                id: STRATEGY_A,
                updatedAt: new Date("2026-11-29T10:10:00.000Z"),
                approvedAt: h.strategyApprovedAt,
                plan: { goal: "Grow inbound demos", calendar: [] },
              }
            : null,
      },
      socialPost: {
        findFirst: async ({ where }: { where: Row }) => {
          const draft = {
            status: "NEEDS_APPROVAL",
            firstComment: null,
            media: [],
            quotedPostId: null,
            quotedPost: null,
            scheduledAt: null,
            timezone: null,
            socialConnectionId: null,
            socialConnection: null,
            threadParts: [],
          };
          if (where.id === POST_A)
            return {
              ...draft,
              id: POST_A,
              provider: "x",
              revision: 2,
              text: "Launch post draft",
            };
          if (where.id === POST_TIKTOK)
            return {
              ...draft,
              id: POST_TIKTOK,
              provider: "tiktok",
              revision: 1,
              text: "TikTok demo video",
            };
          return null;
        },
      },
      projectSocialConnection: {
        findFirst: h.projectSocialConnectionFindFirst,
      },
      brandBrain: {
        findUnique: async () => ({ id: "bb-1" }),
      },
      sokoBotTurn: {
        findFirst: async () => null,
      },
      chatRoomMention: {
        findFirst: async () => null,
      },
      sokoBot: {
        findUnique: async () => ({
          status: h.sokoBotStatus,
          sharedRoomId: "room-1",
        }),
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

vi.mock("@/clients/email.client", () => ({ sendEmail: h.sendEmail }));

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
    cmoPayer: h.cmoPayer,
    cmoOrganizationId: h.cmoOrganizationId,
  };
});
vi.mock("@/services/social-posts.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/social-posts.service")>();
  return { ...actual, updateSocialPost: h.updateSocialPost };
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
    readCmoBilling: async () => ({
      tier: h.paidFor.tier,
      interval: "month" as const,
      status: h.paidFor.subscribed ? "active" : null,
      periodEnd: null,
      cancelAtPeriodEnd: false,
      pendingTier: null,
      hasTesterCredits: h.paidFor.testerCreditsLeft,
    }),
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
    mayApproveMarketingStrategy: h.mayApproveMarketingStrategy,
    newestMarketingStrategy: h.newestMarketingStrategy,
    answerMarketingStrategyQuestion: vi.fn(),
  };
});
vi.mock("@/services/cmo-catalog.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-catalog.service")>();
  return {
    ...actual,
    getCmoCatalog: h.getCmoCatalog,
  };
});
vi.mock("@/services/cmo-strategy.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-strategy.service")>();
  return {
    ...actual,
    requireCmoStrategyFitted: h.requireCmoStrategyFitted,
    pauseCmoCalendarEntry: h.pauseCmoCalendarEntry,
    readCmoPieceText: h.readCmoPieceText,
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
    approveCmoDraft: h.approveCmoDraft,
    requireCmoDraftApprovable: h.requireCmoDraftApprovable,
    declineCmoDraft: h.declineCmoDraft,
    readCmoTikTokCreator: h.readCmoTikTokCreator,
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
      disconnectProjectSocialConnection: h.disconnectProjectSocialConnection,
    };
  },
);
vi.mock("@/lib/cmo-mcp/chat", () => ({
  listCmoMcpChatHistory: h.listCmoMcpChatHistory,
}));
vi.mock("@/services/cuso-room-message.service", () => ({
  postCusoMemberMessage: h.postCusoMemberMessage,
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
      after: createAuthMiddleware(async (ctx) => {
        const narrowed = await narrowRegisteredOAuthClientScopes(
          ctx,
          CMO_MCP_RESOURCES,
        );
        if (narrowed !== undefined) {
          return narrowed;
        }
        return await alignCmoMcpAuthorizeIssuer(ctx);
      }),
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

const CMO_MCP_WELL_KNOWN_PATHS = new Set([
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp/cmo",
  "/.well-known/oauth-authorization-server/auth",
]);

const CMO_MCP_AUTH_PATHS = new Set([
  "/auth/oauth2/register",
  "/auth/oauth2/token",
]);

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
  if (
    CMO_MCP_WELL_KNOWN_PATHS.has(url.pathname) ||
    CMO_MCP_AUTH_PATHS.has(url.pathname)
  ) {
    return next();
  }
  throw notFound("Not Found", { kind: "route_not_found" });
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
    emailAsks: { available: false, enabled: false },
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
    postingMode: "cuso",
    postsByHandPaused: false,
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

/** The link in the last approval email, which must go to the owner's address. */
function emailedApprovalUrl(): string {
  const email = h.sendEmail.mock.lastCall?.[0];
  expect(email?.to).toBe(h.store.user[0]?.email);
  const url = /https:\/\/mcp\.cmo\.xyz\/callbacks\/approve\?token=[\w.-]+/.exec(
    email?.html ?? "",
  )?.[0];
  if (!url) throw new Error("No approval link was emailed.");
  return url;
}

beforeEach(async () => {
  vi.clearAllMocks();
  h.sokoBotStatus = "IDLE";
  h.strategyApprovedAt = null;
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
  h.getCmoCatalog.mockResolvedValue({
    plans: [
      {
        tier: "starter",
        name: "Starter",
        interval: "month",
        credits: 5000,
        priceAmount: 9900,
        currency: "usd",
        productId: "prod-starter",
      },
      {
        tier: "growth",
        name: "Growth",
        interval: "year",
        credits: 15000,
        priceAmount: 299000,
        currency: "usd",
        productId: "prod-growth-yr",
      },
    ],
    topUps: [
      {
        name: "1000 Credits",
        credits: 1000,
        priceAmount: 2000,
        currency: "usd",
        productId: "prod-topup",
      },
    ],
  });
  h.readCmoTikTokCreator.mockResolvedValue({
    creator_nickname: "acmebrand",
    privacy_level_options: ["PUBLIC_TO_EVERYONE"],
    comment_disabled: false,
    duet_disabled: true,
    stitch_disabled: false,
    max_video_post_duration_sec: 180,
  });
  h.readCmoPieceText.mockResolvedValue(
    "# Launch Blog Post\n\nFull article copy.",
  );
  h.disconnectProjectSocialConnection.mockResolvedValue({
    connection: { id: "88888888-8888-4888-8888-888888888888" },
    providerRevocation: "succeeded",
  });
  h.newestMarketingStrategy.mockResolvedValue({ id: STRATEGY_A });
  h.mayApproveMarketingStrategy.mockResolvedValue(true);
  h.requireCmoStrategyFitted.mockResolvedValue(undefined);
  h.approveMarketingStrategy.mockResolvedValue({
    id: STRATEGY_A,
    approvedAt: new Date("2026-11-29T11:00:00.000Z"),
  });
  h.startCmoProductionForProject.mockResolvedValue(undefined);
  h.cmoOrganizationId.mockResolvedValue("org-a");
  h.cmoPayer.mockResolvedValue({
    organizationId: "org-a",
    referenceId: "org-a",
  });
  h.updateSocialPost.mockResolvedValue({
    id: POST_A,
    status: "NEEDS_APPROVAL",
    revision: 3,
  });
  h.projectSocialConnectionFindFirst.mockResolvedValue(null);
  h.initiateProjectSocialConnection.mockResolvedValue({
    connectionId: "conn-x-1",
    redirectUrl: "https://connect.composio.dev/link_xyz",
  });
  h.postCusoMemberMessage.mockResolvedValue({
    messageId: "msg-1",
    mentionId: "mention-1",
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
      result: {
        tools: Array<{
          name: string;
          inputSchema?: {
            properties?: { slug?: { enum?: string[]; description?: string } };
          };
        }>;
      };
    }>(toolsRes);
    expect(toolsText).not.toMatch(/sokosumi/i);
    expect(toolsText).not.toMatch(/\u2728|sparkles/i);
    expect(toolsText).not.toContain("—");
    expect(toolsText).not.toContain("–");
    const toolNames = toolsJson.result.tools.map((tool) => tool.name);
    expect(toolNames).toHaveLength(43);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "cuso_plans",
        "cuso_register",
        "cuso_hire",
        "cuso_list",
        "cuso_get_status",
        "cuso_wait",
        "cuso_brand_update",
        "cuso_strategy_request",
        "cuso_strategy_answer_question",
        "cuso_strategy_approve",
        "cuso_ads_budget",
        "cuso_ads_read",
        "cuso_ads_manage",
        "cuso_channel_mode",
        "cuso_email_asks",
        "cuso_presenter",
        "cuso_get_checkout_link",
        "cuso_connect_channel",
        "cuso_chat_send",
        "cuso_chat_history",
        "cuso_piece_text_read",
        "cuso_tiktok_creator_read",
        "cuso_draft_manage",
        "cuso_post_create",
        "cuso_results_read",
        "cuso_media_read",
        "cuso_media_generate",
        "cuso_newsletter_read",
        "cuso_newsletter_manage",
        "cuso_skills_read",
        "cuso_agent_tokens_list",
        "cuso_agent_tokens_revoke",
        "cuso_trends_watchlist_list",
        "cuso_trends_watchlist_manage",
        "cuso_trends_breakouts",
        "cuso_trends_post_detail",
        "cuso_trends_refresh",
        "cuso_competitors_read",
        "cuso_competitors_manage",
        "cuso_seo_read",
        "cuso_seo_work",
        "cuso_show_today",
        "cuso_billing_portal",
      ]),
    );

    // Unauthenticated pre-signup plan discovery works via BOTH cuso_plans tool & cuso://plans resource
    const plansToolRes = await postCmoMcp({
      method: "tools/call",
      params: { name: "cuso_plans", arguments: { billingInterval: "month" } },
    });
    expect(plansToolRes.status).toBe(200);
    const { data: plansToolJson } = await readMcpJson<{
      result: { structuredContent: { plans: Array<{ tier: string }> } };
    }>(plansToolRes);
    expect(plansToolJson.result.structuredContent.plans).toEqual([
      expect.objectContaining({ tier: "starter", interval: "month" }),
    ]);

    const plansResourceRes = await postCmoMcp({
      method: "resources/read",
      params: { uri: "cuso://plans" },
    });
    expect(plansResourceRes.status).toBe(200);
    const plansResourceText = await plansResourceRes.text();
    expect(plansResourceText).toContain("starter");
    expect(plansResourceText).toContain("growth");
    expect(plansResourceText).not.toMatch(/sokosumi/i);

    // cuso_skills_read schema derives its slug enum and description dynamically from CMO_MCP_SKILLS
    const skillsTool = toolsJson.result.tools.find(
      (tool) => tool.name === "cuso_skills_read",
    );
    expect(skillsTool?.inputSchema?.properties?.slug?.enum).toEqual(
      expect.arrayContaining([
        "onboarding",
        "trend-radar",
        "competitors-and-seo",
        "launch-video",
        "marketing-council",
      ]),
    );
    expect(skillsTool?.inputSchema?.properties?.slug?.description).toContain(
      "marketing-council",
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
    expect(skillsJson.result.skills).toHaveLength(9);
    expect(skillsJson.result.skills[0]?.resources[0]?.digest).toMatch(
      /^sha256:[a-f0-9]{64}$/,
    );
    const councilSkill = skillsJson.result.skills.find(
      (item) => item.uri === "skill://cuso/marketing-council/SKILL.md",
    );
    expect(councilSkill?.resources).toHaveLength(13);
    expect(councilSkill?.resources.map((r) => r.uri)).toContain(
      "skill://cuso/marketing-council/references/april-dunford.md",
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

    for (const slug of [
      "trend-radar",
      "competitors-and-seo",
      "launch-video",
      "marketing-council",
    ]) {
      const phase2SkillRes = await postCmoMcp({
        method: "skills/get",
        params: { uri: `skill://cuso/${slug}/SKILL.md` },
      });
      expect(phase2SkillRes.status).toBe(200);
      const { raw: phase2Raw, data: phase2Json } = await readMcpJson<{
        result: { skill: { uri: string; frontmatter: { name: string } } };
      }>(phase2SkillRes);
      expect(phase2Json.result.skill.frontmatter.name).toBe(slug);
      expect(phase2Raw).not.toMatch(/sokosumi|\u2728|—|–/i);
    }

    const readSkillRes = await postCmoMcp({
      method: "resources/read",
      params: { uri: "skill://cuso/onboarding/SKILL.md" },
    });
    expect(readSkillRes.status).toBe(200);
    const readSkillText = await readSkillRes.text();
    expect(readSkillText).toContain("Cuso Onboarding");
    expect(readSkillText).not.toMatch(/sokosumi/i);

    // Unauthenticated SEP-2640 progressive disclosure for Marketing Council + companion advisor dossiers
    const readCouncilRes = await postCmoMcp({
      method: "resources/read",
      params: { uri: "skill://cuso/marketing-council/SKILL.md" },
    });
    expect(readCouncilRes.status).toBe(200);
    const readCouncilText = await readCouncilRes.text();
    expect(readCouncilText).toContain("Marketing Council");
    expect(readCouncilText).toContain("references/april-dunford.md");
    expect(readCouncilText).not.toMatch(/sokosumi|\u2728|—|–/i);

    const readAdvisorRes = await postCmoMcp({
      method: "resources/read",
      params: {
        uri: "skill://cuso/marketing-council/references/april-dunford.md",
      },
    });
    expect(readAdvisorRes.status).toBe(200);
    const readAdvisorText = await readAdvisorRes.text();
    expect(readAdvisorText).toContain("April Dunford");
    expect(readAdvisorText).toContain("Obviously Awesome");
    expect(readAdvisorText).not.toMatch(/sokosumi|\u2728|—|–/i);

    const readCouncilRefsDirRes = await postCmoMcp({
      method: "resources/directory/read",
      params: { uri: "skill://cuso/marketing-council/references" },
    });
    expect(readCouncilRefsDirRes.status).toBe(200);
    expect(await readCouncilRefsDirRes.text()).toContain("april-dunford.md");

    // Tool fallback: cuso_skills_read loads ONLY requested advisors for marketing-council and fails closed otherwise
    const seatedCouncilRes = await postCmoMcp({
      method: "tools/call",
      params: {
        name: "cuso_skills_read",
        arguments: {
          slug: "marketing-council",
          advisors: ["april-dunford", "rory-sutherland"],
        },
      },
    });
    expect(seatedCouncilRes.status).toBe(200);
    const { data: seatedCouncilJson } = await readMcpJson<{
      result: {
        isError?: boolean;
        structuredContent: {
          slug: string;
          advisors: string[];
          markdown: string;
        };
      };
    }>(seatedCouncilRes);
    expect(seatedCouncilJson.result.isError).toBeUndefined();
    expect(seatedCouncilJson.result.structuredContent.advisors).toEqual([
      "april-dunford",
      "rory-sutherland",
    ]);
    expect(seatedCouncilJson.result.structuredContent.markdown).toContain(
      "# April Dunford",
    );
    expect(seatedCouncilJson.result.structuredContent.markdown).toContain(
      "# Rory Sutherland",
    );
    expect(seatedCouncilJson.result.structuredContent.markdown).not.toContain(
      "# Byron Sharp",
    );
    expect(seatedCouncilJson.result.structuredContent.markdown).not.toContain(
      "# Seth Godin",
    );

    const invalidAdvisorsRes = await postCmoMcp({
      method: "tools/call",
      params: {
        name: "cuso_skills_read",
        arguments: {
          slug: "onboarding",
          advisors: ["april-dunford"],
        },
      },
    });
    expect(invalidAdvisorsRes.status).toBe(200);
    const { data: invalidAdvisorsJson } = await readMcpJson<{
      result: { isError?: boolean; content: Array<{ text: string }> };
    }>(invalidAdvisorsRes);
    expect(invalidAdvisorsJson.result.isError).toBe(true);
    expect(
      JSON.parse(invalidAdvisorsJson.result.content[0]?.text ?? "{}"),
    ).toMatchObject({
      error: "invalid_input",
    });

    // Aligns unauthenticated bootstrap policy with advertised directoryRead capability
    const readDirRes = await postCmoMcp({
      method: "resources/directory/read",
      params: { uri: "skill://cuso/onboarding" },
    });
    expect(readDirRes.status).toBe(200);
    expect(await readDirRes.text()).toContain("SKILL.md");

    const promptsRes = await postCmoMcp({ method: "prompts/list", params: {} });
    expect(promptsRes.status).toBe(200);
    const { data: promptsJson } = await readMcpJson<{
      result: { prompts: Array<{ name: string }> };
    }>(promptsRes);
    expect(promptsJson.result.prompts).toHaveLength(6);
    expect(promptsJson.result.prompts.map((p) => p.name)).toEqual(
      expect.arrayContaining([
        "onboard-cuso",
        "daily-cmo-briefing",
        "review-waiting-drafts",
        "adapt-breakout-trend",
        "weekly-marketing-review",
        "marketing-council",
      ]),
    );

    const councilPromptRes = await postCmoMcp({
      method: "prompts/get",
      params: {
        name: "marketing-council",
        arguments: {
          projectId: PROJECT_A,
          question: "Should we raise our starter tier from $99 to $199?",
          advisors: "april-dunford, alex-hormozi, byron-sharp",
        },
      },
    });
    expect(councilPromptRes.status).toBe(200);
    const { raw: councilPromptRaw, data: councilPromptJson } =
      await readMcpJson<{
        result: {
          messages: Array<{ content: { text: string } }>;
        };
      }>(councilPromptRes);
    const councilPromptText =
      councilPromptJson.result.messages[0]?.content.text ?? "";
    expect(councilPromptText).toContain(PROJECT_A);
    expect(councilPromptText).toContain(
      "Should we raise our starter tier from $99 to $199?",
    );
    expect(councilPromptText).toContain(
      "skill://cuso/marketing-council/references/april-dunford.md",
    );
    expect(councilPromptText).toContain("Disagreement Map");
    expect(councilPromptText).toContain("Chair Synthesis");
    expect(councilPromptRaw).not.toMatch(/sokosumi|\u2728|—|–/i);

    const templatesRes = await postCmoMcp({
      method: "resources/templates/list",
      params: {},
    });
    expect(templatesRes.status).toBe(200);
    const { data: templatesJson } = await readMcpJson<{
      result: { resourceTemplates: Array<{ uriTemplate: string }> };
    }>(templatesRes);
    expect(
      templatesJson.result.resourceTemplates.map((item) => item.uriTemplate),
    ).toEqual(
      expect.arrayContaining([
        "cuso://projects/{projectId}/trends/breakouts",
        "cuso://projects/{projectId}/competitors",
        "cuso://projects/{projectId}/seo",
      ]),
    );
  });

  it("challenges unauthenticated Phase 2 tool calls with RFC 9728 metadata", async () => {
    for (const toolName of [
      "cuso_trends_watchlist_list",
      "cuso_trends_watchlist_manage",
      "cuso_trends_breakouts",
      "cuso_trends_post_detail",
      "cuso_trends_refresh",
      "cuso_competitors_read",
      "cuso_competitors_manage",
      "cuso_seo_read",
      "cuso_seo_work",
      "cuso_billing_portal",
    ]) {
      const res = await postCmoMcp(
        {
          method: "tools/call",
          params: { name: toolName, arguments: { projectId: PROJECT_A } },
        },
        { Host: "mcp.cmo.xyz" },
        "https://mcp.cmo.xyz/",
      );
      expect(res.status).toBe(401);
      expect(res.headers.get("WWW-Authenticate")).toContain('scope="cmo:mcp"');
    }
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
      authorization_servers: ["https://mcp.cmo.xyz/auth"],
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

    // Sokosumi's /mcp protected-resource metadata must NEVER be served on Host: mcp.cmo.xyz
    const sokosumiMetaOnCmoHost = await app.request(
      "https://mcp.cmo.xyz/.well-known/oauth-protected-resource/mcp",
      { headers: { Host: "mcp.cmo.xyz" } },
    );
    expect(sokosumiMetaOnCmoHost.status).toBe(404);

    const getRes = await app.request(`${CORE}/mcp/cmo`, { method: "GET" });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("Allow")).toBe("POST");

    // Trusted edge header takes precedence over client-spoofable x-forwarded-for
    expect(
      resolveClientIp(
        new Headers({
          "x-forwarded-for": "1.2.3.4, 5.6.7.8",
          "x-vercel-forwarded-for": "203.0.113.77",
        }),
      ),
    ).toBe("203.0.113.77");
  });

  it("strictly separates dynamic OAuth client registration between Sokosumi MCP and CMO.xyz MCP", async () => {
    // 1. Ordinary Sokosumi client (no scope or sokosumi:mcp) gets ONLY /mcp and ZERO cmo:mcp
    const sokosumiReg = await app.request(`${CORE}/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Sokosumi Client",
        redirect_uris: [REDIRECT_URI],
      }),
    });
    expect(sokosumiReg.status).toBe(201);
    const sokosumiClient = (await sokosumiReg.json()) as {
      client_id: string;
      scope: string;
    };
    expect(sokosumiClient.scope).not.toContain(OAUTH_SCOPE_CMO_MCP);
    expect(sokosumiClient.scope).toContain(OAUTH_SCOPE_MCP);
    const sokosumiLinks = h.store.oauthClientResource.filter(
      (link) => link.clientId === sokosumiClient.client_id,
    );
    expect(sokosumiLinks.map((link) => link.resourceId)).toEqual([MCP]);

    // 2. CMO.xyz client gets ONLY CMO resources and cmo:mcp + offline_access (ZERO sokosumi:mcp or openid)
    const cmoReg = await app.request(`${CORE}/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "CMO Agent",
        redirect_uris: [REDIRECT_URI],
        scope: `${OAUTH_SCOPE_CMO_MCP} ${OAUTH_SCOPE_OFFLINE_ACCESS}`,
      }),
    });
    expect(cmoReg.status).toBe(201);
    const cmoClient = (await cmoReg.json()) as {
      client_id: string;
      scope: string;
    };
    expect(cmoClient.scope).toBe(
      `${OAUTH_SCOPE_CMO_MCP} ${OAUTH_SCOPE_OFFLINE_ACCESS}`,
    );
    expect(cmoClient.scope).not.toContain(OAUTH_SCOPE_MCP);
    expect(cmoClient.scope).not.toContain(OAUTH_SCOPE_OPENID);
    const cmoLinks = h.store.oauthClientResource.filter(
      (link) => link.clientId === cmoClient.client_id,
    );
    expect(cmoLinks.map((link) => link.resourceId)).toEqual(CMO_MCP_RESOURCES);

    // 3. Mixed product registration is refused 400 invalid_scope
    const mixedReg = await app.request(`${CORE}/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Mixed Agent",
        redirect_uris: [REDIRECT_URI],
        scope: `${OAUTH_SCOPE_OPENID} ${OAUTH_SCOPE_MCP} ${OAUTH_SCOPE_CMO_MCP}`,
      }),
    });
    expect(mixedReg.status).toBe(400);
    expect(await mixedReg.json()).toMatchObject({ error: "invalid_scope" });
  });

  it("enforces strict credential isolation across /mcp/cmo, /mcp, and /v1/**", async () => {
    const { token: agentToken } = await mintCmoAgentToken({
      userId,
      projectId: PROJECT_A,
      status: "active",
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
      scope: `${OAUTH_SCOPE_CMO_MCP} ${OAUTH_SCOPE_OFFLINE_ACCESS}`,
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

  it("enforces pending_payment token restriction, ADR 0077 single-use approval links, provider-checked channel replace, owner token revocation, and SSE progress on cuso_wait", async () => {
    // 1. A newly registered pending_payment token is blocked from operational tools
    const { token: pendingToken } = await mintCmoAgentToken({
      userId,
      projectId: PROJECT_A,
      status: "pending_payment",
    });
    const pendingBlocked = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_chat_send",
          arguments: { projectId: PROJECT_A, message: "Should not send" },
        },
      },
      { Authorization: `Bearer ${pendingToken}` },
    );
    const { data: pendingBlockedJson } = await readMcpJson<{
      result: { isError?: boolean; content: Array<{ text: string }> };
    }>(pendingBlocked);
    expect(pendingBlockedJson.result.isError).toBe(true);
    expect(pendingBlockedJson.result.content[0]?.text).toContain(
      "payment_required",
    );

    const { token: agentToken, keyId: activeKeyId } = await mintCmoAgentToken({
      userId,
      projectId: PROJECT_A,
      status: "active",
    });
    const authHeaders = { Authorization: `Bearer ${agentToken}` };

    // 2. Status strips Sokosumi connectChannelUrl completely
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

    // 3. ADR 0077: cuso_strategy_approve issues a single-use human approval link
    // (NEVER directly approves from an agent call!)
    const strategyApprovalRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_strategy_approve",
          arguments: { projectId: PROJECT_A, strategyId: STRATEGY_A },
        },
      },
      { ...authHeaders, Host: "mcp.cmo.xyz" },
      "https://mcp.cmo.xyz/",
    );
    const { data: strategyApprovalJson } = await readMcpJson<{
      result: {
        structuredContent: {
          status: string;
          strategyId: string;
        };
      };
    }>(strategyApprovalRes);
    expect(strategyApprovalJson.result.structuredContent.status).toBe(
      "approval_required",
    );
    expect(strategyApprovalJson.result.structuredContent.strategyId).toBe(
      STRATEGY_A,
    );
    expect(JSON.stringify(strategyApprovalJson)).not.toContain("token=");
    expect(h.approveMarketingStrategy).not.toHaveBeenCalled();

    // Opening GET /callbacks/approve previews without approving; POST /callbacks/approve executes once
    const approvalUrl = new URL(emailedApprovalUrl());
    const previewRes = await app.request(approvalUrl.href, {
      headers: { Host: "mcp.cmo.xyz" },
    });
    expect(previewRes.status).toBe(200);
    expect(h.approveMarketingStrategy).not.toHaveBeenCalled();

    const confirmRes = await app.request(
      "https://mcp.cmo.xyz/callbacks/approve",
      {
        method: "POST",
        headers: {
          Host: "mcp.cmo.xyz",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          token: approvalUrl.searchParams.get("token") ?? "",
        }).toString(),
      },
    );
    expect(confirmRes.status).toBe(200);
    expect(h.approveMarketingStrategy).toHaveBeenCalledTimes(1);
    expect(h.startCmoProductionForProject).toHaveBeenCalledWith(PROJECT_A);

    // 4. ADR 0077: cuso_draft_manage(approve) issues approval link; edit passes agent: true; pause forwards expectedRevision
    const draftApproveLinkRes = await postCmoMcp(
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
      { ...authHeaders, Host: "mcp.cmo.xyz" },
      "https://mcp.cmo.xyz/",
    );
    const { data: draftApproveJson } = await readMcpJson<{
      result: { structuredContent: { status: string } };
    }>(draftApproveLinkRes);
    expect(draftApproveJson.result.structuredContent.status).toBe(
      "approval_required",
    );
    expect(JSON.stringify(draftApproveJson)).not.toContain("token=");
    expect(emailedApprovalUrl()).not.toBe(approvalUrl.href);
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
    expect(h.updateSocialPost).toHaveBeenCalledWith({
      cmo: true,
      agent: true,
      projectId: PROJECT_A,
      workspaceId: WORKSPACE_A,
      organizationId: "org-a",
      userId,
      postId: POST_A,
      revision: 2,
      text: "Updated launch copy",
    });

    const draftPause = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_draft_manage",
          arguments: {
            projectId: PROJECT_A,
            postId: POST_A,
            action: "pause_calendar_entry",
            expectedRevision: 2,
          },
        },
      },
      authHeaders,
    );
    expect(draftPause.status).toBe(200);
    expect(h.pauseCmoCalendarEntry).toHaveBeenCalledWith({
      userId,
      projectId: PROJECT_A,
      entryId: POST_A,
      expectedRevision: 2,
    });

    // 5. Replacing a social connection refuses mismatched provider BEFORE retiring anything
    h.projectSocialConnectionFindFirst.mockResolvedValueOnce({
      id: "88888888-8888-4888-8888-888888888888",
      provider: "linkedin",
    });
    const mismatchReplace = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_connect_channel",
          arguments: {
            projectId: PROJECT_A,
            provider: "x",
            action: "replace",
            socialConnectionId: "88888888-8888-4888-8888-888888888888",
          },
        },
      },
      authHeaders,
    );
    const { data: mismatchJson } = await readMcpJson<{
      result: { isError?: boolean; content: Array<{ text: string }> };
    }>(mismatchReplace);
    expect(mismatchJson.result.isError).toBe(true);
    expect(mismatchJson.result.content[0]?.text).toContain("conflict");
    expect(h.initiateProjectSocialConnection).not.toHaveBeenCalled();

    // 6. Unpaid PAUSED project cannot burn LLM tokens via cuso_chat_send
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
    expect(h.postCusoMemberMessage).not.toHaveBeenCalled();

    // 7. Paid project sends chat returning waitable mentionId and connects channels with signed callback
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
    const { data: paidChatJson } = await readMcpJson<{
      result: { structuredContent: { mentionId: string; nextAction: string } };
    }>(paidChat);
    expect(paidChat.status).toBe(200);
    expect(paidChatJson.result.structuredContent.mentionId).toBe("mention-1");
    expect(paidChatJson.result.structuredContent.nextAction).toContain(
      "chat_reply",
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

    // 8. cuso_wait emits notifications/progress over SSE when progressToken is provided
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

    // 9. Live read-only cuso:// resources (overview, drafts, reports) + piece text + TikTok creator + channel disconnect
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

    const draftsResource = await postCmoMcp(
      {
        method: "resources/read",
        params: { uri: `cuso://projects/${PROJECT_A}/drafts` },
      },
      authHeaders,
    );
    expect(draftsResource.status).toBe(200);
    expect(await draftsResource.text()).toContain("Launch post draft");

    const reportsResource = await postCmoMcp(
      {
        method: "resources/read",
        params: { uri: `cuso://projects/${PROJECT_A}/reports` },
      },
      authHeaders,
    );
    expect(reportsResource.status).toBe(200);
    expect(await reportsResource.text()).toContain("mailingListSize");

    const pieceTextRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_piece_text_read",
          arguments: { projectId: PROJECT_A, entryId: "blog-week-1" },
        },
      },
      authHeaders,
    );
    expect(pieceTextRes.status).toBe(200);
    expect(await pieceTextRes.text()).toContain("Launch Blog Post");

    const tikTokCreatorRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_tiktok_creator_read",
          arguments: { projectId: PROJECT_A, postId: POST_TIKTOK },
        },
      },
      authHeaders,
    );
    const { data: tikTokCreatorJson } = await readMcpJson<{
      result: {
        structuredContent: {
          creatorNickname: string;
          privacyLevelOptions: string[];
          duetDisabled: boolean;
          maxVideoPostDurationSec: number;
        };
      };
    }>(tikTokCreatorRes);
    expect(tikTokCreatorJson.result.structuredContent).toMatchObject({
      creatorNickname: "acmebrand",
      privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
      duetDisabled: true,
      maxVideoPostDurationSec: 180,
    });

    const tikTokMissingSettingsRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_draft_manage",
          arguments: {
            projectId: PROJECT_A,
            postId: POST_TIKTOK,
            action: "approve",
            expectedRevision: 1,
          },
        },
      },
      authHeaders,
    );
    const { data: tikTokErrJson } = await readMcpJson<{
      result: { isError?: boolean; content: Array<{ text: string }> };
    }>(tikTokMissingSettingsRes);
    expect(tikTokErrJson.result.isError).toBe(true);
    expect(tikTokErrJson.result.content[0]?.text).toContain(
      "cuso_tiktok_creator_read",
    );

    h.projectSocialConnectionFindFirst.mockResolvedValueOnce({
      id: "88888888-8888-4888-8888-888888888888",
      provider: "x",
    });
    const disconnectRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_connect_channel",
          arguments: {
            projectId: PROJECT_A,
            provider: "x",
            action: "disconnect",
            socialConnectionId: "88888888-8888-4888-8888-888888888888",
          },
        },
      },
      authHeaders,
    );
    expect(disconnectRes.status).toBe(200);
    expect(h.disconnectProjectSocialConnection).toHaveBeenCalledWith({
      projectId: PROJECT_A,
      workspaceId: WORKSPACE_A,
      userId,
      socialConnectionId: "88888888-8888-4888-8888-888888888888",
    });

    // 10. OAuth owner can list & revoke issued agent tokens via cuso_agent_tokens_list / cuso_agent_tokens_revoke
    const cmoJwt = await issueOAuthAccessToken({
      scope: `${OAUTH_SCOPE_CMO_MCP} ${OAUTH_SCOPE_OFFLINE_ACCESS}`,
      resource: CMO_MCP,
    });
    const listTokensRes = await postCmoMcp(
      {
        method: "tools/call",
        params: { name: "cuso_agent_tokens_list", arguments: {} },
      },
      { Authorization: `Bearer ${cmoJwt}` },
    );
    const { data: listTokensJson } = await readMcpJson<{
      result: {
        structuredContent: { tokens: Array<{ keyId: string }> };
      };
    }>(listTokensRes);
    expect(
      listTokensJson.result.structuredContent.tokens.map((t) => t.keyId),
    ).toContain(activeKeyId);

    const revokeRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_agent_tokens_revoke",
          arguments: { keyId: activeKeyId },
        },
      },
      { Authorization: `Bearer ${cmoJwt}` },
    );
    expect(revokeRes.status).toBe(200);

    // Revoked agent token is immediately rejected with 401
    const afterRevoke = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      authHeaders,
    );
    expect(afterRevoke.status).toBe(401);
  });

  it("completes end-to-end RFC 9728 -> RFC 8414 -> RFC 7591 OAuth on mcp.cmo.xyz for scope-omitting and scopes_supported clients while keeping Sokosumi isolated", async () => {
    // 1. Start from GET /.well-known/oauth-protected-resource on Host: mcp.cmo.xyz
    const prmRes = await app.request(
      "https://mcp.cmo.xyz/.well-known/oauth-protected-resource",
      { headers: { Host: "mcp.cmo.xyz" } },
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
      scopes_supported: string[];
    };
    expect(prm.resource).toBe("https://mcp.cmo.xyz");
    expect(prm.authorization_servers).toHaveLength(1);

    // 2. Follow the EXACT authorization_servers[0] URL returned by RFC 9728
    const asUrl = new URL(prm.authorization_servers[0] ?? "");
    const asMetaRes = await app.request(
      `${asUrl.origin}/.well-known/oauth-authorization-server${asUrl.pathname}`,
      { headers: { Host: asUrl.host } },
    );
    expect(asMetaRes.status).toBe(200);
    const asMeta = (await asMetaRes.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      scopes_supported: string[];
    };
    expect(asMeta.issuer).toBe(prm.authorization_servers[0]);
    expect(asMeta.scopes_supported).toEqual([
      OAUTH_SCOPE_OFFLINE_ACCESS,
      OAUTH_SCOPE_CMO_MCP,
    ]);
    expect(asMeta.scopes_supported).not.toContain(OAUTH_SCOPE_OPENID);
    expect(asMeta.scopes_supported).not.toContain(OAUTH_SCOPE_MCP);
    expect(asMeta.scopes_supported).not.toContain("sokosumi:api");

    const completeOAuthFlow = async (input: {
      clientName: string;
      registerScope?: string;
      authorizeScope: string;
      resource: string;
      registrationEndpoint: string;
      authorizationEndpoint: string;
      tokenEndpoint: string;
      expectedIssuer: string;
    }) => {
      const regUrl = new URL(input.registrationEndpoint);
      const regRes = await app.request(regUrl.href, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: regUrl.host,
        },
        body: JSON.stringify({
          client_name: input.clientName,
          redirect_uris: [REDIRECT_URI],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          ...(input.registerScope ? { scope: input.registerScope } : {}),
        }),
      });
      expect(regRes.status).toBe(201);
      const registered = (await regRes.json()) as {
        client_id: string;
        scope: string;
      };
      expect(registered.scope).toBe(
        `${OAUTH_SCOPE_CMO_MCP} ${OAUTH_SCOPE_OFFLINE_ACCESS}`,
      );
      expect(registered.scope).not.toContain(OAUTH_SCOPE_OPENID);
      expect(registered.scope).not.toContain(OAUTH_SCOPE_MCP);

      const verifier = `verifier-${input.clientName.replace(/\s+/g, "-")}-1234567890abcdef`;
      const challenge = createHash("sha256")
        .update(verifier)
        .digest("base64url");
      const authUrl = new URL(input.authorizationEndpoint);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("client_id", registered.client_id);
      authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
      authUrl.searchParams.set("scope", input.authorizeScope);
      authUrl.searchParams.set("state", "oauth-e2e-state");
      authUrl.searchParams.set("code_challenge", challenge);
      authUrl.searchParams.set("code_challenge_method", "S256");
      authUrl.searchParams.set("resource", input.resource);

      let location = (
        await app.request(authUrl.href, {
          headers: { cookie, Host: authUrl.host },
        })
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

      const callbackUrl = new URL(location ?? "");
      const code = callbackUrl.searchParams.get("code");
      expect(code).toBeTruthy();
      expect(callbackUrl.searchParams.get("iss")).toBe(input.expectedIssuer);

      const tokenUrl = new URL(input.tokenEndpoint);
      const tokenRes = await app.request(tokenUrl.href, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Host: tokenUrl.host,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: code ?? "",
          redirect_uri: REDIRECT_URI,
          client_id: registered.client_id,
          code_verifier: verifier,
          resource: input.resource,
        }).toString(),
      });
      expect(tokenRes.status).toBe(200);
      const tokens = (await tokenRes.json()) as {
        access_token: string;
        refresh_token?: string;
        id_token?: string;
      };
      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        idToken: tokens.id_token,
        clientId: registered.client_id,
      };
    };

    // 3a. Scope-omitting RFC 7591 client (Claude Code / MCP SDK) on mcp.cmo.xyz
    const claudeFlow = await completeOAuthFlow({
      clientName: "Claude Code",
      authorizeScope: OAUTH_SCOPE_CMO_MCP,
      resource: "https://mcp.cmo.xyz",
      registrationEndpoint: asMeta.registration_endpoint,
      authorizationEndpoint: asMeta.authorization_endpoint,
      tokenEndpoint: asMeta.token_endpoint,
      expectedIssuer: asMeta.issuer,
    });
    const claudeCall = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      {
        Authorization: `Bearer ${claudeFlow.accessToken}`,
        Host: "mcp.cmo.xyz",
      },
      "https://mcp.cmo.xyz/",
    );
    expect(claudeCall.status).toBe(200);

    // 3b. Client registering and authorizing with RFC 8414 scopes_supported (Codex) on mcp.cmo.xyz
    const codexFlow = await completeOAuthFlow({
      clientName: "Codex",
      registerScope: asMeta.scopes_supported.join(" "),
      authorizeScope: asMeta.scopes_supported.join(" "),
      resource: "https://mcp.cmo.xyz",
      registrationEndpoint: asMeta.registration_endpoint,
      authorizationEndpoint: asMeta.authorization_endpoint,
      tokenEndpoint: asMeta.token_endpoint,
      expectedIssuer: asMeta.issuer,
    });
    expect(codexFlow.idToken).toBeUndefined();
    expect(codexFlow.refreshToken).toBeTruthy();
    const codexAccessPayload = JSON.parse(
      Buffer.from(
        codexFlow.accessToken.split(".")[1] ?? "",
        "base64url",
      ).toString("utf8"),
    ) as { aud?: unknown };
    expect(codexAccessPayload.aud).toBe("https://mcp.cmo.xyz");
    const codexCall = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      {
        Authorization: `Bearer ${codexFlow.accessToken}`,
        Host: "mcp.cmo.xyz",
      },
      "https://mcp.cmo.xyz/",
    );
    expect(codexCall.status).toBe(200);

    // CMO tokens are strictly rejected at Sokosumi /mcp and /v1
    const cmoAtMcp = await app.request(`${CORE}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${claudeFlow.accessToken}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(cmoAtMcp.status).toBe(401);
    const cmoAtV1 = await app.request(`${CORE}/v1/users/me`, {
      headers: { Authorization: `Bearer ${codexFlow.accessToken}` },
    });
    expect(cmoAtV1.status).toBe(401);

    // 4. Path-based /mcp/cmo discovery also works for scope-omitting clients
    const pathPrm = (await (
      await app.request(`${CORE}/.well-known/oauth-protected-resource/mcp/cmo`)
    ).json()) as { authorization_servers: string[] };
    const pathAsUrl = new URL(pathPrm.authorization_servers[0] ?? "");
    const pathAsMeta = (await (
      await app.request(
        `${pathAsUrl.origin}/.well-known/oauth-authorization-server${pathAsUrl.pathname}`,
      )
    ).json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      scopes_supported: string[];
    };
    expect(pathAsMeta.issuer).toBe(`${CORE}/auth/cmo`);
    expect(pathAsMeta.scopes_supported).toEqual([
      OAUTH_SCOPE_OFFLINE_ACCESS,
      OAUTH_SCOPE_CMO_MCP,
    ]);
    expect(pathAsMeta.scopes_supported).not.toContain(OAUTH_SCOPE_OPENID);
    expect(pathAsMeta.scopes_supported).not.toContain(OAUTH_SCOPE_MCP);
    const pathFlow = await completeOAuthFlow({
      clientName: "Path CMO Client",
      authorizeScope: OAUTH_SCOPE_CMO_MCP,
      resource: CMO_MCP,
      registrationEndpoint: pathAsMeta.registration_endpoint,
      authorizationEndpoint: pathAsMeta.authorization_endpoint,
      tokenEndpoint: pathAsMeta.token_endpoint,
      expectedIssuer: pathAsMeta.issuer,
    });
    const pathCall = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      { Authorization: `Bearer ${pathFlow.accessToken}` },
    );
    expect(pathCall.status).toBe(200);

    // 5. Sokosumi /mcp clients still register & authorize cleanly and stay isolated from CMO
    const sokosumiToken = await issueOAuthAccessToken({
      scope: `${OAUTH_SCOPE_OPENID} ${OAUTH_SCOPE_MCP} ${OAUTH_SCOPE_OFFLINE_ACCESS}`,
      resource: MCP,
    });
    const sokosumiAtCmo = await postCmoMcp(
      { method: "tools/call", params: { name: "cuso_list", arguments: {} } },
      { Authorization: `Bearer ${sokosumiToken}` },
    );
    expect(sokosumiAtCmo.status).toBe(401);

    // 6. Mixed grants and sokosumi:mcp on CMO registration endpoint remain strictly rejected
    const sokosumiOnCmoReg = await app.request(asMeta.registration_endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: new URL(asMeta.registration_endpoint).host,
      },
      body: JSON.stringify({
        client_name: "Wrong Host Client",
        redirect_uris: [REDIRECT_URI],
        scope: OAUTH_SCOPE_MCP,
      }),
    });
    expect(sokosumiOnCmoReg.status).toBe(400);
    expect(await sokosumiOnCmoReg.json()).toMatchObject({
      error: "invalid_scope",
    });

    const mixedAuthorize = await app.request(
      `${CORE}/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: claudeFlow.clientId,
        redirect_uri: REDIRECT_URI,
        scope: `${OAUTH_SCOPE_MCP} ${OAUTH_SCOPE_CMO_MCP}`,
        state: "mixed-state",
        code_challenge: createHash("sha256")
          .update("mixed-verifier-long-enough-123456")
          .digest("base64url"),
        code_challenge_method: "S256",
        resource: "https://mcp.cmo.xyz",
      }).toString()}`,
      { headers: { cookie } },
    );
    expect(mixedAuthorize.status).toBe(400);
    expect(await mixedAuthorize.json()).toMatchObject({
      error: "invalid_scope",
    });
  });

  it("validates resource projectId UUIDs, maps HTTPException(404) to ResourceNotFoundError, sanitizes resource errors, refuses batched subscriptions/listen, and returns conflict for already-approved strategies", async () => {
    const { token: agentToken } = await mintCmoAgentToken({
      userId,
      projectId: PROJECT_A,
      status: "active",
    });
    const authHeaders = { Authorization: `Bearer ${agentToken}` };

    // 1. Non-UUID projectId on section and chat resources returns InvalidParams (-32602)
    for (const uri of [
      "cuso://projects/not-a-uuid/overview",
      "cuso://projects/not-a-uuid/chat/recent",
    ]) {
      const res = await postCmoMcp(
        { method: "resources/read", params: { uri } },
        authHeaders,
      );
      const { data } = await readMcpJson<{
        error?: { code: number; message: string };
      }>(res);
      expect(data.error?.code).toBe(-32602);
      expect(data.error?.message).toContain("UUID");
    }

    // 2. HTTPException(404) maps to ResourceNotFoundError (-32602 with data.uri) with sanitized message
    h.getCmoOverview.mockRejectedValueOnce(
      new HTTPException(404, {
        message: "Project missing at https://app.sokosumi.com/cmo",
      }),
    );
    const notFoundUri = `cuso://projects/${PROJECT_A}/overview`;
    const notFoundRes = await postCmoMcp(
      {
        method: "resources/read",
        params: { uri: notFoundUri },
      },
      authHeaders,
    );
    const { raw: notFoundRaw, data: notFoundData } = await readMcpJson<{
      error?: { code: number; message: string; data?: { uri?: string } };
    }>(notFoundRes);
    expect(notFoundData.error?.code).toBe(-32602);
    expect(notFoundData.error?.data).toEqual({ uri: notFoundUri });
    expect(notFoundData.error?.message).toContain("Project missing");
    expect(notFoundRaw).not.toMatch(/sokosumi/i);

    // 3. Unexpected resource error sanitizes Sokosumi references before surfacing
    h.requireCuso.mockRejectedValueOnce(
      new Error("Sokosumi upstream timeout at https://api.sokosumi.com/v1"),
    );
    const errRes = await postCmoMcp(
      {
        method: "resources/read",
        params: { uri: `cuso://projects/${PROJECT_A}/chat/recent` },
      },
      authHeaders,
    );
    const { raw: errRaw, data: errData } = await readMcpJson<{
      error?: { code: number; message: string };
    }>(errRes);
    expect(errData.error?.code).toBe(-32603);
    expect(errRaw).not.toMatch(/sokosumi/i);

    // 4. JSON-RPC batch containing subscriptions/listen is refused cleanly
    const batchRes = await app.request(`${CORE}/mcp/cmo`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...authHeaders,
      },
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", id: 2, method: "subscriptions/listen" },
      ]),
    });
    expect(batchRes.status).toBe(200);
    const batchJson = (await batchRes.json()) as Array<{
      id: number;
      error: { code: number; message: string };
    }>;
    expect(batchJson).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 2,
          error: expect.objectContaining({ code: -32601 }),
        }),
      ]),
    );

    // 5. cuso_strategy_approve on an already-approved strategy returns conflict without minting a link
    h.strategyApprovedAt = new Date("2026-11-29T10:20:00.000Z");
    const alreadyApprovedRes = await postCmoMcp(
      {
        method: "tools/call",
        params: {
          name: "cuso_strategy_approve",
          arguments: { projectId: PROJECT_A, strategyId: STRATEGY_A },
        },
      },
      authHeaders,
    );
    const { data: alreadyApprovedJson } = await readMcpJson<{
      result: { isError?: boolean; content: Array<{ text: string }> };
    }>(alreadyApprovedRes);
    expect(alreadyApprovedJson.result.isError).toBe(true);
    expect(alreadyApprovedJson.result.content[0]?.text).toContain("conflict");
    expect(h.store.verification).toHaveLength(0);
  });
});
