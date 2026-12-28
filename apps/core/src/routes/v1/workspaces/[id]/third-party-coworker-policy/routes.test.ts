import {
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
import {
  agentCredentials,
  expectPersonApprovalRequired,
} from "@/test-fixtures/person-approval";

const {
  workspaceFindFirstMock,
  workspaceFindUniqueMock,
  workspaceUpdateMock,
  requireWorkspaceConsentAccessMock,
} = vi.hoisted(() => ({
  workspaceFindFirstMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  workspaceUpdateMock: vi.fn(),
  requireWorkspaceConsentAccessMock: vi.fn(),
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
    workspace: {
      findFirst: workspaceFindFirstMock,
      findUnique: workspaceFindUniqueMock,
      update: workspaceUpdateMock,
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

import mountWorkspaceThirdPartyPolicyRoutes from "./routes";

const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";

const person: UserAuthenticationContext = {
  actor: "user",
  authenticationMethod: "session",
  userId: "user_owner",
  organizationId: null,
  role: "user",
};

function createApp(authContext: AuthenticationContext) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("requestId", "req_third_party_policy_test");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });
  mountWorkspaceThirdPartyPolicyRoutes(app);
  return app;
}

describe("Workspace third-party-coworker-policy routes (ADR 0077)", () => {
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
    workspaceUpdateMock.mockResolvedValue({
      id: WORKSPACE_ID,
      thirdPartyCoworkerTaskPolicy:
        ThirdPartyCoworkerTaskPolicy.GRANTED_COWORKERS,
    });
  });

  it("allows reading policy with API key or OAuth and rejects coworker actors", async () => {
    const apiKeyApp = createApp({
      ...person,
      authenticationMethod: "api_key",
    });
    expect(
      (
        await apiKeyApp.request(
          `http://localhost/${WORKSPACE_ID}/third-party-coworker-policy`,
        )
      ).status,
    ).toBe(200);

    const coworkerApp = createApp({
      actor: "coworker",
      coworkerId: "cow_1",
      vendorId: "vendor_1",
      trustTier: VendorTrustTier.FIRST_PARTY,
      context: { userId: person.userId, organizationId: null },
    });
    expect(
      (
        await coworkerApp.request(
          `http://localhost/${WORKSPACE_ID}/third-party-coworker-policy`,
        )
      ).status,
    ).toBe(403);
  });

  it.each(agentCredentials(person))(
    "rejects policy patch for %s with person_approval_required",
    async (_label, auth) => {
      const app = createApp(auth);
      const res = await app.request(
        `http://localhost/${WORKSPACE_ID}/third-party-coworker-policy`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            thirdPartyCoworkerTaskPolicy:
              ThirdPartyCoworkerTaskPolicy.GRANTED_COWORKERS,
          }),
        },
      );

      await expectPersonApprovalRequired(
        res,
        new URL("/account", getWebAppBaseUrl()).toString(),
      );
      expect(workspaceUpdateMock).not.toHaveBeenCalled();
    },
  );

  it("allows browser sessions to update policy", async () => {
    const app = createApp(person);
    const res = await app.request(
      `http://localhost/${WORKSPACE_ID}/third-party-coworker-policy`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thirdPartyCoworkerTaskPolicy:
            ThirdPartyCoworkerTaskPolicy.GRANTED_COWORKERS,
        }),
      },
    );

    expect(res.status).toBe(200);
    expect(workspaceUpdateMock).toHaveBeenCalledTimes(1);
  });
});
