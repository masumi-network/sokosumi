import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  verifyBearerToken: vi.fn(),
  userFindUnique: vi.fn(),
  oauthClientFindUnique: vi.fn(),
  oauthClientUpsert: vi.fn(),
  oauthClientResourceUpsert: vi.fn(),
  checkOAuthGrant: vi.fn(),
  env: {
    CMO_CLI_OAUTH_CLIENT_ID: "cmo-cli-first-party" as string | undefined,
  },
}));

vi.mock("@better-auth/oauth-provider/resource-client", () => ({
  oauthProviderResourceClient: () => ({
    getActions: () => ({
      verifyBearerToken: h.verifyBearerToken,
    }),
  }),
}));

vi.mock("@/config/env", () => ({
  getEnv: () => h.env,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: { findUnique: h.userFindUnique },
    oauthClient: {
      findUnique: h.oauthClientFindUnique,
      upsert: h.oauthClientUpsert,
    },
    oauthClientResource: {
      upsert: h.oauthClientResourceUpsert,
    },
  },
}));

vi.mock("@/middleware/auth-oauth-grant", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/middleware/auth-oauth-grant")>();
  return {
    ...actual,
    checkOAuthGrant: h.checkOAuthGrant,
  };
});

import {
  ensureCmoCliOAuthClient,
  resetProvisionedCmoCliClientsForTest,
} from "@/lib/auth-oauth-provider";

import { verifyCmoMcpToken } from "./auth";

const FAKE_AUTH = {
  $context: Promise.resolve({ baseURL: "https://api.sokosumi.com/auth" }),
} as unknown as Parameters<typeof verifyCmoMcpToken>[1];

describe("verifyCmoMcpToken first-party CLI detection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.env.CMO_CLI_OAUTH_CLIENT_ID = "cmo-cli-first-party";
    h.userFindUnique.mockResolvedValue({ id: "user-1", banned: false });
    h.oauthClientFindUnique.mockResolvedValue({
      clientId: "cmo-cli-first-party",
      disabled: false,
    });
    h.checkOAuthGrant.mockResolvedValue("active");
  });

  it("marks caller.isFirstPartyCli=true ONLY when client_id matches CMO_CLI_OAUTH_CLIENT_ID", async () => {
    h.verifyBearerToken.mockResolvedValueOnce({
      sub: "user-1",
      client_id: "cmo-cli-first-party",
      scope: "cmo:mcp offline_access",
    });

    const cliResult = await verifyCmoMcpToken("jwt-cli", FAKE_AUTH);
    expect(cliResult).toMatchObject({
      status: "active",
      caller: {
        userId: "user-1",
        authKind: "oauth",
        isFirstPartyCli: true,
      },
    });

    // External dynamically-registered MCP client (e.g. Claude/Cursor/OpenClaw)
    h.verifyBearerToken.mockResolvedValueOnce({
      sub: "user-1",
      client_id: "external-dcr-client",
      scope: "cmo:mcp offline_access",
    });
    const externalResult = await verifyCmoMcpToken("jwt-ext", FAKE_AUTH);
    expect(externalResult).toMatchObject({
      status: "active",
      caller: {
        userId: "user-1",
        authKind: "oauth",
        isFirstPartyCli: false,
      },
    });

    // When CMO_CLI_OAUTH_CLIENT_ID is unset, never grants first-party CLI status
    h.env.CMO_CLI_OAUTH_CLIENT_ID = undefined;
    h.verifyBearerToken.mockResolvedValueOnce({
      sub: "user-1",
      client_id: "cmo-cli-first-party",
      scope: "cmo:mcp offline_access",
    });
    const unsetResult = await verifyCmoMcpToken("jwt-unset", FAKE_AUTH);
    expect(unsetResult).toMatchObject({
      status: "active",
      caller: {
        isFirstPartyCli: false,
      },
    });
  });

  it("auto-provisions the first-party CLI OAuth client and resource links lazily on /oauth2/authorize", async () => {
    resetProvisionedCmoCliClientsForTest();
    h.oauthClientUpsert.mockResolvedValue({ clientId: "cmo-cli-first-party" });
    h.oauthClientResourceUpsert.mockResolvedValue({});

    // Ignores unrelated client IDs
    await ensureCmoCliOAuthClient(
      { path: "/oauth2/authorize", query: { client_id: "external-dcr" } },
      ["https://mcp.cmo.xyz", "https://api.sokosumi.com/mcp/cmo"],
    );
    expect(h.oauthClientUpsert).not.toHaveBeenCalled();

    // Auto-provisions on first request for cmo-cli-first-party
    await ensureCmoCliOAuthClient(
      {
        path: "/oauth2/authorize",
        query: { client_id: "cmo-cli-first-party" },
      },
      ["https://mcp.cmo.xyz", "https://api.sokosumi.com/mcp/cmo"],
    );
    expect(h.oauthClientUpsert).toHaveBeenCalledTimes(1);
    expect(h.oauthClientUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { clientId: "cmo-cli-first-party" },
        create: expect.objectContaining({
          applicationType: "native",
          tokenEndpointAuthMethod: "none",
          requirePKCE: true,
          redirectUris: ["http://127.0.0.1/callback"],
        }),
      }),
    );
    expect(h.oauthClientResourceUpsert).toHaveBeenCalledTimes(2);

    // Subsequent requests hit the in-memory cache (0 DB writes)
    await ensureCmoCliOAuthClient(
      {
        path: "/oauth2/authorize",
        query: { client_id: "cmo-cli-first-party" },
      },
      ["https://mcp.cmo.xyz", "https://api.sokosumi.com/mcp/cmo"],
    );
    expect(h.oauthClientUpsert).toHaveBeenCalledTimes(1);
  });
});
