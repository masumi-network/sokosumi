import { beforeEach, describe, expect, it, vi } from "vitest";

import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { SokoBotIntegrationError } from "@/services/composio-integration-tools.service";

import { mountSokoBotIntegrationByIdRoutes } from "./by-id/integrations";
import { mountSokoBotIntegrationAuthRoutes } from "./integration-auth";
import mountConnect from "./me/integrations/[provider]/connect/post";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const { completeMock, finalizeMock, connectMock } = vi.hoisted(() => ({
  connectMock: vi.fn(),
  completeMock: vi.fn(),
  finalizeMock: vi.fn(),
}));

vi.mock("@/services/soko-bot-integration-auth.service", () => ({
  completeSokoBotIntegrationAuth: completeMock,
}));

vi.mock("@/services/soko-bot-integration-connection.service", () => ({
  finalizeSokoBotIntegration: finalizeMock,
  connectSokoBotIntegration: connectMock,
}));

const USER_ID = "owner_1";
const WORKSPACE_ID = "01960001-0001-7001-8001-000000000010";

function createApp() {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
    });
    c.set("workspaceContext", {
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
    });
    return await next();
  });
  mountSokoBotIntegrationAuthRoutes(app);
  mountConnect(app);
  mountSokoBotIntegrationByIdRoutes(app);
  return app;
}

function post(body: unknown) {
  return createApp().request("http://localhost/me/integrations/complete-auth", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe.each(["me", "01960001-0001-7001-8001-000000000011"])(
  "GitHub consent for %s",
  (target) => {
    const returnUrl = "https://app.example/return";
    function connect(githubAccess: string) {
      return createApp().request(
        `http://localhost/${target}/integrations/github/connect`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            returnUrl,
            githubAccess,
            authConfigId: "broad",
            userId: "another",
            provider: "gmail",
          }),
        },
      );
    }

    it("passes the permission choice without client-supplied identity or auth config", async () => {
      connectMock.mockResolvedValue({
        redirectUrl: "https://connect.example/oauth",
      });
      expect((await connect("read_write")).status).toBe(200);
      expect(connectMock).toHaveBeenLastCalledWith({
        userId: USER_ID,
        workspaceId: WORKSPACE_ID,
        provider: "github",
        returnUrl,
        githubAccess: "read_write",
        ...(target === "me"
          ? {}
          : { selector: { kind: "id", sokoBotId: target } }),
      });
    });

    it("rejects unsupported access levels", async () => {
      connectMock.mockClear();
      expect((await connect("admin")).status).toBe(422);
      expect(connectMock).not.toHaveBeenCalled();
    });
  },
);

describe("Soko Bot integration callback verifier", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    completeMock.mockResolvedValue({
      provider: "gmail",
      composioAccountId: "ca_verified",
    });
    finalizeMock.mockResolvedValue("ACTIVE");
  });

  it("redeems the session for the signed-in caller, never for anything in the request", async () => {
    const response = await post({
      sessionUri: "session-uri-1",
      // Zod strips these, but a handler that read the raw body would see them,
      // and that is exactly the bug this route exists to prevent.
      userId: "someone-else",
      workspaceId: "another-workspace",
    });

    expect(response.status).toBe(200);
    expect(completeMock).toHaveBeenCalledWith({
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      sessionUri: "session-uri-1",
    });
  });

  it("promotes only the account Composio verified", async () => {
    await post({ sessionUri: "session-uri-1" });

    expect(finalizeMock).toHaveBeenCalledWith({
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      provider: "gmail",
      expectedComposioAccountId: "ca_verified",
    });
  });

  it("does not promote when Composio refuses the identity", async () => {
    completeMock.mockRejectedValue(
      new SokoBotIntegrationError("refused", "IDENTITY_MISMATCH"),
    );

    const response = await post({ sessionUri: "session-uri-1" });

    expect(response.status).toBe(422);
    expect(finalizeMock).not.toHaveBeenCalled();
  });

  it("answers a spent or expired session with 404", async () => {
    completeMock.mockRejectedValue(
      new SokoBotIntegrationError("expired", "NOT_FOUND"),
    );

    const response = await post({ sessionUri: "session-uri-1" });

    expect(response.status).toBe(404);
    expect(finalizeMock).not.toHaveBeenCalled();
  });

  it("rejects a request with no session URI", async () => {
    const response = await post({});

    expect(response.status).toBe(422);
    expect(completeMock).not.toHaveBeenCalled();
  });
});
