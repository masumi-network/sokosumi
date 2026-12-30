import { expectConsole } from "@sokosumi/utils/test-console";
import { memoryAdapter } from "better-auth/adapters/memory";
import { signJWT } from "better-auth/crypto";
import { betterAuth } from "better-auth/minimal";
import { lastLoginMethod } from "better-auth/plugins";
import { emailOTP } from "better-auth/plugins/email-otp";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  emailCodeSignIn,
  resolveEmailCodeSignUpLoginMethod,
} from "../auth-email-code-sign-in";
import {
  accountOptions,
  isTrustedSocialProviderId,
  socialProviderOptions,
} from "../auth-social-providers";
import { validateXUser, xIdentity } from "../auth-x-identity";

const origin = "https://auth.example.com";
const secret = "test-secret-that-is-long-enough-for-better-auth";
const email = "ada@example.com";
const oid = "11111111-2222-3333-4444-555555555555";
const otp = "123456";
const proven = { xms_edov: true };

/** Core's Microsoft setup on an in-memory store; only Microsoft is replaced. */
function createAuth(claims: Record<string, unknown> = {}) {
  const microsoft = { claims: { oid, email, name: "Ada Lovelace", ...claims } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === "/common/oauth2/v2.0/token") {
        return Response.json({
          access_token: "microsoft-token",
          token_type: "Bearer",
          id_token: await signJWT(microsoft.claims, secret),
        });
      }
      if (url.hostname === "graph.microsoft.com") {
        return new Response(null, { status: 404 });
      }
      throw new Error(`Unexpected provider request to ${url.href}`);
    }),
  );
  const db: Record<string, Record<string, unknown>[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const auth = betterAuth({
    baseURL: origin,
    basePath: "/auth",
    secret,
    database: memoryAdapter(db),
    rateLimit: { enabled: false },
    socialProviders: { microsoft: socialProviderOptions.microsoft },
    account: accountOptions,
    user: { validateUserInfo: validateXUser },
    plugins: [
      xIdentity(),
      emailCodeSignIn(
        emailOTP({
          generateOTP: () => otp,
          sendVerificationOTP: async () => {},
        }),
      ),
      lastLoginMethod({
        cookieName: "last_method",
        customResolveMethod: resolveEmailCodeSignUpLoginMethod,
      }),
    ],
  });
  const cookies = new Map<string, string>();
  async function send(path: string, body?: unknown) {
    const response = await auth.handler(
      new Request(`${origin}/auth${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          origin,
          "content-type": "application/json",
          cookie: [...cookies.values()].join("; "),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0] ?? "";
      cookies.set(pair.split("=")[0] ?? "", pair);
    }
    return response;
  }
  /** The whole redirect flow; resolves to where the callback sends the person. */
  async function microsoftFlow(path = "/sign-in/social") {
    const start = await send(path, {
      provider: "microsoft",
      callbackURL: `${origin}/home`,
      errorCallbackURL: `${origin}/signin`,
    });
    expect(start.ok).toBe(true);
    const state = new URL((await start.json()).url).searchParams.get("state");
    const response = await send(`/callback/microsoft?code=code&state=${state}`);
    return new URL(response.headers.get("location") ?? "");
  }
  async function signInWithCode(address: string, extra: object = {}) {
    await send("/email-otp/send-verification-otp", {
      email: address,
      type: "sign-in",
    });
    return send("/sign-in/email-otp", { email: address, otp, ...extra });
  }
  async function session() {
    return (await send("/get-session")).json();
  }
  return { cookies, db, microsoft, microsoftFlow, session, signInWithCode };
}

function expectAccountNotLinkedLogs() {
  expectConsole(
    "warn",
    /^\S+ WARN \[Better Auth\]: User already exist but account isn't linked to microsoft/,
  );
  expectConsole("error", /^\S+ ERROR \[Better Auth\]: account_not_linked/);
}

afterEach(() => vi.unstubAllGlobals());

describe("Microsoft sign-in", () => {
  it("is not trusted for linking by name", () => {
    expect(isTrustedSocialProviderId("microsoft")).toBe(false);
    expect(accountOptions.accountLinking.trustedProviders).toEqual(["google"]);
  });

  it.each([
    [true, { xms_edov: true }],
    [true, { xms_edov: 1 }],
    [true, { xms_edov: "1" }],
    [true, { xms_edov: "true" }],
    [true, { verified_primary_email: ["Ada@Example.com"] }],
    [true, { verified_secondary_email: [email] }],
    [false, {}],
    [false, { xms_edov: false }],
    [false, { xms_edov: "0" }],
    [false, { xms_edov: true, email: undefined }],
    [false, { verified_primary_email: [] }],
    [false, { verified_primary_email: ["someone@example.com"] }],
    // Only a whole address counts, never a part of one.
    [false, { verified_primary_email: `not-${email}` }],
    // Not an Entra claim.
    [false, { email_verified: true }],
  ])("maps emailVerified to %s for %j", async (emailVerified, claims) => {
    await expect(
      socialProviderOptions.microsoft.mapProfileToUser({
        name: "Ada Lovelace",
        picture: "",
        email,
        ...claims,
      }),
    ).resolves.toMatchObject({ emailVerified });
  });

  it("creates a verified account when Microsoft proves the address", async () => {
    const app = createAuth(proven);
    expect((await app.microsoftFlow()).pathname).toBe("/home");
    expect(app.db.user).toMatchObject([{ email, emailVerified: true }]);
    expect(app.db.account).toMatchObject([
      { providerId: "microsoft", accountId: oid },
    ]);
  });

  it("creates the account only after the email code when the address is unproven", async () => {
    const app = createAuth();
    const redirect = await app.microsoftFlow();
    expect(redirect.searchParams.get("error")).toBe("x_email_required");
    expect(app.db.user).toEqual([]);
    expect(app.db.session).toEqual([]);

    const created = await app.signInWithCode(email, {
      xSignUpAttempt: redirect.searchParams.get("xAttempt"),
    });
    expect(created.ok).toBe(true);
    expect(app.db.user).toMatchObject([
      { email, emailVerified: true, name: "Ada Lovelace" },
    ]);
    expect(app.db.account).toMatchObject([
      { providerId: "microsoft", accountId: oid },
    ]);
    expect(app.cookies.get("last_method")).toBe("last_method=microsoft");

    // The next sign-in needs no code.
    app.cookies.clear();
    expect((await app.microsoftFlow()).pathname).toBe("/home");
    expect((await app.session()).user.email).toBe(email);
  });

  it("links a proven address to its existing account", async () => {
    const app = createAuth(proven);
    await app.signInWithCode(email);
    const { user } = await app.session();
    app.cookies.clear();

    expect((await app.microsoftFlow()).pathname).toBe("/home");
    expect((await app.session()).user.id).toBe(user.id);
    expect(app.db.account).toMatchObject([
      { providerId: "microsoft", accountId: oid, userId: user.id },
    ]);
  });

  it.each([{}, { email_verified: true }, { xms_edov: false }])(
    "leaves the existing account alone for %j",
    async (claims) => {
      const app = createAuth(claims);
      await app.signInWithCode(email);
      app.cookies.clear();

      expectAccountNotLinkedLogs();
      const redirect = await app.microsoftFlow();
      expect(redirect.searchParams.get("error")).toBe("account_not_linked");
      expect(await app.session()).toBeNull();
      expect(app.db.account).toEqual([]);
    },
  );

  it("does not spend the pending sign-up on an address that has an account", async () => {
    const app = createAuth({ email: "new@example.com" });
    await app.signInWithCode(email);
    app.cookies.clear();
    const redirect = await app.microsoftFlow();

    const refused = await app.signInWithCode(email, {
      xSignUpAttempt: redirect.searchParams.get("xAttempt"),
    });
    expect(refused.status).toBe(409);
    expect(app.db.account).toEqual([]);
  });

  it("keeps signing in a linked account, whatever Microsoft now says of the address", async () => {
    const app = createAuth(proven);
    await app.microsoftFlow();
    const { user } = await app.session();
    await app.signInWithCode("other@example.com");
    app.cookies.clear();

    app.microsoft.claims = {
      oid,
      email: "other@example.com",
      name: "Ada Lovelace",
    };
    expect((await app.microsoftFlow()).pathname).toBe("/home");
    expect((await app.session()).user).toMatchObject({
      id: user.id,
      email,
      emailVerified: true,
    });
  });

  it("sends an unverified existing account to sign in first, even for a proven address", async () => {
    const app = createAuth(proven);
    await app.signInWithCode(email);
    app.cookies.clear();
    for (const user of app.db.user) user.emailVerified = false;

    expectAccountNotLinkedLogs();
    const redirect = await app.microsoftFlow();
    expect(redirect.searchParams.get("error")).toBe("account_not_linked");
    expect(app.db.account).toEqual([]);
  });

  it("connects Microsoft from the owner's signed-in session without a proven address", async () => {
    const app = createAuth();
    await app.signInWithCode(email);
    const { user } = await app.session();

    expect((await app.microsoftFlow("/link-social")).pathname).toBe("/home");
    expect(app.db.account).toMatchObject([
      { providerId: "microsoft", accountId: oid, userId: user.id },
    ]);
  });

  it("connects no Microsoft account with another address", async () => {
    const app = createAuth({ email: "other@example.com", ...proven });
    await app.signInWithCode(email);

    const redirect = await app.microsoftFlow("/link-social");
    expect(redirect.searchParams.get("error")).toBe("email_does_not_match");
    expect(app.db.account).toEqual([]);
  });

  it("connects no unproven Microsoft account with another address", async () => {
    const app = createAuth({ email: "other@example.com" });
    await app.signInWithCode(email);

    expectConsole(
      "error",
      /^\S+ ERROR \[Better Auth\]: Unable to link account - untrusted provider/,
    );
    const redirect = await app.microsoftFlow("/link-social");
    expect(redirect.searchParams.get("error")).toBe("unable_to_link_account");
    expect(app.db.account).toEqual([]);
  });
});
