import { createHash } from "node:crypto";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";

import type { AuthVariables } from "./auth";
import {
  authMiddleware,
  denialAuditActor,
  isPersonalSokoBotAuthContext,
  isSharedSokoBotAuthContext,
  type PersonalSokoBotAuthenticationContext,
  preAuthenticatedRequests,
  requireAdminAuthContext,
  requireFirstPartyUserAuthContext,
  requireInteractiveAdminAuthContext,
  requireInteractiveUserAuthContext,
  requireOwnerUserContext,
  requirePersonApproval,
  requirePersonalSokoBotAuthContext,
  requireUserContext,
  resolveUserContext,
  type SharedSokoBotAuthenticationContext,
} from "./auth";
import { BEARER_USER_SELECT } from "./auth-active-user";

const {
  verifyApiKeyMock,
  getSessionMock,
  coworkerApiKeyFindUniqueMock,
  coworkerApiKeyUpdateManyMock,
  vendorFindUniqueMock,
  workspaceFindFirstMock,
  oauthAccessTokenFindUniqueMock,
  oauthConsentFindFirstMock,
  userFindUniqueMock,
  rateLimitRedisMock,
  rateLimitEvalMock,
  prismaCalls,
  networkEnv,
} = vi.hoisted(() => ({
  verifyApiKeyMock: vi.fn(),
  getSessionMock: vi.fn(),
  coworkerApiKeyFindUniqueMock: vi.fn(),
  coworkerApiKeyUpdateManyMock: vi.fn(),
  vendorFindUniqueMock: vi.fn(),
  workspaceFindFirstMock: vi.fn(),
  oauthAccessTokenFindUniqueMock: vi.fn(),
  oauthConsentFindFirstMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  rateLimitRedisMock: vi.fn(),
  rateLimitEvalMock: vi.fn(),
  prismaCalls: [] as string[],
  networkEnv: {
    deploymentNetwork: "Preprod" as "Mainnet" | "Preprod" | undefined,
    preprodOn: false,
    disabledByMasumi: false,
    vercelEnv: undefined as "production" | "preview" | undefined,
  },
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      VERCEL_ENV: networkEnv.vercelEnv,
      NETWORK: networkEnv.deploymentNetwork ?? "Preprod",
      configuredNetwork: networkEnv.deploymentNetwork,
      NETWORK_PREPROD_ENABLED: networkEnv.preprodOn,
      missingPreprodMasumiVariables: networkEnv.disabledByMasumi
        ? ["PREPROD_REGISTRY_API_KEY"]
        : undefined,
    }),
  };
});

vi.mock("@/lib/auth", () => ({
  auth: {
    options: {
      advanced: {
        cookiePrefix: "sokosumi-test",
      },
    },
    api: {
      verifyApiKey: verifyApiKeyMock,
      getSession: getSessionMock,
    },
  },
}));

vi.mock("@/lib/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis")>()),
  getRedisRateLimitClient: rateLimitRedisMock,
}));

vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));

vi.mock("@/lib/db/prisma", () => {
  const models: Record<
    string,
    Record<string, (...args: unknown[]) => unknown>
  > = {
    coworkerApiKey: {
      findUnique: coworkerApiKeyFindUniqueMock,
      updateMany: coworkerApiKeyUpdateManyMock,
    },
    vendor: { findUnique: vendorFindUniqueMock },
    workspace: { findFirst: workspaceFindFirstMock },
    user: { findUnique: userFindUniqueMock },
    oauthAccessToken: { findUnique: oauthAccessTokenFindUniqueMock },
    oauthConsent: { findFirst: oauthConsentFindFirstMock },
  };
  return {
    default: new Proxy(models, {
      get: (t, m) =>
        typeof m !== "string"
          ? Reflect.get(t, m)
          : new Proxy(t[m] ?? {}, {
              get: (mt, k) =>
                typeof k !== "string" || k === "then"
                  ? Reflect.get(mt, k)
                  : (...args: unknown[]) => {
                      prismaCalls.push(`${m}.${k}`);
                      const fn = mt[k];
                      if (!fn) throw new Error(`Unexpected Prisma: ${m}.${k}`);
                      return fn(...args);
                    },
            }),
    }),
  };
});

function createApp() {
  const app = new Hono<{
    Variables: AuthVariables;
  }>();

  app.use("*", authMiddleware);
  app.get("/", (c) => {
    return c.json(c.var.authContext);
  });

  return app;
}

/** {@link createApp} rendering errors as Core's API envelope and headers. */
function createAppWithErrorHandler() {
  const app = createApp();
  app.onError(errorHandler);
  return app;
}

/** RFC 6750 §3.1: a valid token without the Core API scope. */
async function expectInsufficientScope(response: Response) {
  expect(response.status).toBe(403);
  expect(response.headers.get("WWW-Authenticate")).toBe(
    'Bearer error="insufficient_scope", scope="sokosumi:api"',
  );
  expect(await response.json()).toMatchObject({ kind: "insufficient_scope" });
}

