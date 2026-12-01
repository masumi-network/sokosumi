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

    // On the dedicated CMO MCP host, RFC 9728 points to `https://mcp.cmo.xyz/auth`
    // and following it yields RFC 8414 metadata whose issuer matches and whose
    // `scopes_supported` advertises `offline_access` and `cmo:mcp` (never
    // `sokosumi:mcp` or `openid`).
    const cmoResourceMeta = (await (
      await app.request(
        "https://mcp.cmo.xyz/.well-known/oauth-protected-resource",
        { headers: { Host: "mcp.cmo.xyz" } },
      )
    ).json()) as { resource: string; authorization_servers: string[] };
    expect(cmoResourceMeta.resource).toBe("https://mcp.cmo.xyz");
    expect(cmoResourceMeta.authorization_servers).toEqual([
      "https://mcp.cmo.xyz/auth",
    ]);

    const cmoAsUrl = new URL(cmoResourceMeta.authorization_servers[0] ?? "");
    const cmoAuthServer = (await (
      await app.request(
        `${cmoAsUrl.origin}/.well-known/oauth-authorization-server${cmoAsUrl.pathname}`,
        { headers: { Host: cmoAsUrl.host } },
      )
    ).json()) as {
      issuer: string;
      registration_endpoint: string;
      token_endpoint: string;
      authorization_endpoint: string;
      scopes_supported: string[];
    };
    expect(cmoAuthServer.issuer).toBe("https://mcp.cmo.xyz/auth");
    expect(cmoAuthServer.registration_endpoint).toBe(
      "https://mcp.cmo.xyz/auth/oauth2/register",
    );
    expect(cmoAuthServer.token_endpoint).toBe(
      "https://mcp.cmo.xyz/auth/oauth2/token",
    );
    expect(cmoAuthServer.authorization_endpoint).toBe(
      `${authServer.issuer}/oauth2/authorize`,
    );
    expect(cmoAuthServer.scopes_supported).toEqual([
      "offline_access",
      "cmo:mcp",
    ]);

    // Path-based `/mcp/cmo` discovery on Core's origin points to `{issuer}/cmo`.
    const pathCmoResourceMeta = (await (
      await app.request(
        "http://localhost:8787/.well-known/oauth-protected-resource/mcp/cmo",
      )
    ).json()) as { authorization_servers: string[] };
    expect(pathCmoResourceMeta.authorization_servers).toEqual([
      `${authServer.issuer}/cmo`,
    ]);
    const pathCmoAuthServer = (await (
      await app.request(
        "http://localhost:8787/.well-known/oauth-authorization-server/auth/cmo",
      )
    ).json()) as {
      issuer: string;
      registration_endpoint: string;
      scopes_supported: string[];
    };
    expect(pathCmoAuthServer.issuer).toBe(`${authServer.issuer}/cmo`);
    expect(pathCmoAuthServer.registration_endpoint).toBe(
      `${authServer.issuer}/cmo/oauth2/register`,
    );
    expect(pathCmoAuthServer.scopes_supported).toEqual([
      "offline_access",
      "cmo:mcp",
    ]);
  }, 10_000);
});
