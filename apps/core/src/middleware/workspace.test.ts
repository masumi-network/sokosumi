import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";

const {
  captureExternalServiceErrorMock,
  verifyApiKeyMock,
  getSessionMock,
  coworkerApiKeyFindUniqueMock,
  coworkerApiKeyUpdateManyMock,
  vendorFindUniqueMock,
  prismaTransactionMock,
  resolveWorkspaceForContextMock,
  memberFindFirstMock,
  userFindUniqueMock,
  memberFindUniqueMock,
  workspaceFindFirstMock,
} = vi.hoisted(() => ({
  captureExternalServiceErrorMock: vi.fn(),
  verifyApiKeyMock: vi.fn(),
  getSessionMock: vi.fn(),
  coworkerApiKeyFindUniqueMock: vi.fn(),
  coworkerApiKeyUpdateManyMock: vi.fn(),
  vendorFindUniqueMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  resolveWorkspaceForContextMock: vi.fn(),
  memberFindFirstMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  workspaceFindFirstMock: vi.fn(),
}));

vi.mock("@/lib/external-service-errors", () => ({
  captureExternalServiceError: (...args: unknown[]) =>
    captureExternalServiceErrorMock(...args),
}));

vi.mock("@sentry/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/node")>();

  return {
    ...actual,
  };
});

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      verifyApiKey: verifyApiKeyMock,
      getSession: getSessionMock,
    },
  },
}));

vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    coworkerApiKey: {
      findUnique: coworkerApiKeyFindUniqueMock,
      updateMany: coworkerApiKeyUpdateManyMock,
    },
    vendor: {
      findUnique: vendorFindUniqueMock,
    },
    user: {
      findUnique: userFindUniqueMock,
    },
    member: {
      findFirst: memberFindFirstMock,
      findUnique: memberFindUniqueMock,
    },
    workspace: {
      findFirst: workspaceFindFirstMock,
    },
    $transaction: prismaTransactionMock,
  },
}));

vi.mock("@sokosumi/database/repositories", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@sokosumi/database/repositories")>();
  return {
    ...actual,
    workspaceRepository: {
      resolveWorkspaceForContext: (...args: unknown[]) =>
        resolveWorkspaceForContextMock(...args),
    },
  };
});

function createApp(includeWorkspaceContext: boolean) {
  const app = new OpenAPIHonoWithAuth({
    includeWorkspaceContext,
  });

  app.get("/", (c) => {
    return c.json({
      authContext: c.var.authContext,
      workspaceContext: c.var.workspaceContext,
    });
  });

  return app;
}