describe("authMiddleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaCalls.length = 0;
    networkEnv.deploymentNetwork = "Preprod";
    networkEnv.preprodOn = false;
    networkEnv.disabledByMasumi = false;
    rateLimitEvalMock.mockResolvedValue(0);
    rateLimitRedisMock.mockReturnValue(null);

    coworkerApiKeyFindUniqueMock.mockResolvedValue(null);
    coworkerApiKeyUpdateManyMock.mockResolvedValue({ count: 1 });
    vendorFindUniqueMock.mockResolvedValue({ trustTier: "FIRST_PARTY" });
    workspaceFindFirstMock.mockResolvedValue({ organizationId: "org_123" });

    verifyApiKeyMock.mockResolvedValue({
      valid: false,
      key: null,
    });
    getSessionMock.mockResolvedValue(null);
    oauthAccessTokenFindUniqueMock.mockResolvedValue(null);
    oauthConsentFindFirstMock.mockResolvedValue(null);
    userFindUniqueMock.mockResolvedValue({
      role: "user",
      banned: false,
      banExpires: null,
    });
  });

  it("authenticates from dedicated coworker API key bearer token", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: "cow_123",
      sokoBotId: null,
      revokedAt: null,
      expiresAt: null,
      coworker: {
        archivedAt: null,
        vendorId: "01960001-0001-7001-8001-000000000001",
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer coworker_validtoken",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: "01960001-0001-7001-8001-000000000001",
      trustTier: "FIRST_PARTY",
      legacyUnrestricted: false,
    });
    expect(coworkerApiKeyFindUniqueMock).toHaveBeenCalledWith({
      where: {
        keyHash: expect.any(String),
      },
      select: {
        id: true,
        lastUsedAt: true,
        coworkerId: true,
        sokoBotId: true,
        revokedAt: true,
        expiresAt: true,
        chatRoomId: true,
        network: true,
        coworker: {
          select: {
            archivedAt: true,
            vendorId: true,
            legacyUnrestricted: true,
          },
        },
        sokoBot: {
          select: {
            archivedAt: true,
            deletedAt: true,
            userId: true,
            projectId: true,
            workspaceId: true,
            user: {
              select: { role: true, banned: true, banExpires: true },
            },
          },
        },
      },
    });
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
    expect(getSessionMock).not.toHaveBeenCalled();
    expect(oauthAccessTokenFindUniqueMock).not.toHaveBeenCalled();
  });

  it("confines a chat runtime key to the chat runtime routes", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      id: "key_chat",
      coworkerId: "cow_123",
      sokoBotId: null,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      chatRoomId: "01960001-0001-7001-8001-00000000c4a7",
      network: "mainnet",
      coworker: {
        archivedAt: null,
        vendorId: "01960001-0001-7001-8001-000000000001",
      },
    });
    const app = createApp();
    app.get("/v1/coworkers/me/chat-runtime", (c) => c.json(c.var.authContext));
    const headers = { authorization: "Bearer coworker_chattoken" };

    expect((await app.request("http://localhost/", { headers })).status).toBe(
      403,
    );
    const runtime = await app.request(
      "http://localhost/v1/coworkers/me/chat-runtime",
      { headers },
    );
    expect(runtime.status).toBe(200);
    expect(await runtime.json()).toMatchObject({
      chatRuntime: {
        keyId: "key_chat",
        roomId: "01960001-0001-7001-8001-00000000c4a7",
        network: "mainnet",
      },
    });
  });

  it("refuses a Task key on the chat runtime routes", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      id: "key_task",
      coworkerId: "cow_123",
      sokoBotId: null,
      revokedAt: null,
      expiresAt: null,
      chatRoomId: null,
      network: null,
      coworker: {
        archivedAt: null,
        vendorId: "01960001-0001-7001-8001-000000000001",
      },
    });
    const app = createApp();
    app.post("/v1/coworkers/me/chat-runtime/claim", (c) => c.json({}));
    const response = await app.request(
      "http://localhost/v1/coworkers/me/chat-runtime/claim",
      {
        method: "POST",
        headers: { authorization: "Bearer coworker_tasktoken" },
      },
    );
    expect(response.status).toBe(403);
  });

  it.each(["coworker_legacytoken", "sokoBot_currenttoken"])(
    "authenticates %s for a remapped Soko Bot key as the soko bot",
    async (token) => {
      coworkerApiKeyFindUniqueMock.mockResolvedValue({
        coworkerId: null,
        sokoBotId: "01960001-0001-7001-8001-000000000099",
        revokedAt: null,
        expiresAt: null,
        coworker: null,
        sokoBot: {
          archivedAt: null,
          deletedAt: null,
          userId: "user_123",
          workspaceId: "01960001-0001-7001-8001-000000000010",
          user: { role: "user", banned: false, banExpires: null },
        },
      });

      const app = createApp();
      const response = await app.request("http://localhost/", {
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        actor: "sokoBot",
        scope: "personal",
        sokoBotId: "01960001-0001-7001-8001-000000000099",
        userId: "user_123",
        workspaceId: "01960001-0001-7001-8001-000000000010",
        organizationId: "org_123",
      });
      expect(verifyApiKeyMock).not.toHaveBeenCalled();
    },
  );

  it("returns 401 for a Soko Bot API key whose owner is banned", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: null,
      sokoBotId: "01960001-0001-7001-8001-000000000099",
      revokedAt: null,
      expiresAt: null,
      coworker: null,
      sokoBot: {
        archivedAt: null,
        deletedAt: null,
        userId: "user_banned",
        workspaceId: "01960001-0001-7001-8001-000000000010",
        user: { role: "user", banned: true, banExpires: null },
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: { authorization: "Bearer sokoBot_bannedowner" },
    });

    expect(response.status).toBe(401);
    expect(await response.text()).toBe("Invalid or expired agent token");
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
  });

  it("returns 401 for a Soko Bot API key whose owner row is gone", async () => {
    // SokoBot.userId cascades on delete, so a live key with a missing owner
    // should not happen. Cover the dangling relation the same way OAuth does.
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: null,
      sokoBotId: "01960001-0001-7001-8001-000000000099",
      revokedAt: null,
      expiresAt: null,
      coworker: null,
      sokoBot: {
        archivedAt: null,
        deletedAt: null,
        userId: "user_deleted",
        workspaceId: "01960001-0001-7001-8001-000000000010",
        user: null,
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: { authorization: "Bearer sokoBot_deletedowner" },
    });

    expect(response.status).toBe(401);
  });

  it("authenticates a Soko Bot API key once the owner's ban has expired", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: null,
      sokoBotId: "01960001-0001-7001-8001-000000000099",
      revokedAt: null,
      expiresAt: null,
      coworker: null,
      sokoBot: {
        archivedAt: null,
        deletedAt: null,
        userId: "user_ban_expired",
        workspaceId: "01960001-0001-7001-8001-000000000010",
        user: {
          role: "user",
          banned: true,
          banExpires: new Date(Date.now() - 60_000),
        },
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: { authorization: "Bearer sokoBot_expiredban" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "sokoBot",
      scope: "personal",
      sokoBotId: "01960001-0001-7001-8001-000000000099",
      userId: "user_ban_expired",
      workspaceId: "01960001-0001-7001-8001-000000000010",
      organizationId: "org_123",
    });
  });

  it("returns 401 for a Soko Bot API key whose owner left the organization", async () => {
    // Removing the Member row is the whole of an organization exit. The bot,
    // its key and the workspace context stored on that key all survive it.
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: null,
      sokoBotId: "01960001-0001-7001-8001-000000000099",
      revokedAt: null,
      expiresAt: null,
      coworker: null,
      sokoBot: {
        archivedAt: null,
        deletedAt: null,
        userId: "user_left",
        workspaceId: "01960001-0001-7001-8001-000000000010",
        user: { role: "user", banned: false, banExpires: null },
      },
    });
    workspaceFindFirstMock.mockResolvedValue(null);

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: { authorization: "Bearer sokoBot_ownerleft" },
    });

    expect(response.status).toBe(401);
    expect(await response.text()).toBe("Invalid or expired agent token");
    expect(workspaceFindFirstMock).toHaveBeenCalledWith({
      where: {
        id: "01960001-0001-7001-8001-000000000010",
        OR: [
          { userId: "user_left" },
          { organization: { members: { some: { userId: "user_left" } } } },
        ],
      },
      select: { organizationId: true },
    });
  });

  it("authenticates a Soko Bot API key in the owner's personal workspace", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: null,
      sokoBotId: "01960001-0001-7001-8001-000000000099",
      revokedAt: null,
      expiresAt: null,
      coworker: null,
      sokoBot: {
        archivedAt: null,
        deletedAt: null,
        userId: "user_personal",
        workspaceId: "01960001-0001-7001-8001-000000000010",
        user: { role: "user", banned: false, banExpires: null },
      },
    });
    workspaceFindFirstMock.mockResolvedValue({ organizationId: null });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: { authorization: "Bearer sokoBot_personal" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "sokoBot",
      scope: "personal",
      sokoBotId: "01960001-0001-7001-8001-000000000099",
      userId: "user_personal",
      workspaceId: "01960001-0001-7001-8001-000000000010",
      organizationId: null,
    });
  });

  it.each([
    ["project", "01960001-0001-7001-8001-000000000077"],
    ["workspace", null],
  ] as const)(
    "authenticates a shared %s Soko Bot key as its own principal",
    async (scope, projectId) => {
      coworkerApiKeyFindUniqueMock.mockResolvedValue({
        coworkerId: null,
        sokoBotId: "01960001-0001-7001-8001-000000000099",
        revokedAt: null,
        expiresAt: null,
        coworker: null,
        sokoBot: {
          archivedAt: null,
          deletedAt: null,
          userId: null,
          projectId,
          workspaceId: "01960001-0001-7001-8001-000000000010",
          user: null,
        },
      });

      const app = createApp();
      const response = await app.request("http://localhost/", {
        headers: { authorization: "Bearer sokoBot_shared" },
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        actor: "sokoBot",
        scope,
        sokoBotId: "01960001-0001-7001-8001-000000000099",
        userId: null,
        workspaceId: "01960001-0001-7001-8001-000000000010",
        organizationId: "org_123",
        projectId,
      });
      expect(workspaceFindFirstMock).toHaveBeenCalledWith({
        where: {
          id: "01960001-0001-7001-8001-000000000010",
          organizationId: { not: null },
        },
        select: { organizationId: true },
      });
    },
  );

  it("returns 401 for a shared Soko Bot key outside an Organization workspace", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: null,
      sokoBotId: "01960001-0001-7001-8001-000000000099",
      revokedAt: null,
      expiresAt: null,
      coworker: null,
      sokoBot: {
        archivedAt: null,
        deletedAt: null,
        userId: null,
        projectId: null,
        workspaceId: "01960001-0001-7001-8001-000000000010",
        user: null,
      },
    });
    workspaceFindFirstMock.mockResolvedValue(null);

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: { authorization: "Bearer sokoBot_shared" },
    });

    expect(response.status).toBe(401);
  });

  it("does not treat an orchestrator_ token as a Soko Bot API key", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer orchestrator_currenttoken",
      },
    });

    expect(response.status).toBe(401);
    expect(coworkerApiKeyFindUniqueMock).not.toHaveBeenCalled();
    expect(verifyApiKeyMock).toHaveBeenCalled();
  });

  it("rejects the removed orchestrator service token", async () => {
    verifyApiKeyMock.mockResolvedValue({ valid: false, key: null });
    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer test-orchestrator-service-token0",
      },
    });

    expect(response.status).toBe(401);
    expect(coworkerApiKeyFindUniqueMock).not.toHaveBeenCalled();
    expect(verifyApiKeyMock).toHaveBeenCalled();
  });

  it("does not treat a wrong bearer as orchestrator service auth", async () => {
    verifyApiKeyMock.mockResolvedValue({
      valid: false,
      key: null,
    });
    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer wrong-orchestrator-token",
      },
    });

    // Falls through to other schemes and ends unauthenticated/401 path.
    expect(response.status).not.toBe(200);
    expect(verifyApiKeyMock).toHaveBeenCalled();
  });

  it("never authenticates legacy orch_ API keys as the orchestrator actor", async () => {
    verifyApiKeyMock.mockResolvedValue({
      valid: false,
      key: null,
    });
    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        // Pre-hard-cut DB-minted keys; table and verify path are gone.
        authorization: "Bearer orch_deadbeefcafebabedeadbeefcafebabe",
      },
    });

    // Hard cut: must not become actor sokoBot (falls through → 401).
    expect(response.status).toBe(401);
    expect(verifyApiKeyMock).toHaveBeenCalled();
  });

  it("returns 401 for revoked dedicated coworker API key", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: "cow_123",
      revokedAt: new Date(),
      expiresAt: null,
      coworker: {
        archivedAt: null,
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer coworker_revoked",
      },
    });

    expect(response.status).toBe(401);
  });

  it("returns 401 for expired dedicated coworker API key", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: "cow_123",
      revokedAt: null,
      expiresAt: new Date(Date.now() - 1_000),
      coworker: {
        archivedAt: null,
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer coworker_expired",
      },
    });

    expect(response.status).toBe(401);
  });

  it("does not fall back to user auth schemes for invalid coworker-prefixed token", async () => {
    verifyApiKeyMock.mockResolvedValue({
      valid: true,
      key: {
        referenceId: "user_api_key",
        metadata: {
          organizationId: "org_api_key",
        },
      },
    });
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
    });
    oauthConsentFindFirstMock.mockResolvedValue({
      id: "consent_123",
      scopes: ["openid", "sokosumi:api"],
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer coworker_invalid",
      },
    });

    expect(response.status).toBe(401);
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
    expect(oauthAccessTokenFindUniqueMock).not.toHaveBeenCalled();
  });

  it("authenticates Better Auth API key as user and ignores deprecated metadata", async () => {
    verifyApiKeyMock.mockResolvedValue({
      valid: true,
      key: {
        referenceId: "user_api_key",
        metadata: {
          organizationId: "org_api_key",
          coworkerId: "cow_123",
        },
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer token",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_api_key",
      organizationId: null,
      role: "user",
      authenticationMethod: "api_key",
    });
    expect(userFindUniqueMock).toHaveBeenCalledWith({
      where: { id: "user_api_key" },
      select: { role: true, banned: true, banExpires: true },
    });
    expect(verifyApiKeyMock).toHaveBeenCalledWith({
      body: { configId: "default", key: "token" },
    });
    expect(getSessionMock).not.toHaveBeenCalled();
    expect(oauthAccessTokenFindUniqueMock).not.toHaveBeenCalled();
  });

  it("returns 401 for dedicated coworker API key tied to archived coworker", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: "cow_123",
      revokedAt: null,
      expiresAt: null,
      coworker: {
        archivedAt: new Date(),
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer coworker_archived",
      },
    });

    expect(response.status).toBe(401);
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
    expect(oauthAccessTokenFindUniqueMock).not.toHaveBeenCalled();
  });

  it("returns 401 for a Better Auth API key whose owner is banned", async () => {
    verifyApiKeyMock.mockResolvedValue({
      valid: true,
      key: { referenceId: "user_banned" },
    });
    userFindUniqueMock.mockResolvedValue({
      role: "user",
      banned: true,
      banExpires: null,
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer token",
      },
    });

    expect(response.status).toBe(401);
  });

  it("returns 401 for a Better Auth API key whose owner was deleted", async () => {
    verifyApiKeyMock.mockResolvedValue({
      valid: true,
      key: { referenceId: "user_deleted" },
    });
    // `Apikey.referenceId` has no relation to `User`, so the key row outlives
    // the account and Better Auth still reports it as valid.
    userFindUniqueMock.mockResolvedValue(null);

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer token",
      },
    });

    expect(response.status).toBe(401);
  });

  it("authenticates a Better Auth API key once the owner's ban has expired", async () => {
    verifyApiKeyMock.mockResolvedValue({
      valid: true,
      key: { referenceId: "user_ban_expired" },
    });
    userFindUniqueMock.mockResolvedValue({
      role: "user",
      banned: true,
      banExpires: new Date(Date.now() - 60_000),
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer token",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_ban_expired",
      organizationId: null,
      role: "user",
      authenticationMethod: "api_key",
    });
  });

  it.each([
    ["Mainnet", false],
    ["Mainnet", true],
    [undefined, false],
    [undefined, true],
    ["Preprod", false],
    ["Preprod", true],
  ] as const)(
    "handles a Preprod API key while Preprod is switched off (NETWORK=%s, disabledByMasumi=%s)",
    async (deployment, disabledByMasumi) => {
      networkEnv.deploymentNetwork = deployment;
      networkEnv.disabledByMasumi = disabledByMasumi;
      rateLimitRedisMock.mockReturnValue({
        status: "ready",
        eval: rateLimitEvalMock,
      });
      verifyApiKeyMock.mockResolvedValue({
        valid: true,
        key: {
          id: "key_preprod",
          referenceId: "user_api_key",
          prefix: "soko_preprod_",
          rateLimitEnabled: true,
          rateLimitMax: 100,
          rateLimitTimeWindow: 60_000,
        },
      });
      let afterActiveUserLookup: number | undefined;
      userFindUniqueMock.mockImplementationOnce(async () => {
        afterActiveUserLookup ??= prismaCalls.length;
        return { role: "user", banned: false, banExpires: null };
      });
      let reached = false;
      const app = new Hono<{ Variables: AuthVariables }>();
      app.onError(errorHandler);
      app.use("*", authMiddleware);
      app.get("/", (c) => {
        reached = true;
        return c.json(c.var.authContext);
      });
      const response = await app.request("http://localhost/", {
        headers: { authorization: "Bearer soko_preprod_token" },
      });
      if (deployment !== "Preprod") {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          kind: "preprod_off",
          message: "Preprod is switched off",
        });
        expect(reached).toBe(false);
        expect(userFindUniqueMock).toHaveBeenCalledWith({
          where: { id: "user_api_key" },
          select: BEARER_USER_SELECT,
        });
        expect(afterActiveUserLookup).toBeGreaterThan(0);
        expect(prismaCalls.slice(afterActiveUserLookup)).toEqual([]);
        expect(rateLimitRedisMock).not.toHaveBeenCalled();
        expect(rateLimitEvalMock).not.toHaveBeenCalled();
      } else {
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          actor: "user",
          userId: "user_api_key",
          organizationId: null,
          role: "user",
          authenticationMethod: "api_key",
          ...(disabledByMasumi ? { apiKeyNetwork: "preprod" } : {}),
        });
        expect(rateLimitEvalMock).toHaveBeenCalled();
      }
    },
  );

  it("authenticates a Preprod API key while Preprod is on and returns 401 when invalid or inactive while off", async () => {
    networkEnv.deploymentNetwork = "Mainnet";
    const app = createAppWithErrorHandler();
    const req = (token: string) =>
      app.request("http://localhost/", {
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await req("soko_preprod_invalid")).status).toBe(401);
    verifyApiKeyMock.mockResolvedValue({
      valid: true,
      key: { referenceId: "user_api_key", prefix: "soko_preprod_" },
    });
    userFindUniqueMock.mockResolvedValueOnce({
      role: "user",
      banned: true,
      banExpires: null,
    });
    expect((await req("soko_preprod_token")).status).toBe(401);
    networkEnv.preprodOn = true;
    const on = await req("soko_preprod_token");
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ apiKeyNetwork: "preprod" });
  });

  it("falls back to OAuth token when API key is invalid", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: { role: "user", banned: false, banExpires: null },
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
      },
    });
    oauthConsentFindFirstMock.mockResolvedValue({
      id: "consent_123",
      scopes: ["openid", "sokosumi:api"],
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer oauth_token",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_oauth",
      organizationId: null,
      role: "user",
      authenticationMethod: "oauth",
      oauthClientId: "client_123",
    });
    expect(getSessionMock).not.toHaveBeenCalled();
    expect(verifyApiKeyMock).toHaveBeenCalledWith({
      body: { configId: "default", key: "oauth_token" },
    });
    expect(oauthAccessTokenFindUniqueMock).toHaveBeenCalledWith({
      where: {
        token: expect.any(String),
      },
      include: {
        refreshToken: true,
        user: {
          select: { role: true, banned: true, banExpires: true },
        },
        client: {
          select: {
            disabled: true,
            scopes: true,
            skipConsent: true,
          },
        },
      },
    });
    expect(oauthConsentFindFirstMock).toHaveBeenCalledWith({
      where: {
        userId: "user_oauth",
        clientId: "client_123",
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: { scopes: true },
    });
  });

  it("checks a prefixed OAuth access token without trying it as an API key", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      revoked: null,
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: { role: "user", banned: false, banExpires: null },
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
        skipConsent: true,
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer soko_access_token_valid",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      actor: "user",
      userId: "user_oauth",
      authenticationMethod: "oauth",
      // A skipConsent client is first party (ADR 0046).
      firstPartyClient: true,
    });
    // Better Auth stores the SHA-256 base64url digest of the unprefixed token.
    expect(oauthAccessTokenFindUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          token: createHash("sha256").update("valid").digest("base64url"),
        },
      }),
    );
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
  });

  it("returns 401 for an unknown prefixed OAuth access token without trying it as an API key", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer soko_access_token_unknown",
      },
    });

    expect(response.status).toBe(401);
    expect(oauthAccessTokenFindUniqueMock).toHaveBeenCalled();
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
  });

  it("returns 401 for an expired prefixed OAuth access token without trying it as an API key", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() - 60_000),
      revoked: null,
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: { role: "user", banned: false, banExpires: null },
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
        skipConsent: true,
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer soko_access_token_rejected",
      },
    });

    expect(response.status).toBe(401);
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
  });

  it("returns 401 for a prefixed OAuth access token whose refresh grant was revoked", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      revoked: null,
      userId: "user_oauth",
      refreshId: "refresh_123",
      refreshToken: { revoked: new Date() },
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: { role: "user", banned: false, banExpires: null },
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
        skipConsent: true,
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer soko_access_token_rejected",
      },
    });

    expect(response.status).toBe(401);
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
  });

  it("returns 401 for an OAuth token whose user is banned", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      revoked: null,
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: { role: "user", banned: true, banExpires: null },
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
      },
    });
    oauthConsentFindFirstMock.mockResolvedValue({
      id: "consent_123",
      scopes: ["openid", "sokosumi:api"],
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer oauth_token",
      },
    });

    expect(response.status).toBe(401);
  });

  it("returns 401 for an OAuth token whose user row is gone", async () => {
    // `OauthAccessToken.userId` is `onDelete: SetNull`, so a deleted user
    // normally nulls the column. Cover the dangling row as well.
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      revoked: null,
      userId: "user_deleted",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: null,
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
      },
    });
    oauthConsentFindFirstMock.mockResolvedValue({
      id: "consent_123",
      scopes: ["openid", "sokosumi:api"],
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer oauth_token",
      },
    });

    expect(response.status).toBe(401);
  });

  it("returns 401 for an OAuth token whose userId was nulled by deletion", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      revoked: null,
      userId: null,
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: null,
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer oauth_token",
      },
    });

    expect(response.status).toBe(401);
  });

  it("returns 401 for an OAuth access token revoked on its own", async () => {
    // The grant's refresh token is still live: only this access token was
    // withdrawn, which the refresh-token check cannot see.
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      revoked: new Date(),
      userId: "user_oauth",
      refreshId: "refresh_123",
      refreshToken: { revoked: null },
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: { role: "user", banned: false, banExpires: null },
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
      },
    });
    oauthConsentFindFirstMock.mockResolvedValue({
      id: "consent_123",
      scopes: ["openid", "sokosumi:api"],
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer oauth_token",
      },
    });

    expect(response.status).toBe(401);
  });

  it("returns 403 insufficient_scope for OAuth tokens that only have openid scope", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid"],
      user: { role: "user" },
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
      },
    });
    oauthConsentFindFirstMock.mockResolvedValue({
      id: "consent_123",
      scopes: ["openid", "sokosumi:api"],
    });

    const app = createAppWithErrorHandler();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer oauth_openid_only",
      },
    });

    await expectInsufficientScope(response);
    expect(oauthConsentFindFirstMock).not.toHaveBeenCalled();
  });

  it("returns 401, not 403, for a revoked grant whose token also lacks sokosumi:api", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      userId: "user_oauth",
      refreshId: "refresh_123",
      refreshToken: { revoked: new Date() },
      clientId: "client_123",
      scopes: ["openid"],
      user: { role: "user" },
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
      },
    });

    const app = createAppWithErrorHandler();
    const response = await app.request("http://localhost/", {
      headers: { authorization: "Bearer oauth_revoked_openid_only" },
    });

    expect(response.status).toBe(401);
  });

  it("returns 403 insufficient_scope for OAuth tokens that only have openid and offline_access", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "offline_access"],
      user: { role: "user" },
      client: {
        disabled: false,
        scopes: ["openid", "offline_access", "sokosumi:api"],
      },
    });

    const app = createAppWithErrorHandler();
    const response = await app.request("http://localhost/", {
      headers: { authorization: "Bearer oauth_offline_only" },
    });

    await expectInsufficientScope(response);
    expect(oauthConsentFindFirstMock).not.toHaveBeenCalled();
  });

  it("returns 403 insufficient_scope when OAuth consent no longer includes sokosumi:api", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: { role: "user" },
      client: {
        disabled: false,
        scopes: ["openid", "sokosumi:api"],
      },
    });
    oauthConsentFindFirstMock.mockResolvedValue({
      id: "consent_123",
      scopes: ["openid"],
    });

    const app = createAppWithErrorHandler();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer oauth_revoked_api_scope",
      },
    });

    await expectInsufficientScope(response);
  });

  it("returns 403 insufficient_scope when OAuth client no longer allows sokosumi:api", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: { role: "user" },
      client: {
        disabled: false,
        scopes: ["openid"],
      },
    });
    oauthConsentFindFirstMock.mockResolvedValue({
      id: "consent_123",
      scopes: ["openid", "sokosumi:api"],
    });

    const app = createAppWithErrorHandler();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer oauth_client_scope_reduced",
      },
    });

    await expectInsufficientScope(response);
    expect(oauthConsentFindFirstMock).not.toHaveBeenCalled();
  });

  it("returns 401 when OAuth client is disabled", async () => {
    oauthAccessTokenFindUniqueMock.mockResolvedValue({
      token: "hashed_token",
      expiresAt: new Date(Date.now() + 60_000),
      userId: "user_oauth",
      refreshId: null,
      refreshToken: null,
      clientId: "client_123",
      scopes: ["openid", "sokosumi:api"],
      user: { role: "user" },
      client: {
        disabled: true,
        scopes: ["openid", "sokosumi:api"],
      },
    });
    oauthConsentFindFirstMock.mockResolvedValue({
      id: "consent_123",
      scopes: ["openid", "sokosumi:api"],
    });

    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer oauth_client_disabled",
      },
    });

    expect(response.status).toBe(401);
    expect(oauthConsentFindFirstMock).not.toHaveBeenCalled();
  });

  describe("pre-authenticated request", () => {
    const preAuthenticated: AuthVariables = {
      isAuthenticated: true,
      authContext: {
        actor: "user",
        userId: "user_mcp",
        organizationId: null,
        role: "user",
        authenticationMethod: "oauth",
      },
    };

    it("takes the caller Core registered for that Request object", async () => {
      const request = new Request("http://localhost/", {
        headers: { authorization: "Bearer coworker_ignored" },
      });
      preAuthenticatedRequests.set(request, preAuthenticated);

      const response = await createApp().fetch(request);

      expect(await response.json()).toEqual(preAuthenticated.authContext);
      expect(coworkerApiKeyFindUniqueMock).not.toHaveBeenCalled();
      expect(getSessionMock).not.toHaveBeenCalled();
    });

    it("does not carry over to a copy of that Request", async () => {
      const request = new Request("http://localhost/");
      preAuthenticatedRequests.set(request, preAuthenticated);

      const response = await createAppWithErrorHandler().fetch(
        new Request(request),
      );

      expect(response.status).toBe(401);
    });
  });

  describe("first-party client", () => {
    function firstPartyToken(overrides: Record<string, unknown> = {}) {
      return {
        token: "hashed_token",
        expiresAt: new Date(Date.now() + 60_000),
        revoked: null,
        userId: "user_oauth",
        refreshId: null,
        refreshToken: null,
        clientId: "client_first_party",
        scopes: ["openid", "sokosumi:api"],
        user: { role: "user", banned: false, banExpires: null },
        client: {
          disabled: false,
          scopes: ["openid", "sokosumi:api"],
          skipConsent: true,
        },
        ...overrides,
      };
    }

    function requestWithToken() {
      return createAppWithErrorHandler().request("http://localhost/", {
        headers: { authorization: "Bearer oauth_first_party" },
      });
    }

    it("authenticates a token with no consent row", async () => {
      oauthAccessTokenFindUniqueMock.mockResolvedValue(firstPartyToken());

      const response = await requestWithToken();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        actor: "user",
        userId: "user_oauth",
        organizationId: null,
        role: "user",
        authenticationMethod: "oauth",
        oauthClientId: "client_first_party",
        firstPartyClient: true,
      });
    });

    it("returns 401 for a client without the mark and without a consent row", async () => {
      oauthAccessTokenFindUniqueMock.mockResolvedValue(
        firstPartyToken({
          client: {
            disabled: false,
            scopes: ["openid", "sokosumi:api"],
            skipConsent: null,
          },
        }),
      );

      const response = await requestWithToken();

      expect(response.status).toBe(401);
    });

    it("returns 401 when the client is disabled", async () => {
      oauthAccessTokenFindUniqueMock.mockResolvedValue(
        firstPartyToken({
          client: {
            disabled: true,
            scopes: ["openid", "sokosumi:api"],
            skipConsent: true,
          },
        }),
      );

      const response = await requestWithToken();

      expect(response.status).toBe(401);
    });

    it("returns 403 insufficient_scope for a token without sokosumi:api", async () => {
      oauthAccessTokenFindUniqueMock.mockResolvedValue(
        firstPartyToken({ scopes: ["openid"] }),
      );

      const response = await requestWithToken();

      await expectInsufficientScope(response);
    });

    it("returns 401 when the user is banned", async () => {
      oauthAccessTokenFindUniqueMock.mockResolvedValue(
        firstPartyToken({
          user: { role: "user", banned: true, banExpires: null },
        }),
      );

      const response = await requestWithToken();

      expect(response.status).toBe(401);
    });
  });

  it("returns 401 when bearer token is invalid", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer invalid",
      },
    });

    expect(response.status).toBe(401);
  });

  it("authenticates from session when authorization header is missing", async () => {
    getSessionMock.mockResolvedValue({
      session: {
        activeOrganizationId: "org_session",
      },
      user: {
        id: "user_session",
        role: "user",
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_session",
      organizationId: "org_session",
      role: "user",
      authenticationMethod: "session",
    });
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
    expect(oauthAccessTokenFindUniqueMock).not.toHaveBeenCalled();
  });

  it("refuses a session write from an origin production does not allow", async () => {
    getSessionMock.mockResolvedValue({
      session: { id: "session_1", activeOrganizationId: null },
      user: { id: "user_session", role: "user" },
    });
    verifyApiKeyMock.mockResolvedValue({
      valid: true,
      key: { referenceId: "user_key", prefix: null },
    });
    userFindUniqueMock.mockResolvedValue({ id: "user_key", role: "user" });
    const app = new Hono<{ Variables: AuthVariables }>();
    app.onError(errorHandler);
    app.use("*", authMiddleware);
    app.all("/", (c) => c.body(null, 204));
    const send = async (method: string, headers: Record<string, string>) =>
      (await app.request("http://localhost/", { method, headers })).status;
    const preview = "https://web-git-x.preview.sokosumi.com";

    networkEnv.vercelEnv = "production";
    try {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect(await send(method, { origin: preview }), method).toBe(403);
      }
      expect(getSessionMock).not.toHaveBeenCalled();
      expect(await send("GET", { origin: preview })).toBe(204);
      expect(await send("POST", { origin: "https://app.sokosumi.com" })).toBe(
        204,
      );
      // Web's server and native apps send no Origin; a bearer is no cookie.
      expect(await send("POST", {})).toBe(204);
      expect(
        await send("POST", { origin: preview, authorization: "Bearer key" }),
      ).toBe(204);

      networkEnv.vercelEnv = "preview";
      expect(await send("POST", { origin: preview })).toBe(204);
    } finally {
      networkEnv.vercelEnv = undefined;
    }
  });

  it("carries the impersonation marker from an impersonated session", async () => {
    getSessionMock.mockResolvedValue({
      session: {
        activeOrganizationId: null,
        impersonatedBy: "user_admin",
      },
      user: {
        id: "user_target",
        role: "user",
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actor: "user",
      userId: "user_target",
      organizationId: null,
      role: "user",
      authenticationMethod: "session",
      impersonatedBy: "user_admin",
    });
  });

  it("returns 401 when the session belongs to a banned user", async () => {
    // Better Auth's own ban path revokes the sessions too, so what this
    // covers is a ban written straight to the column.
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: "org_session" },
      user: {
        id: "user_session",
        role: "user",
        banned: true,
        banExpires: null,
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(401);
  });

  it("returns 401 when the session user's ban has not expired yet", async () => {
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: "org_session" },
      user: {
        id: "user_session",
        role: "user",
        banned: true,
        banExpires: new Date(Date.now() + 60_000),
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(401);
  });

  it("authenticates a session once the user's ban has expired", async () => {
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: "org_session" },
      user: {
        id: "user_session",
        role: "user",
        banned: true,
        banExpires: new Date(Date.now() - 60_000),
      },
    });

    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
  });

  it("returns 401 when session is missing or invalid", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(401);
    expect(verifyApiKeyMock).not.toHaveBeenCalled();
  });
});

