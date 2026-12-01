import { Hono } from "hono";
import { describe, expect, it } from "vitest";

/**
 * Integration smoke against real Better Auth metadata (no mocked oauthProvider* helpers).
 */
describe("well-known oauth issuer metadata integration", () => {
  it("returns issuer and /auth/oauth2 endpoints at the RFC 8414 path", async () => {
    const { default: wellKnownRouter } = await import("./index.js");
    const { default: authRouter } = await import("../auth/index.js");

    const app = new Hono();
    app.route("/", wellKnownRouter);
    app.route("/auth", authRouter);

    const response = await app.request(
      "http://localhost:8787/.well-known/oauth-authorization-server/auth",
    );

    expect(response.status).toBe(200);

    const metadata = (await response.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      code_challenge_methods_supported: string[];
      token_endpoint_auth_methods_supported: string[];
    };

    expect(metadata.issuer).toMatch(/\/auth$/);
    expect(metadata.authorization_endpoint).toBe(
      `${metadata.issuer}/oauth2/authorize`,
    );
    expect(metadata.token_endpoint).toBe(`${metadata.issuer}/oauth2/token`);
    // MCP clients register themselves as public PKCE clients (ADR 0076).
    expect(metadata.registration_endpoint).toBe(
      `${metadata.issuer}/oauth2/register`,
    );
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");

    // CMO signs in through OIDC discovery and asks for `sokosumi:api`.
    const openId = (await (
      await app.request(
        "http://localhost:8787/auth/.well-known/openid-configuration",
      )
    ).json()) as { scopes_supported: string[] };
    expect(openId.scopes_supported).toContain("sokosumi:api");
    // Bumped from vitest's 5s default: this boots the whole Better Auth
    // handler, and that cold start exceeds 5s under full-suite parallel load
    // even though the test takes ~1.5s in isolation. Observed failing at
    // exactly 5007ms while this branch's added tests were in the run.
  }, 10_000);

  it("describes the MCP server as a resource of that issuer (RFC 9728)", async () => {
    const { default: wellKnownRouter } = await import("./index.js");
    const app = new Hono();
    app.route("/", wellKnownRouter);

    const authServer = (await (
      await app.request(
        "http://localhost:8787/.well-known/oauth-authorization-server/auth",
      )
    ).json()) as { issuer: string; scopes_supported: string[] };
    // MCP clients such as Codex register with this whole list, and open
    // registration refuses `sokosumi:api` (ADR 0076), so it is not listed.
    expect(authServer.scopes_supported).toEqual([
      "openid",
      "offline_access",
      "sokosumi:mcp",
    ]);

    // The path MCP's 401 points at, and the root MCP clients fall back to.
    for (const path of [
      "/oauth-protected-resource/mcp",
      "/oauth-protected-resource",
    ]) {
      const response = await app.request(
        `http://localhost:8787/.well-known${path}`,
        { headers: { Origin: "https://inspector.example.test" } },
      );

      expect(response.status).toBe(200);
      // Browser-based MCP clients read it cross-origin.
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(await response.json()).toEqual({
        resource: new URL("/mcp", authServer.issuer).href,
        resource_name: "Sokosumi MCP",
        authorization_servers: [authServer.issuer],
        scopes_supported: ["sokosumi:mcp", "offline_access"],
        bearer_methods_supported: ["header"],
      });
    }

    // On the dedicated CMO MCP host, RFC 8414 advertises cmo:mcp instead of
    // sokosumi:mcp so open-registration clients never combine the two scopes.
    const cmoAuthServer = (await (
      await app.request(
        "https://mcp.cmo.xyz/.well-known/oauth-authorization-server/auth",
        { headers: { Host: "mcp.cmo.xyz" } },
      )
    ).json()) as { scopes_supported: string[] };
    expect(cmoAuthServer.scopes_supported).toEqual([
      "openid",
      "offline_access",
      "cmo:mcp",
    ]);
  }, 10_000);
});
