import { createHash, randomUUID } from "node:crypto";
import { oauthProvider } from "@better-auth/oauth-provider";
import {
  betterAuthUserAdditionalFields,
  OAUTH_PROVIDER_SCOPES,
  OAUTH_SCOPE_CMO_MCP,
  OAUTH_SCOPE_OPENID,
} from "@sokosumi/utils";
import { expectConsole } from "@sokosumi/utils/test-console";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { genericOAuth, jwt } from "better-auth/plugins";
import { emailOTP } from "better-auth/plugins/email-otp";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  cmoMcpOAuthResources,
  cmoMcpResourceIdentifier,
  cmoMcpResourceIdentifiers,
} from "@/lib/cmo-mcp/resource";

import { claudeIdpHint, isClaudeIdpHintRequest } from "../auth-claude-idp-hint";
import { emailCodeSignIn } from "../auth-email-code-sign-in";
import { afterNewSession } from "../auth-new-session";
import {
  accountOptions,
  getClaudeProviderConfig,
  isTrustedSocialProviderId,
  mapClaudeProfileToUser,
} from "../auth-social-providers";
import { validateXUser, xIdentity } from "../auth-x-identity";

const CORE = "https://core.example.test";
const WEB = "https://web.example.test";
const CLIENT_REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CMO_RESOURCE = cmoMcpResourceIdentifier(CORE);
const ISSUER = "https://identity.anthropic.com/users";
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const JWKS = `${ISSUER}/jwks.json`;
const AUTHORIZE = "https://auth.claude.com/oauth/authorize";
const TOKEN = "https://auth.claude.com/v1/oauth/token";
const CLAUDE_CLIENT_ID = "claude-app-client-id";
const CLAUDE_CLIENT_SECRET = "claude-app-client-secret";
const CODE_VERIFIER = "fixture-pkce-verifier-long-enough-for-validation";
const otp = "123456";
const email = "ada@example.com";
const sub = "pairwise-subject-1";

let signingKey: CryptoKey;
let publicJwk: Record<string, unknown>;

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  signingKey = pair.privateKey;
  publicJwk = {
    ...(await exportJWK(pair.publicKey)),
    kid: "claude-key",
    alg: "ES256",
    use: "sig",
  };
});

afterEach(() => vi.unstubAllGlobals());

interface ClaudeAccount {
  sub: string;
  email: string;
  /** Claude sends `true` or nothing, never false. */
  emailVerified?: true;
  name?: string;
}

/**
 * Core's Claude setup (`auth.ts`) on an in-memory store. Only Claude's
 * endpoints are replaced: discovery, its keys and the token exchange. The ID
 * token is signed and checked as in production.
 */