describe("requireAdminAuthContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("allows user role admin", () => {
    expect(
      requireAdminAuthContext({
        actor: "user",
        userId: "user_123",
        organizationId: null,
        role: "admin",
      }),
    ).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "admin",
    });
  });

  it("allows comma-separated roles that include admin", () => {
    expect(
      requireAdminAuthContext({
        actor: "user",
        userId: "user_123",
        organizationId: null,
        role: "user, admin",
      }),
    ).toEqual({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user, admin",
    });
  });

  it("rejects missing admin role", () => {
    expect(() =>
      requireAdminAuthContext({
        actor: "user",
        userId: "user_123",
        organizationId: null,
        role: "user",
      }),
    ).toThrowError("Admin access required");
  });

  it("rejects coworker actor", () => {
    expect(() =>
      requireAdminAuthContext({
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
      }),
    ).toThrowError("User authentication required");
  });

  it("rejects delegated coworker actor", () => {
    expect(() =>
      requireAdminAuthContext({
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
        context: {
          userId: "user_456",
          organizationId: "org_1",
        },
      }),
    ).toThrowError("User authentication required");
  });
});

describe("requireInteractiveUserAuthContext", () => {
  const user = {
    actor: "user" as const,
    userId: "user_123",
    organizationId: null,
    role: "user",
  };

  it("allows a browser session", () => {
    expect(
      requireInteractiveUserAuthContext({
        ...user,
        authenticationMethod: "session",
      }),
    ).toMatchObject({ userId: "user_123" });
  });

  it.each([
    { authenticationMethod: "oauth" as const },
    { authenticationMethod: "oauth" as const, firstPartyClient: true },
    { authenticationMethod: "api_key" as const },
    { authenticationMethod: "api_key" as const, firstPartyClient: true },
    {},
  ])("rejects %o", (credential) => {
    expect(() =>
      requireInteractiveUserAuthContext({ ...user, ...credential }),
    ).toThrowError("Interactive session required");
  });
});

