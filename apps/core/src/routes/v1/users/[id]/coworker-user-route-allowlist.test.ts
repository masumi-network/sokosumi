import { SOCIAL_PUBLIC_PROVIDERS } from "@sokosumi/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import {
  applyUserRouteMiddleware,
  type UserRouteVariables,
} from "@/routes/v1/users/user-route-context";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";

import mountGetUserCredits from "./credits/get.js";
import mountGetUserById from "./get.js";
import mountGetUserOrganizationCredits from "./organizations/[organizationId]/credits/get.js";
import mountGetUserOrganizationMember from "./organizations/[organizationId]/member/get.js";
import mountGetUserOrganizations from "./organizations/get.js";
import mountGetUserPreferences from "./preferences/get.js";
import mountGetUserWorkspaces from "./workspaces/get.js";
import mountGetUserPreferredWorkspace from "./workspaces/preferred/get.js";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  userFindUniqueMock,
  buildCreditsPayloadMock,
  memberFindManyMock,
  memberFindUniqueMock,
  resolveMemberOrganizationByIdMock,
  prismaTransactionMock,
  txUserFindUniqueMock,
  assertCoworkerUserContextBindingMock,
  filterAuthorizedOrganizationIdsMock,
  listAuthorizedUserWorkspacesMock,
} = vi.hoisted(() => ({
  listAuthorizedUserWorkspacesMock:
    vi.fn<
      typeof import("@/helpers/coworker-user-context-binding").listAuthorizedUserWorkspaces
    >(),
  filterAuthorizedOrganizationIdsMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  buildCreditsPayloadMock: vi.fn(),
  memberFindManyMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  resolveMemberOrganizationByIdMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  txUserFindUniqueMock: vi.fn(),
  assertCoworkerUserContextBindingMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: {
      findUnique: userFindUniqueMock,
    },
    member: {
      findMany: memberFindManyMock,
      findUnique: memberFindUniqueMock,
    },
    // Credits without an organization check the personal workspace exists.
    workspace: { findUnique: vi.fn(async () => ({ id: "ws_personal" })) },
    $transaction: prismaTransactionMock,
  },
}));

vi.mock("@/helpers/coworker-user-context-binding", () => ({
  assertCoworkerUserContextBinding: (...args: unknown[]) =>
    assertCoworkerUserContextBindingMock(...args),
  requireAuthorizedUserContext: vi.fn(),
  filterAuthorizedOrganizationIds: (...args: unknown[]) =>
    filterAuthorizedOrganizationIdsMock(...args),
  listAuthorizedUserWorkspaces: listAuthorizedUserWorkspacesMock,
}));

vi.mock("@/lib/credits/funding", () => ({
  buildCreditsPayload: buildCreditsPayloadMock,
}));

vi.mock("@/helpers/organization", () => ({
  resolveMemberOrganizationById: (...args: unknown[]) =>
    resolveMemberOrganizationByIdMock(...args),
}));

const CREDITS_PAYLOAD = {
  scope: "personal" as const,
  spendable: 10,
  enterprise: null,
  subscription: null,
  extra: {
    credits: { total: 10, remaining: 10, used: 0 },
    buckets: [],
    enterprise: null,
  },
  credits: {
    subscription: null,
    buffer: 10,
    total: 10,
  },
};

const MEMBER_RECORD = {
  id: "member_1",
  userId: "user_123",
  organizationId: "org_1",
  role: "member",
  seatAssignedAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

const USER_RECORD = {
  id: "user_123",
  createdAt: new Date("2025-01-01T00:00:00.000Z"),
  updatedAt: new Date("2025-01-01T00:00:00.000Z"),
  name: "Ada Lovelace",
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  emailVerified: true,
  image: null,
  role: "user",
  marketingOptIn: true,
  notificationsOptIn: false,
  pushOptIn: false,
  hideRoomUnreadCount: false,
  notificationPreferences: [],
};

const BARE_COWORKER: AuthenticationContext = {
  actor: "coworker",
  coworkerId: "cow_123",
  vendorId: TEST_VENDOR_ID,
  trustTier: "FIRST_PARTY",
};

const CONTEXT_COWORKER: AuthenticationContext = {
  actor: "coworker",
  coworkerId: "cow_123",
  vendorId: TEST_VENDOR_ID,
  trustTier: "FIRST_PARTY",
  context: { userId: "user_123", organizationId: null },
};

const SESSION_USER: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: null,
  role: "user",
};