describe("workspaceMiddleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    verifyApiKeyMock.mockResolvedValue({
      valid: false,
      key: null,
    });
    getSessionMock.mockResolvedValue(null);
    coworkerApiKeyFindUniqueMock.mockResolvedValue(null);
    coworkerApiKeyUpdateManyMock.mockResolvedValue({ count: 1 });
    vendorFindUniqueMock.mockResolvedValue({ trustTier: "FIRST_PARTY" });
    memberFindFirstMock.mockResolvedValue(null);
    userFindUniqueMock.mockResolvedValue(null);
    memberFindUniqueMock.mockResolvedValue(null);
    resolveWorkspaceForContextMock.mockResolvedValue({
      id: "workspace_123",
      userId: "user_123",
      organizationId: null,
    });
  });

  it("keeps workspaceContext null when the middleware is not included", async () => {
    getSessionMock.mockResolvedValue({
      session: {
        activeOrganizationId: "org_existing",
      },
      user: {
        id: "user_123",
      },
    });
    memberFindUniqueMock.mockResolvedValue({
      id: "member_123",
      role: "member",
    });

    const app = createApp(false);
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authContext: {
        actor: "user",
        userId: "user_123",
        organizationId: "org_existing",
        activeOrganizationMembership: { id: "member_123", role: "member" },
        role: "user",
        authenticationMethod: "session",
      },
      workspaceContext: null,
    });
    expect(resolveWorkspaceForContextMock).not.toHaveBeenCalled();
  });

  it("leaves workspaceContext null when personal workspace is missing", async () => {
    const { PersonalWorkspaceMissingError } = await import(
      "@sokosumi/database/repositories"
    );
    getSessionMock.mockResolvedValue({
      session: {
        activeOrganizationId: null,
      },
      user: {
        id: "user_123",
      },
    });
    resolveWorkspaceForContextMock.mockRejectedValueOnce(
      new PersonalWorkspaceMissingError(),
    );

    const app = createApp(true);
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authContext: {
        actor: "user",
        userId: "user_123",
        organizationId: null,
        role: "user",
        authenticationMethod: "session",
      },
      workspaceContext: null,
    });
    expect(resolveWorkspaceForContextMock).toHaveBeenCalledWith(
      "user_123",
      null,
      expect.objectContaining({
        $transaction: expect.any(Function),
      }),
    );
    expect(captureExternalServiceErrorMock).not.toHaveBeenCalled();
  });

  it("resolves workspaceContext for user requests when included", async () => {
    getSessionMock.mockResolvedValue({
      session: {
        activeOrganizationId: null,
      },
      user: {
        id: "user_123",
      },
    });

    memberFindFirstMock.mockResolvedValue({
      organizationId: "org_123",
    });
    resolveWorkspaceForContextMock.mockResolvedValueOnce({
      id: "workspace_123",
      userId: "user_123",
      organizationId: "org_123",
    });

    const app = createApp(true);
    const response = await app.request("http://localhost/", {
      headers: {
        "x-organization-slug": "team-alpha",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authContext: {
        actor: "user",
        userId: "user_123",
        organizationId: "org_123",
        role: "user",
        authenticationMethod: "session",
      },
      workspaceContext: {
        workspaceId: "workspace_123",
        userId: "user_123",
        organizationId: "org_123",
      },
    });
    expect(resolveWorkspaceForContextMock).toHaveBeenCalledWith(
      "user_123",
      "org_123",
      expect.objectContaining({
        $transaction: expect.any(Function),
        coworkerApiKey: expect.any(Object),
        user: expect.any(Object),
        member: expect.any(Object),
      }),
    );
    expect(prismaTransactionMock).not.toHaveBeenCalled();
  });

  it("creates workspaceContext when the active workspace was missing", async () => {
    getSessionMock.mockResolvedValue({
      session: {
        activeOrganizationId: "org_existing",
      },
      user: {
        id: "user_123",
      },
    });
    memberFindUniqueMock.mockResolvedValue({
      id: "member_123",
      role: "member",
    });
    resolveWorkspaceForContextMock.mockResolvedValueOnce({
      id: "workspace_created",
      userId: null,
      organizationId: "org_existing",
    });

    const app = createApp(true);
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authContext: {
        actor: "user",
        userId: "user_123",
        organizationId: "org_existing",
        activeOrganizationMembership: { id: "member_123", role: "member" },
        role: "user",
        authenticationMethod: "session",
      },
      workspaceContext: {
        workspaceId: "workspace_created",
        userId: null,
        organizationId: "org_existing",
      },
    });
  });

  it("captures workspace resolution failures and keeps workspaceContext null", async () => {
    getSessionMock.mockResolvedValue({
      session: {
        activeOrganizationId: "org_existing",
      },
      user: {
        id: "user_123",
      },
    });
    memberFindUniqueMock.mockResolvedValue({
      id: "member_123",
      role: "member",
    });
    resolveWorkspaceForContextMock.mockRejectedValueOnce(
      new Error("workspace failed"),
    );

    const app = createApp(true);
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authContext: {
        actor: "user",
        userId: "user_123",
        organizationId: "org_existing",
        activeOrganizationMembership: { id: "member_123", role: "member" },
        role: "user",
        authenticationMethod: "session",
      },
      workspaceContext: null,
    });
    expect(captureExternalServiceErrorMock).toHaveBeenCalledWith(
      expect.any(Error),
      {
        label: "workspace_context_resolution",
        errorDetail: "cause",
        sentry: {
          tags: {
            context: "workspace_context_resolution",
          },
        },
        extra: {
          activeOrganizationId: "org_existing",
          userId: "user_123",
        },
      },
    );
  });

  it("leaves workspaceContext null for coworker requests", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: "cow_123",
      revokedAt: null,
      expiresAt: null,
      coworker: {
        archivedAt: null,
        vendorId: TEST_VENDOR_ID,
      },
    });

    const app = createApp(true);
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer coworker_validtoken",
        "x-organization-slug": "team-alpha",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authContext: {
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
        trustTier: "FIRST_PARTY",
        legacyUnrestricted: false,
        requestNetwork: "mainnet",
      },
      workspaceContext: null,
    });
    expect(resolveWorkspaceForContextMock).not.toHaveBeenCalled();
  });

  it("leaves workspaceContext null for a shared Soko Bot key", async () => {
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
    workspaceFindFirstMock.mockResolvedValue({ organizationId: "org_123" });

    const app = createApp(true);
    const response = await app.request("http://localhost/", {
      headers: { authorization: "Bearer sokoBot_shared" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      authContext: { actor: "sokoBot", scope: "workspace", userId: null },
      workspaceContext: null,
    });
    expect(resolveWorkspaceForContextMock).not.toHaveBeenCalled();
  });

  it("resolves workspaceContext for delegated coworker requests", async () => {
    coworkerApiKeyFindUniqueMock.mockResolvedValue({
      coworkerId: "cow_123",
      revokedAt: null,
      expiresAt: null,
      coworker: {
        archivedAt: null,
        vendorId: TEST_VENDOR_ID,
      },
    });
    userFindUniqueMock.mockResolvedValue({ id: "user_delegate" });
    resolveWorkspaceForContextMock.mockResolvedValueOnce({
      id: "workspace_delegated",
      userId: "user_delegate",
      organizationId: null,
    });

    const app = createApp(true);
    const response = await app.request("http://localhost/", {
      headers: {
        authorization: "Bearer coworker_validtoken",
        "x-context-user-id": "user_delegate",
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authContext: {
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: TEST_VENDOR_ID,
        trustTier: "FIRST_PARTY",
        legacyUnrestricted: false,
        requestNetwork: "mainnet",
        context: {
          userId: "user_delegate",
          organizationId: null,
        },
      },
      workspaceContext: {
        workspaceId: "workspace_delegated",
        userId: "user_delegate",
        organizationId: null,
      },
    });
    expect(resolveWorkspaceForContextMock).toHaveBeenCalledWith(
      "user_delegate",
      null,
      expect.objectContaining({
        $transaction: expect.any(Function),
        coworkerApiKey: expect.any(Object),
        user: expect.any(Object),
        member: expect.any(Object),
      }),
    );
    expect(prismaTransactionMock).not.toHaveBeenCalled();
  });
});