describe("requireFirstPartyUserAuthContext", () => {
  const user = {
    actor: "user" as const,
    userId: "user_123",
    organizationId: null,
    role: "user",
  };

  it.each([
    { authenticationMethod: "session" as const },
    // CMO and the Apple app act for a person who is signed in right there.
    { authenticationMethod: "oauth" as const, firstPartyClient: true },
  ])("allows %o", (credential) => {
    expect(
      requireFirstPartyUserAuthContext({ ...user, ...credential }),
    ).toMatchObject({ userId: "user_123" });
  });

  it.each([
    { authenticationMethod: "oauth" as const },
    { authenticationMethod: "api_key" as const },
    { authenticationMethod: "api_key" as const, firstPartyClient: true },
    {},
  ])("rejects %o", (credential) => {
    expect(() =>
      requireFirstPartyUserAuthContext({ ...user, ...credential }),
    ).toThrowError("Interactive session required");
  });
});

describe("requirePersonApproval", () => {
  const user = {
    actor: "user" as const,
    userId: "user_123",
    organizationId: null,
    role: "user",
  };

  it("allows a browser session", () => {
    expect(
      requirePersonApproval(
        { ...user, authenticationMethod: "session" },
        "/social?projectId=p",
      ),
    ).toMatchObject({ userId: "user_123" });
  });

  // ADR 0077: an agent drafts; a person approves, publishes and sends.
  it.each([
    { ...user, authenticationMethod: "api_key" as const },
    { ...user, authenticationMethod: "oauth" as const },
    { ...user, authenticationMethod: "oauth" as const, firstPartyClient: true },
    user,
    {
      actor: "coworker" as const,
      coworkerId: "cow_1",
      vendorId: "vendor_1",
      context: { userId: "user_123", organizationId: null },
    },
  ])("sends %o to the item's Web page", (authContext) => {
    expect(() =>
      requirePersonApproval(authContext, "/social?projectId=p&postId=x"),
    ).toThrow(
      expect.objectContaining({
        status: 403,
        message: "A person approves this in Sokosumi",
        cause: {
          kind: "person_approval_required",
          extensions: {
            webUrl: "https://example.com/social?projectId=p&postId=x",
          },
        },
      }),
    );
  });
});

