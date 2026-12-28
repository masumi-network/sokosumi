import {
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  ThirdPartyCoworkerTaskPolicy,
  VendorTrustTier,
} from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getWebAppBaseUrl } from "@/config/env";
import { errorHandler } from "@/helpers/error-handler.js";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import { testNetworkScope } from "@/test-fixtures/network-scope";
import {
  agentCredentials,
  expectPersonApprovalRequired,
} from "@/test-fixtures/person-approval";

const {
  prismaTransactionMock,
  workspaceFindFirstMock,
  workspaceFindUniqueMock,
  coworkerGrantFindManyMock,
  requireWorkspaceConsentAccessMock,
  getCoworkerRollingSpendCentsMock,
  computeSuggestedTaskCapCentsMock,
  upsertCoworkerGrantMock,
  pauseCoworkerGrantMock,
  resumeCoworkerGrantMock,
  revokeCoworkerGrantMock,
} = vi.hoisted(() => ({
  prismaTransactionMock: vi.fn(),
  workspaceFindFirstMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  coworkerGrantFindManyMock: vi.fn(),
  requireWorkspaceConsentAccessMock: vi.fn(),
  getCoworkerRollingSpendCentsMock: vi.fn(),
  computeSuggestedTaskCapCentsMock: vi.fn(),
  upsertCoworkerGrantMock: vi.fn(),
  pauseCoworkerGrantMock: vi.fn(),
  resumeCoworkerGrantMock: vi.fn(),
  revokeCoworkerGrantMock: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: prismaTransactionMock,
    workspace: {
      findFirst: workspaceFindFirstMock,
      findUnique: workspaceFindUniqueMock,
    },
    coworkerGrant: {
      findMany: coworkerGrantFindManyMock,
    },
  },
}));

vi.mock("@/routes/v1/workspaces/[id]/ad-data-consent/access", async (orig) => {
  const actual =
    await orig<
      typeof import("@/routes/v1/workspaces/[id]/ad-data-consent/access")
    >();
  return {
    ...actual,
    requireWorkspaceConsentAccess: requireWorkspaceConsentAccessMock,
  };
});

vi.mock("@/helpers/coworker-grants", async (orig) => {
  const actual = await orig<typeof import("@/helpers/coworker-grants")>();
  return {
    ...actual,
    getCoworkerRollingSpendCents: getCoworkerRollingSpendCentsMock,
    computeSuggestedTaskCapCents: computeSuggestedTaskCapCentsMock,
    upsertCoworkerGrant: upsertCoworkerGrantMock,
    pauseCoworkerGrant: pauseCoworkerGrantMock,
    resumeCoworkerGrant: resumeCoworkerGrantMock,
    revokeCoworkerGrant: revokeCoworkerGrantMock,
  };
});

import mountWorkspaceCoworkerGrantRoutes from "./routes";

const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const GRANT_ID = "33333333-3333-4333-8333-333333333333";
const VENDOR_ID = "44444444-4444-4444-8444-444444444444";

const person: UserAuthenticationContext = {
  actor: "user",
  authenticationMethod: "session",
  userId: "user_owner",
  organizationId: null,
  role: "user",
};

function makeGrantRow(status: CoworkerGrantStatus, paused = false) {
  const now = new Date("2026-12-17T10:00:00.000Z");
  return {
    id: GRANT_ID,
    createdAt: now,
    updatedAt: now,
    coworkerId: "cow_tp",
    workspaceId: WORKSPACE_ID,
    status,
    scopes: ["tasks.collaborate"],
    spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
    maxPerChargeCents: null,
    maxDailyCents: 100_000_000_000n,
    maxMonthlyCents: null,
    defaultTaskMaxCents: 20_000_000_000n,
    expiresAt: null,
    resolvedAt: now,
    grantedById: "user_owner",
    grantedAt: now,
    pausedAt: paused ? now : null,
    pausedById: paused ? "user_owner" : null,
    revokedAt: status === CoworkerGrantStatus.REVOKED ? now : null,
    revokedById: status === CoworkerGrantStatus.REVOKED ? "user_owner" : null,
    coworker: {
      id: "cow_tp",
      name: "External Bot",
      slug: "external-bot",
      image: null,
      vendorId: VENDOR_ID,
      legacyUnrestricted: false,
      vendor: {
        id: VENDOR_ID,
        name: "Acme Vendor",
        slug: "acme-vendor",
        trustTier: VendorTrustTier.THIRD_PARTY,
      },
    },
  };
}

function createApp(authContext: AuthenticationContext) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("requestId", "req_coworker_grants_test");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("networkScope", testNetworkScope());
    return await next();
  });
  mountWorkspaceCoworkerGrantRoutes(app);
  return app;
}