const ORCHESTRATOR: AuthenticationContext = {
  actor: "sokoBot",
  scope: "personal",
  sokoBotId: "11111111-1111-7111-8111-111111111111",
  userId: "user_123",
  workspaceId: "22222222-2222-7222-8222-222222222222",
  organizationId: null,
};

function createUserRouteApp(
  authContext: AuthenticationContext,
): OpenAPIHonoWithAuth {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });

  const userByIdApp = new OpenAPIHonoWithAuth<UserRouteVariables>();
  applyUserRouteMiddleware(userByIdApp);
  mountGetUserById(userByIdApp);
  mountGetUserCredits(userByIdApp);
  mountGetUserOrganizations(userByIdApp);
  mountGetUserOrganizationCredits(userByIdApp);
  mountGetUserOrganizationMember(userByIdApp);
  mountGetUserPreferences(userByIdApp);
  mountGetUserWorkspaces(userByIdApp);
  mountGetUserPreferredWorkspace(userByIdApp);
  app.route("/:id", userByIdApp);
  return app;
}

describe("coworker user route allowlist", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertCoworkerUserContextBindingMock.mockResolvedValue(undefined);
    filterAuthorizedOrganizationIdsMock.mockImplementation(
      async (_auth: unknown, _userId: string, organizationIds: string[]) =>
        new Set(organizationIds),
    );
    userFindUniqueMock.mockResolvedValue(USER_RECORD);
    buildCreditsPayloadMock.mockResolvedValue(CREDITS_PAYLOAD);
    resolveMemberOrganizationByIdMock.mockResolvedValue({
      organization: { id: "org_1" },
    });
    memberFindUniqueMock.mockResolvedValue(MEMBER_RECORD);
    txUserFindUniqueMock.mockResolvedValue(USER_RECORD);
    prismaTransactionMock.mockImplementation(
      async (
        callback: (tx: {
          user: { findUnique: typeof txUserFindUniqueMock };
          member: { findMany: typeof memberFindManyMock };
        }) => Promise<unknown>,
      ) =>
        callback({
          user: { findUnique: txUserFindUniqueMock },
          member: { findMany: memberFindManyMock },
        }),
    );
    memberFindManyMock.mockResolvedValue([]);
  });

  it("returns 403 for bare coworker on credits", async () => {
    const app = createUserRouteApp(BARE_COWORKER);
    const response = await app.request("http://localhost/me/credits");
    expect(response.status).toBe(403);
  });

  it("allows coworker with context headers on user profile", async () => {
    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request("http://localhost/me");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toMatchObject({
      id: "user_123",
      name: "Ada Lovelace",
      email: "ada@example.com",
    });
  });

  it("allows coworker with context headers on credits", async () => {
    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request("http://localhost/me/credits");
    expect(response.status).toBe(200);
    expect(buildCreditsPayloadMock).toHaveBeenCalled();
  });

  it("allows a soko bot to read its owner's allowlisted profile and credits", async () => {
    const app = createUserRouteApp(ORCHESTRATOR);

    expect((await app.request("http://localhost/me")).status).toBe(200);
    expect((await app.request("http://localhost/me/credits")).status).toBe(200);
  });

  it("allows coworker with context headers on organizations list", async () => {
    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request("http://localhost/me/organizations");
    expect(response.status).toBe(200);
  });

  it("allows coworker with context headers on organization credits", async () => {
    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request(
      "http://localhost/me/organizations/org_1/credits",
    );
    expect(response.status).toBe(200);
    expect(resolveMemberOrganizationByIdMock).toHaveBeenCalled();
    expect(buildCreditsPayloadMock).toHaveBeenCalled();
  });

  it("lists only the organizations the coworker's vendor may act in", async () => {
    const organization = (id: string) => ({
      organizationId: id,
      role: "member",
      organization: {
        id,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        name: id,
        slug: id,
        logo: null,
        metadata: null,
      },
    });
    memberFindManyMock.mockResolvedValue([
      organization("org_granted"),
      organization("org_hidden"),
    ]);
    filterAuthorizedOrganizationIdsMock.mockResolvedValue(
      new Set(["org_granted"]),
    );

    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request("http://localhost/me/organizations");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.map((org: { id: string }) => org.id)).toEqual([
      "org_granted",
    ]);
  });

  it("rejects coworker on credits of an organization its vendor may not act in", async () => {
    filterAuthorizedOrganizationIdsMock.mockResolvedValue(new Set());

    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request(
      "http://localhost/me/organizations/org_1/credits",
    );

    expect(response.status).toBe(403);
    expect(buildCreditsPayloadMock).not.toHaveBeenCalled();
  });

  it("rejects coworker with context headers on organization member", async () => {
    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request(
      "http://localhost/me/organizations/org_1/member",
    );
    expect(response.status).toBe(403);
    expect(memberFindUniqueMock).not.toHaveBeenCalled();
  });

  it("rejects coworker with context headers on a user profile write", async () => {
    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request("http://localhost/me", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ firstName: "Ada", lastName: "Lovelace" }),
    });
    expect(response.status).toBe(403);
  });

  it("lists workspaces for a coworker without binding it to one first", async () => {
    listAuthorizedUserWorkspacesMock.mockResolvedValue({
      workspaces: [
        {
          id: "11111111-1111-7111-8111-111111111111",
          kind: "organization",
          name: "Acme",
          organizationId: "org_1",
          slug: "acme",
          role: "member",
          memberCount: 3,
          enabledSocialProviders: [...SOCIAL_PUBLIC_PROVIDERS],
          logo: null,
          websiteUrl: null,
          preferred: false,
          canUsePreprod: false,
        },
      ],
      pendingInvitationCount: 0,
    });

    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request("http://localhost/me/workspaces");

    expect(response.status).toBe(200);
    expect(assertCoworkerUserContextBindingMock).not.toHaveBeenCalled();
    expect(listAuthorizedUserWorkspacesMock).toHaveBeenCalledWith(
      CONTEXT_COWORKER,
      "user_123",
    );
  });

  it("reads the preferred workspace for a coworker without binding it to one first", async () => {
    listAuthorizedUserWorkspacesMock.mockResolvedValue({
      workspaces: [
        {
          id: "11111111-1111-7111-8111-111111111111",
          kind: "organization",
          name: "Acme",
          organizationId: "org_1",
          slug: "acme",
          role: "member",
          memberCount: 3,
          enabledSocialProviders: [...SOCIAL_PUBLIC_PROVIDERS],
          logo: null,
          websiteUrl: null,
          preferred: true,
          canUsePreprod: false,
        },
      ],
      pendingInvitationCount: 0,
    });

    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request(
      "http://localhost/me/workspaces/preferred",
    );

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      organizationId: "org_1",
      enabledSocialProviders: SOCIAL_PUBLIC_PROVIDERS,
      preferred: true,
    });
    expect(assertCoworkerUserContextBindingMock).not.toHaveBeenCalled();
    expect(listAuthorizedUserWorkspacesMock).toHaveBeenCalledWith(
      CONTEXT_COWORKER,
      "user_123",
    );
  });

  it.each([
    ["POST", "/me/workspaces"],
    ["PUT", "/me/workspaces/preferred"],
    ["DELETE", "/me/workspaces/11111111-1111-7111-8111-111111111111"],
  ])("rejects coworker with context headers on %s %s", async (method, path) => {
    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request(`http://localhost${path}`, { method });
    expect(response.status).toBe(403);
  });

  it("tells an agent which user routes it may call", async () => {
    const coworkerResponse = await createUserRouteApp(CONTEXT_COWORKER).request(
      "http://localhost/me/preferences",
    );
    const sokoBotResponse = await createUserRouteApp(ORCHESTRATOR).request(
      "http://localhost/me/preferences",
    );

    expect(coworkerResponse.status).toBe(403);
    expect(await coworkerResponse.text()).toBe(
      "Coworker keys may only GET /users/{id}, /users/{id}/credits, /users/{id}/organizations, /users/{id}/organizations/{organizationId}/credits, /users/{id}/workspaces and /users/{id}/workspaces/preferred",
    );
    expect(await sokoBotResponse.text()).toBe(
      "Soko Bot keys may only GET /users/{id}, /users/{id}/credits, /users/{id}/organizations, /users/{id}/organizations/{organizationId}/credits, /users/{id}/workspaces and /users/{id}/workspaces/preferred",
    );
  });

  it("rejects coworker with context headers on preferences", async () => {
    const app = createUserRouteApp(CONTEXT_COWORKER);
    const response = await app.request("http://localhost/me/preferences");
    expect(response.status).toBe(403);
  });

  it("rejects a soko bot on non-allowlisted owner settings", async () => {
    const app = createUserRouteApp(ORCHESTRATOR);
    const response = await app.request("http://localhost/me/preferences");
    expect(response.status).toBe(403);
  });

  it("lets session users reach non-allowlisted preferences", async () => {
    const app = createUserRouteApp(SESSION_USER);
    const response = await app.request("http://localhost/me/preferences");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toMatchObject({
      marketingOptIn: true,
      pushOptIn: false,
    });
  });
});