describe("requireInteractiveAdminAuthContext", () => {
  it("allows an interactive admin session", () => {
    expect(
      requireInteractiveAdminAuthContext({
        actor: "user",
        userId: "user_123",
        organizationId: null,
        role: "admin",
        authenticationMethod: "session",
      }),
    ).toEqual(
      expect.objectContaining({
        userId: "user_123",
        authenticationMethod: "session",
      }),
    );
  });

  it.each(["api_key", "oauth", undefined] as const)(
    "rejects non-session admin credential %s",
    (authenticationMethod) => {
      expect(() =>
        requireInteractiveAdminAuthContext({
          actor: "user",
          userId: "user_123",
          organizationId: null,
          role: "admin",
          authenticationMethod,
        }),
      ).toThrowError("Interactive admin session required");
    },
  );
});

describe("denialAuditActor", () => {
  it("audits coworker callers as agents", () => {
    expect(
      denialAuditActor({
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
      }),
    ).toEqual({ actorId: "cow_123", actorType: "agent" });
  });

  it("audits Soko Bot callers as agents", () => {
    expect(
      denialAuditActor({
        actor: "sokoBot",
        scope: "personal",
        sokoBotId: "sokobot_123",
        userId: "user_123",
        workspaceId: "ws_123",
        organizationId: null,
      }),
    ).toEqual({ actorId: "sokobot_123", actorType: "agent" });
  });

  it("keeps the historical user shape for anything else", () => {
    expect(
      denialAuditActor({
        actor: "user",
        userId: "user_123",
        organizationId: null,
        role: "user",
      }),
    ).toEqual({ actorId: "unknown", actorType: "user" });
  });
});