describe("Workspace coworker-grants routes (ADR 0077)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireWorkspaceConsentAccessMock.mockResolvedValue(undefined);
    workspaceFindUniqueMock.mockResolvedValue({
      id: WORKSPACE_ID,
      thirdPartyCoworkerTaskPolicy:
        ThirdPartyCoworkerTaskPolicy.APPROVE_EACH_TASK,
    });
    workspaceFindFirstMock.mockResolvedValue({
      userId: person.userId,
      organization: null,
    });
    coworkerGrantFindManyMock.mockResolvedValue([
      makeGrantRow(CoworkerGrantStatus.GRANTED),
    ]);
    getCoworkerRollingSpendCentsMock.mockResolvedValue({
      spent24hCents: 0n,
      spent30dCents: 0n,
    });
    computeSuggestedTaskCapCentsMock.mockResolvedValue(20_000_000_000n);
    upsertCoworkerGrantMock.mockResolvedValue(
      makeGrantRow(CoworkerGrantStatus.GRANTED),
    );
    pauseCoworkerGrantMock.mockResolvedValue(
      makeGrantRow(CoworkerGrantStatus.GRANTED, true),
    );
    resumeCoworkerGrantMock.mockResolvedValue(
      makeGrantRow(CoworkerGrantStatus.GRANTED),
    );
    revokeCoworkerGrantMock.mockResolvedValue(
      makeGrantRow(CoworkerGrantStatus.REVOKED),
    );
    prismaTransactionMock.mockImplementation(
      async (callback: (tx: unknown) => unknown) => callback({}),
    );
  });

  it.each([
    ["an API key", { ...person, authenticationMethod: "api_key" as const }],
    [
      "an OAuth token",
      {
        ...person,
        authenticationMethod: "oauth" as const,
        oauthClientId: "cli_client",
      },
    ],
  ])("allows list, pause, and revoke for %s", async (_label, auth) => {
    const app = createApp(auth);

    const listRes = await app.request(
      `http://localhost/${WORKSPACE_ID}/coworker-grants`,
    );
    expect(listRes.status).toBe(200);

    const pauseRes = await app.request(
      `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp/pause`,
      { method: "POST" },
    );
    expect(pauseRes.status).toBe(200);

    const revokeRes = await app.request(
      `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp/revoke`,
      { method: "POST" },
    );
    expect(revokeRes.status).toBe(200);
  });

  it("rejects coworker and Soko Bot actors on list, pause, and revoke", async () => {
    const coworkerAuth: AuthenticationContext = {
      actor: "coworker",
      coworkerId: "cow_1",
      vendorId: "vendor_1",
      trustTier: VendorTrustTier.FIRST_PARTY,
      context: { userId: person.userId, organizationId: null },
    };
    const app = createApp(coworkerAuth);

    expect(
      (await app.request(`http://localhost/${WORKSPACE_ID}/coworker-grants`))
        .status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp/pause`,
          { method: "POST" },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp/revoke`,
          { method: "POST" },
        )
      ).status,
    ).toBe(403);
  });

  it.each(agentCredentials(person))(
    "rejects upsert and resume for %s with person_approval_required",
    async (_label, auth) => {
      const app = createApp(auth);
      const expectedWebUrl = new URL("/account", getWebAppBaseUrl()).toString();

      const upsertRes = await app.request(
        `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: CoworkerGrantStatus.GRANTED,
            scopes: ["tasks.collaborate"],
            spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
          }),
        },
      );
      await expectPersonApprovalRequired(upsertRes, expectedWebUrl);
      expect(upsertCoworkerGrantMock).not.toHaveBeenCalled();

      const resumeRes = await app.request(
        `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp/resume`,
        { method: "POST" },
      );
      await expectPersonApprovalRequired(resumeRes, expectedWebUrl);
      expect(resumeCoworkerGrantMock).not.toHaveBeenCalled();
    },
  );

  it("returns organization webUrl for members and generic fallback for non-members on person_approval_required", async () => {
    const apiKeyAuth: AuthenticationContext = {
      ...person,
      authenticationMethod: "api_key",
    };
    const app = createApp(apiKeyAuth);

    workspaceFindFirstMock.mockResolvedValueOnce({
      userId: null,
      organization: { slug: "acme-corp" },
    });
    const orgRes = await app.request(
      `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp/resume`,
      { method: "POST" },
    );
    await expectPersonApprovalRequired(
      orgRes,
      new URL("/organizations/acme-corp", getWebAppBaseUrl()).toString(),
    );

    workspaceFindFirstMock.mockResolvedValueOnce(null);
    const nonMemberRes = await app.request(
      `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp/resume`,
      { method: "POST" },
    );
    await expectPersonApprovalRequired(
      nonMemberRes,
      new URL("/organization", getWebAppBaseUrl()).toString(),
    );
  });

  it("allows browser sessions to upsert and resume grants", async () => {
    const app = createApp(person);

    const upsertRes = await app.request(
      `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: CoworkerGrantStatus.GRANTED,
          scopes: ["tasks.collaborate"],
          spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
        }),
      },
    );
    expect(upsertRes.status).toBe(200);
    expect(workspaceFindFirstMock).not.toHaveBeenCalled();

    const resumeRes = await app.request(
      `http://localhost/${WORKSPACE_ID}/coworker-grants/cow_tp/resume`,
      { method: "POST" },
    );
    expect(resumeRes.status).toBe(200);
  });
});