function createAuth({ enabled = true }: { enabled?: boolean } = {}) {
  const claude: { account: ClaudeAccount; nonce: string | null } = {
    account: { sub, email, emailVerified: true, name: "Ada Lovelace" },
    nonce: null,
  };
  const tokenRequests: { body: URLSearchParams; headers: Headers }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url === DISCOVERY) {
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: AUTHORIZE,
          token_endpoint: TOKEN,
          jwks_uri: JWKS,
          id_token_signing_alg_values_supported: ["ES256"],
          token_endpoint_auth_methods_supported: ["client_secret_post"],
          scopes_supported: ["openid", "email", "profile", "offline_access"],
        });
      }
      if (request.url === JWKS) return Response.json({ keys: [publicJwk] });
      if (request.url === TOKEN) {
        tokenRequests.push({
          body: new URLSearchParams(await request.text()),
          headers: request.headers,
        });
        const { account } = claude;
        const idToken = await new SignJWT({
          email: account.email,
          ...(account.emailVerified ? { email_verified: true } : {}),
          ...(account.name ? { name: account.name } : {}),
          ...(claude.nonce ? { nonce: claude.nonce } : {}),
        })
          .setProtectedHeader({ alg: "ES256", kid: "claude-key" })
          .setIssuer(ISSUER)
          .setAudience(CLAUDE_CLIENT_ID)
          .setSubject(account.sub)
          .setIssuedAt()
          .setExpirationTime("10m")
          .sign(signingKey);
        return Response.json({
          access_token: "claude-access-token",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid email profile",
          id_token: idToken,
        });
      }
      throw new Error(`Unexpected request to ${request.url}`);
    }),
  );
  const config = getClaudeProviderConfig({
    CLAUDE_SIGN_IN_CLIENT_ID: CLAUDE_CLIENT_ID,
    CLAUDE_SIGN_IN_CLIENT_SECRET: CLAUDE_CLIENT_SECRET,
  });
  const db: Record<string, Record<string, unknown>[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
    jwks: [],
    oauthConsent: [],
    oauthAccessToken: [],
    oauthRefreshToken: [],
    oauthResource: [],
    oauthClientResource: [
      {
        id: randomUUID(),
        clientId: "claude-ai",
        resourceId: CMO_RESOURCE,
        createdAt: new Date(),
      },
    ],
    oauthClient: [
      {
        id: randomUUID(),
        clientId: "claude-ai",
        public: true,
        disabled: false,
        skipConsent: false,
        tokenEndpointAuthMethod: "none",
        grantTypes: ["authorization_code"],
        responseTypes: ["code"],
        redirectUris: [CLIENT_REDIRECT],
        scopes: [OAUTH_SCOPE_CMO_MCP, OAUTH_SCOPE_OPENID],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
  };
  const auth = betterAuth({
    baseURL: CORE,
    basePath: "/auth",
    secret: "owned-offline-claude-fixture-secret-32-characters",
    database: memoryAdapter(db),
    trustedOrigins: [WEB, CORE],
    rateLimit: { enabled: false },
    emailAndPassword: { enabled: true },
    account: accountOptions,
    user: {
      validateUserInfo: validateXUser,
      additionalFields: betterAuthUserAdditionalFields,
    },
    hooks: { after: createAuthMiddleware(afterNewSession) },
    plugins: [
      xIdentity(),
      genericOAuth({ config: enabled && config ? [config] : [] }),
      claudeIdpHint({
        loginPage: `${WEB}/signin`,
        cmoResources: cmoMcpResourceIdentifiers(CORE),
      }),
      emailCodeSignIn(
        emailOTP({
          generateOTP: () => otp,
          sendVerificationOTP: async () => {},
        }),
      ),
      jwt({ disableSettingJwtHeader: true }),
      oauthProvider({
        loginPage: `${WEB}/signin`,
        consentPage: `${WEB}/oauth/consent`,
        scopes: [...OAUTH_PROVIDER_SCOPES, OAUTH_SCOPE_CMO_MCP],
        resources: cmoMcpOAuthResources(CORE),
      }),
    ],
  });
  const cookies = new Map<string, string>();
  function receive(response: Response) {
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0] ?? "";
      cookies.set(pair.split("=")[0] ?? "", pair);
    }
    return response;
  }
  async function send(path: string, body?: unknown) {
    return receive(
      await auth.handler(
        new Request(`${CORE}/auth${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            origin: WEB,
            "content-type": "application/json",
            cookie: [...cookies.values()].join("; "),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      ),
    );
  }
  /** A browser navigation, as Claude's redirect to our authorize is. */
  async function navigate(url: string) {
    return receive(
      await auth.handler(
        new Request(url, {
          headers: {
            accept: "text/html",
            "sec-fetch-mode": "navigate",
            cookie: [...cookies.values()].join("; "),
          },
        }),
      ),
    );
  }
  /** Claude answers its authorization URL with a code. */
  async function returnFromClaude(claudeUrl: URL) {
    expect(`${claudeUrl.origin}${claudeUrl.pathname}`).toBe(AUTHORIZE);
    claude.nonce = claudeUrl.searchParams.get("nonce");
    const callback = new URL(claudeUrl.searchParams.get("redirect_uri") ?? "");
    callback.searchParams.set("code", "claude-code");
    callback.searchParams.set(
      "state",
      claudeUrl.searchParams.get("state") ?? "",
    );
    callback.searchParams.set("iss", ISSUER);
    return navigate(callback.href);
  }
  async function signInWithClaude(scopes?: string[]) {
    const start = await send("/sign-in/social", {
      provider: "claude",
      callbackURL: `${WEB}/home`,
      errorCallbackURL: `${WEB}/signin`,
      ...(scopes ? { scopes } : {}),
    });
    expect(start.ok).toBe(true);
    const claudeUrl = new URL((await start.json()).url);
    return { claudeUrl, response: await returnFromClaude(claudeUrl) };
  }
  async function signInWithCode(address: string, extra: object = {}) {
    expect(
      (
        await send("/email-otp/send-verification-otp", {
          email: address,
          type: "sign-in",
        })
      ).ok,
    ).toBe(true);
    return send("/sign-in/email-otp", { email: address, otp, ...extra });
  }
  /** Callback, then the terms step's "Create account". */
  async function signUpWithClaude() {
    const { response } = await signInWithClaude();
    const redirect = locationOf(response);
    expect(redirect.searchParams.get("error")).toBe("claude_terms_required");
    const created = await send("/claude/sign-up", {
      xSignUpAttempt: redirect.searchParams.get("xAttempt"),
    });
    expect(created.ok).toBe(true);
    return created;
  }
  async function session() {
    return (await send("/get-session")).json();
  }
  return {
    claude,
    cookies,
    db,
    navigate,
    returnFromClaude,
    send,
    session,
    signInWithClaude,
    signUpWithClaude,
    signInWithCode,
    tokenRequests,
  };
}

function authorizeUrl(params: Record<string, string> = {}) {
  const query = new URLSearchParams({
    client_id: "claude-ai",
    redirect_uri: CLIENT_REDIRECT,
    response_type: "code",
    scope: OAUTH_SCOPE_CMO_MCP,
    resource: CMO_RESOURCE,
    state: "claude-state",
    code_challenge: createHash("sha256")
      .update(CODE_VERIFIER)
      .digest("base64url"),
    code_challenge_method: "S256",
    idp_hint: "claude",
    ...params,
  });
  for (const [key, value] of Object.entries(params)) {
    if (value === "") query.delete(key);
  }
  return `${CORE}/auth/oauth2/authorize?${query}`;
}

function locationOf(response: Response): URL {
  return new URL(response.headers.get("location") ?? "");
}

function expectAccountNotLinkedLogs() {
  expectConsole(
    "warn",
    /^\S+ WARN \[Better Auth\]: User already exist but account isn't linked to claude/,
  );
  expectConsole("error", /^\S+ ERROR \[Better Auth\]: account_not_linked/);
}

describe("the Claude provider", () => {
  it("is off without both credentials", () => {
    expect(getClaudeProviderConfig({})).toBeUndefined();
    expect(
      getClaudeProviderConfig({ CLAUDE_SIGN_IN_CLIENT_ID: "id" }),
    ).toBeUndefined();
    expect(
      getClaudeProviderConfig({ CLAUDE_SIGN_IN_CLIENT_SECRET: "secret" }),
    ).toBeUndefined();
  });

  it("refuses Claude sign-in while it is off", async () => {
    const app = createAuth({ enabled: false });
    expectConsole("error", /^\S+ ERROR \[Better Auth\]: Provider not found/);
    const start = await app.send("/sign-in/social", {
      provider: "claude",
      callbackURL: `${WEB}/home`,
    });
    expect(start.ok).toBe(false);
  });

  it("is never trusted for linking", () => {
    expect(isTrustedSocialProviderId("claude")).toBe(false);
    expect(accountOptions.accountLinking.trustedProviders).not.toContain(
      "claude",
    );
  });

  it("maps a missing email_verified to false and fills the name", async () => {
    await expect(
      mapClaudeProfileToUser({
        email: "grace.hopper@example.com",
        emailVerified: false,
      }),
    ).resolves.toEqual({
      name: "grace.hopper",
      image: undefined,
      emailVerified: false,
      firstName: "grace.hopper",
      lastName: undefined,
    });
    await expect(
      mapClaudeProfileToUser({
        email,
        emailVerified: true,
        email_verified: true,
        name: "Ada Lovelace",
      }),
    ).resolves.toMatchObject({
      name: "Ada Lovelace",
      emailVerified: true,
      firstName: "Ada",
      lastName: "Lovelace",
    });
  });
});

describe("Sign in with Claude", () => {
  it("never asks for offline_access and sends the secret in the body", async () => {
    const app = createAuth();
    const { claudeUrl, response } = await app.signInWithClaude([
      "offline_access",
    ]);
    expect(claudeUrl.searchParams.get("scope")).toBe("openid email profile");
    expect(claudeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(claudeUrl.searchParams.get("nonce")).toBeTruthy();
    expect(locationOf(response).searchParams.get("error")).toBe(
      "claude_terms_required",
    );
    expect(app.tokenRequests).toHaveLength(1);
    expect(app.tokenRequests[0]?.body.get("client_secret")).toBe(
      CLAUDE_CLIENT_SECRET,
    );
    expect(app.tokenRequests[0]?.headers.get("authorization")).toBeNull();
  });

  it("creates an account for a confirmed address only after the terms step, keeping only the subject", async () => {
    const app = createAuth();
    const { response } = await app.signInWithClaude();
    const redirect = locationOf(response);
    expect(redirect.searchParams.get("error")).toBe("claude_terms_required");
    expect(app.db.user).toEqual([]);
    expect(app.db.account).toEqual([]);
    expect(await app.session()).toBeNull();

    const created = await app.send("/claude/sign-up", {
      xSignUpAttempt: redirect.searchParams.get("xAttempt"),
    });
    expect(created.ok).toBe(true);
    expect((await app.session()).user.email).toBe(email);
    expect(app.db.user).toMatchObject([
      {
        email,
        emailVerified: true,
        name: "Ada Lovelace",
        firstName: "Ada",
        lastName: "Lovelace",
      },
    ]);
    expect(app.db.account).toMatchObject([
      {
        providerId: "claude",
        accountId: sub,
        accessToken: null,
        refreshToken: null,
        idToken: null,
      },
    ]);
  });

  it("refuses the terms step without the callback's proof, twice, or for an unconfirmed address", async () => {
    const app = createAuth();
    const { response } = await app.signInWithClaude();
    const xSignUpAttempt = locationOf(response).searchParams.get("xAttempt");
    const proof = new Map(app.cookies);
    app.cookies.clear();
    expect((await app.send("/claude/sign-up", { xSignUpAttempt })).status).toBe(
      400,
    );
    for (const [name, value] of proof) app.cookies.set(name, value);
    expect((await app.send("/claude/sign-up", { xSignUpAttempt })).ok).toBe(
      true,
    );
    expect((await app.send("/claude/sign-up", { xSignUpAttempt })).status).toBe(
      400,
    );

    const unconfirmed = createAuth();
    unconfirmed.claude.account = { sub, email };
    const pending = await unconfirmed.signInWithClaude();
    const attempt = locationOf(pending.response);
    expect(attempt.searchParams.get("error")).toBe("x_email_required");
    expect(
      (
        await unconfirmed.send("/claude/sign-up", {
          xSignUpAttempt: attempt.searchParams.get("xAttempt"),
        })
      ).status,
    ).toBe(400);
    expect(unconfirmed.db.user).toEqual([]);
  });

  it("refuses the terms step when the address gained an account meanwhile", async () => {
    const app = createAuth();
    const { response } = await app.signInWithClaude();
    const xSignUpAttempt = locationOf(response).searchParams.get("xAttempt");
    const proof = new Map(app.cookies);
    await app.signInWithCode(email);
    app.cookies.clear();
    for (const [name, value] of proof) app.cookies.set(name, value);
    const refused = await app.send("/claude/sign-up", { xSignUpAttempt });
    expect(refused.status).toBe(409);
    expect(app.db.account.some((a) => a.providerId === "claude")).toBe(false);
  });

  it("signs in the subject's owner whatever address Claude now reports", async () => {
    const app = createAuth();
    await app.signUpWithClaude();
    const { user: owner } = await app.session();
    app.cookies.clear();
    await app.signInWithCode("other@example.com");
    app.cookies.clear();

    app.claude.account = {
      sub,
      email: "other@example.com",
      emailVerified: true,
    };
    await app.signInWithClaude();
    expect((await app.session()).user.id).toBe(owner.id);
    expect(app.db.account.filter((a) => a.providerId === "claude")).toEqual([
      expect.objectContaining({ userId: owner.id }),
    ]);
  });

  it("links a confirmed address to its verified account", async () => {
    const app = createAuth();
    await app.signInWithCode(email);
    const { user } = await app.session();
    app.cookies.clear();

    await app.signInWithClaude();
    expect((await app.session()).user.id).toBe(user.id);
    expect(app.db.user).toHaveLength(1);
    expect(app.db.account).toMatchObject([
      { providerId: "claude", accountId: sub, userId: user.id },
    ]);
  });

  it("links nothing when the addresses differ beyond A to Z case", async () => {
    const app = createAuth();
    // Email codes take ASCII addresses only; such an account predates them.
    app.db.user.push({
      id: randomUUID(),
      email: "äda@example.com",
      emailVerified: true,
      name: "Ada",
      termsAccepted: true,
      marketingOptIn: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    app.claude.account = { sub, email: "Äda@example.com", emailVerified: true };
    const { response } = await app.signInWithClaude();
    expect(locationOf(response).searchParams.get("error")).toBe(
      "x_account_exists",
    );
    expect(await app.session()).toBeNull();
    expect(app.db.account.some((a) => a.providerId === "claude")).toBe(false);
  });

  it("links an existing account only after its email code when Claude does not confirm the address", async () => {
    const app = createAuth();
    await app.signInWithCode(email);
    const { user } = await app.session();
    app.cookies.clear();

    app.claude.account = { sub, email };
    expectAccountNotLinkedLogs();
    const { response } = await app.signInWithClaude();
    const redirect = locationOf(response);
    expect(redirect.searchParams.get("error")).toBe("x_email_required");
    const xSignUpAttempt = redirect.searchParams.get("xAttempt");
    expect(await app.session()).toBeNull();
    expect(app.db.account.some((a) => a.providerId === "claude")).toBe(false);

    // Proving another account's address links nothing.
    await app.signInWithCode("other@example.com");
    app.cookies.delete(
      [...app.cookies.keys()].find((name) => name.includes("session_token")) ??
        "",
    );
    const other = await app.signInWithCode("other@example.com", {
      xSignUpAttempt,
    });
    expect(other.status).toBe(409);

    const proven = await app.signInWithCode(email, { xSignUpAttempt });
    expect(proven.ok).toBe(true);
    expect((await proven.json()).user.id).toBe(user.id);
    expect(app.db.account.filter((a) => a.providerId === "claude")).toEqual([
      expect.objectContaining({ accountId: sub, userId: user.id }),
    ]);
  });

  it("creates the account only after the email code when Claude does not confirm the address", async () => {
    const app = createAuth();
    app.claude.account = { sub, email };
    const { response } = await app.signInWithClaude();
    const redirect = locationOf(response);
    expect(redirect.searchParams.get("error")).toBe("x_email_required");
    expect(app.db.user).toEqual([]);

    const created = await app.signInWithCode(email, {
      xSignUpAttempt: redirect.searchParams.get("xAttempt"),
    });
    expect(created.ok).toBe(true);
    expect(app.db.user).toMatchObject([{ email, emailVerified: true }]);
    expect(app.db.account).toMatchObject([
      { providerId: "claude", accountId: sub },
    ]);
  });
});

describe("idp_hint=claude", () => {
  it("counts only for the cmo:mcp scope and CMO MCP resources", () => {
    const cmo = cmoMcpResourceIdentifiers(CORE);
    const hinted = { idp_hint: "claude", scope: OAUTH_SCOPE_CMO_MCP };
    expect(
      isClaudeIdpHintRequest({ ...hinted, resource: CMO_RESOURCE }, cmo),
    ).toBe(true);
    expect(
      isClaudeIdpHintRequest({ ...hinted, resource: `${CORE}/mcp` }, cmo),
    ).toBe(false);
    expect(
      isClaudeIdpHintRequest(
        { ...hinted, resource: [CMO_RESOURCE, `${CORE}/mcp`] },
        cmo,
      ),
    ).toBe(false);
    expect(
      isClaudeIdpHintRequest(
        { ...hinted, scope: "cmo:mcp sokosumi:mcp", resource: CMO_RESOURCE },
        cmo,
      ),
    ).toBe(false);
  });

  it("refuses a Claude request older than 30 minutes", async () => {
    const app = createAuth();
    await app.signInWithCode(email);
    app.cookies.clear();
    const claudeUrl = locationOf(await app.navigate(authorizeUrl()));
    const seen = app.db.verification.find((row) =>
      String(row.identifier).startsWith("claude-idp-hint:seen:"),
    );
    expect(seen).toBeDefined();
    if (seen) {
      seen.value = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    }
    const location = locationOf(await app.returnFromClaude(claudeUrl));
    expect(location.origin).not.toBe(new URL(CLIENT_REDIRECT).origin);
    expect(location.searchParams.get("error")).toBe("claude_request_expired");
    expect(location.searchParams.get("code")).toBeNull();
  });

  it("starts the Claude sign-in at once, and only once per Claude request", async () => {
    const app = createAuth();
    const first = locationOf(await app.navigate(authorizeUrl()));
    expect(`${first.origin}${first.pathname}`).toBe(AUTHORIZE);
    expect(first.searchParams.get("scope")).toBe("openid email profile");

    const again = locationOf(await app.navigate(authorizeUrl()));
    expect(`${again.origin}${again.pathname}`).toBe(`${WEB}/signin`);
    expect(again.searchParams.get("idp_hint")).toBe("claude");

    // Another Claude request starts again.
    const next = locationOf(
      await app.navigate(authorizeUrl({ state: "next-claude-state" })),
    );
    expect(`${next.origin}${next.pathname}`).toBe(AUTHORIZE);
  });

  it.each([
    ["another scope", { scope: OAUTH_SCOPE_OPENID }],
    ["no resource", { resource: "" }],
    ["another hint", { idp_hint: "google" }],
  ])("shows the sign-in page for %s", async (_label, params) => {
    const app = createAuth();
    const location = locationOf(await app.navigate(authorizeUrl(params)));
    expect(`${location.origin}${location.pathname}`).toBe(`${WEB}/signin`);
    expect(
      app.db.verification.some((row) =>
        String(row.identifier).startsWith("claude-idp-hint:"),
      ),
    ).toBe(false);
  });

  it("shows the sign-in page while the provider is off", async () => {
    const app = createAuth({ enabled: false });
    const location = locationOf(await app.navigate(authorizeUrl()));
    expect(`${location.origin}${location.pathname}`).toBe(`${WEB}/signin`);
    expect(location.searchParams.get("prompt")).toBeNull();
  });

  it("returns from Claude to the consent page", async () => {
    const app = createAuth();
    await app.signInWithCode(email);
    app.cookies.clear();
    const claudeUrl = locationOf(await app.navigate(authorizeUrl()));
    const location = locationOf(await app.returnFromClaude(claudeUrl));
    expect(`${location.origin}${location.pathname}`).toBe(
      `${WEB}/oauth/consent`,
    );
    expect(app.db.account).toMatchObject([{ providerId: "claude" }]);
  });

  it("shows a new account the terms step, then the consent page", async () => {
    const app = createAuth();
    const claudeUrl = locationOf(await app.navigate(authorizeUrl()));
    const terms = locationOf(await app.returnFromClaude(claudeUrl));
    expect(`${terms.origin}${terms.pathname}`).toBe(`${WEB}/signin`);
    expect(terms.searchParams.get("error")).toBe("claude_terms_required");
    expect(app.db.user).toEqual([]);

    const signed = new URLSearchParams(terms.search);
    const xSignUpAttempt = signed.get("xAttempt");
    signed.delete("error");
    signed.delete("xAttempt");
    const created = await app.send("/claude/sign-up", {
      xSignUpAttempt,
      oauth_query: signed.toString(),
    });
    expect(created.ok).toBe(true);
    const { url } = await created.json();
    expect(new URL(url).pathname).toBe("/oauth/consent");
    expect(app.db.account).toMatchObject([{ providerId: "claude" }]);
  });

  it("always shows the consent page, even after an earlier consent", async () => {
    const app = createAuth();
    await app.signInWithCode(email);
    const consent = async (consentPage: URL) => {
      const answer = await app.send("/oauth2/consent", {
        accept: true,
        oauth_query: consentPage.search.slice(1),
      });
      expect(answer.ok).toBe(true);
      return new URL((await answer.json()).url);
    };

    // The first time, consent is asked whatever the hint.
    const plain = locationOf(
      await app.navigate(authorizeUrl({ idp_hint: "" })),
    );
    expect(plain.pathname).toBe("/oauth/consent");
    expect((await consent(plain)).searchParams.get("code")).toBeTruthy();

    // Better Auth then skips it, but not for a Claude request.
    const remembered = locationOf(
      await app.navigate(authorizeUrl({ idp_hint: "" })),
    );
    expect(remembered.searchParams.get("code")).toBeTruthy();
    const hinted = locationOf(await app.navigate(authorizeUrl()));
    expect(hinted.pathname).toBe("/oauth/consent");
    expect(hinted.searchParams.get("prompt")).toBe("consent");

    // Accepting returns the code instead of asking again.
    const answered = await consent(hinted);
    expect(answered.origin + answered.pathname).toBe(CLIENT_REDIRECT);
    expect(answered.searchParams.get("code")).toBeTruthy();

    // A silent request is refused rather than answered without the page.
    const silent = locationOf(
      await app.navigate(
        authorizeUrl({ prompt: "none", state: "silent-claude-state" }),
      ),
    );
    expect(silent.searchParams.get("code")).toBeNull();
    expect(silent.searchParams.get("error")).toBeTruthy();
  });
});