describe("requireOwnerUserContext", () => {
  it("returns session user context", () => {
    expect(
      requireOwnerUserContext({
        actor: "user",
        userId: "user_123",
        organizationId: "org_1",
        role: "user",
      }),
    ).toEqual({
      source: "session",
      actor: "user",
      userId: "user_123",
      organizationId: "org_1",
      role: "user",
    });
  });

  it("rejects an agent even with a matching owner user", () => {
    expect(() =>
      requireOwnerUserContext({
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
        context: { userId: "user_123", organizationId: null },
      }),
    ).toThrowError("Agent authentication cannot perform this owner action");
  });
});

describe("resolveUserContext", () => {
  it("returns the session user context", () => {
    expect(
      resolveUserContext({
        actor: "user",
        userId: "user_123",
        organizationId: "org_1",
        role: "user",
      }),
    ).toEqual(
      expect.objectContaining({ source: "session", userId: "user_123" }),
    );
  });

  it("returns the contextual user for a coworker with X-Context headers", () => {
    expect(
      resolveUserContext({
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
        context: { userId: "user_456", organizationId: "org_1" },
      }),
    ).toEqual({
      source: "context",
      userId: "user_456",
      organizationId: "org_1",
    });
  });

  it("returns the owner user for a Soko Bot", () => {
    expect(
      resolveUserContext({
        actor: "sokoBot",
        scope: "personal",
        sokoBotId: "01960001-0001-7001-8001-000000000099",
        userId: "user_123",
        workspaceId: "11111111-1111-7111-8111-111111111111",
        organizationId: "org_1",
      }),
    ).toEqual({
      source: "context",
      userId: "user_123",
      organizationId: "org_1",
    });
  });

  it("returns null for a standalone coworker key", () => {
    expect(
      resolveUserContext({
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
      }),
    ).toBeNull();
  });
});

const personalSokoBot: PersonalSokoBotAuthenticationContext = {
  actor: "sokoBot",
  scope: "personal",
  sokoBotId: "01960001-0001-7001-8001-000000000099",
  userId: "user_123",
  workspaceId: "11111111-1111-7111-8111-111111111111",
  organizationId: null,
};

const sharedSokoBot: SharedSokoBotAuthenticationContext = {
  actor: "sokoBot",
  scope: "project",
  sokoBotId: "01960001-0001-7001-8001-000000000098",
  userId: null,
  workspaceId: "11111111-1111-7111-8111-111111111111",
  organizationId: "org_1",
  projectId: "01960001-0001-7001-8001-000000000077",
};

describe("Soko Bot scope guards", () => {
  it("tells a personal bot from a shared one", () => {
    expect(isPersonalSokoBotAuthContext(personalSokoBot)).toBe(true);
    expect(isSharedSokoBotAuthContext(personalSokoBot)).toBe(false);
    expect(isPersonalSokoBotAuthContext(sharedSokoBot)).toBe(false);
    expect(isSharedSokoBotAuthContext(sharedSokoBot)).toBe(true);
    expect(
      isSharedSokoBotAuthContext({ ...sharedSokoBot, scope: "workspace" }),
    ).toBe(true);
  });

  it("is false for every non-bot actor", () => {
    const user = {
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    } as const;
    const coworker = {
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: TEST_VENDOR_ID,
    } as const;
    for (const authContext of [user, coworker]) {
      expect(isPersonalSokoBotAuthContext(authContext)).toBe(false);
      expect(isSharedSokoBotAuthContext(authContext)).toBe(false);
    }
  });

  it("requirePersonalSokoBotAuthContext passes a personal bot and refuses a shared one", () => {
    expect(requirePersonalSokoBotAuthContext(personalSokoBot)).toBe(
      personalSokoBot,
    );
    expect(() => requirePersonalSokoBotAuthContext(sharedSokoBot)).toThrow(
      expect.objectContaining({ status: 403 }),
    );
  });
});

describe("user context for a shared Soko Bot", () => {
  it("requireUserContext answers 403", () => {
    expect(() => requireUserContext(sharedSokoBot)).toThrow(
      expect.objectContaining({
        status: 403,
        message: "A shared Soko Bot has no user context for this resource",
      }),
    );
  });

  it("resolveUserContext answers 403 rather than null", () => {
    expect(() => resolveUserContext(sharedSokoBot)).toThrow(
      expect.objectContaining({ status: 403 }),
    );
  });

  it("requireUserContext still maps a personal bot to its owner", () => {
    expect(requireUserContext(personalSokoBot)).toEqual({
      source: "context",
      userId: "user_123",
      organizationId: null,
    });
  });
});
