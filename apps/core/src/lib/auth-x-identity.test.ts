import { expectConsole } from "@sokosumi/utils/test-console";
import { memoryAdapter } from "better-auth/adapters/memory";
import { betterAuth } from "better-auth/minimal";
import { emailOTP } from "better-auth/plugins/email-otp";
import { oAuthProxy } from "better-auth/plugins/oauth-proxy";
import { afterEach, describe, expect, it, vi } from "vitest";

import { emailCodeSignIn } from "./auth-email-code-sign-in";
import {
  accountOptions,
  getTwitterProviderOptions,
} from "./auth-social-providers";
import { validateXUser, xIdentity } from "./auth-x-identity";

const origin = "https://auth.example.com";
const email = "ada@example.com";
const subject = "123456789";
const picture = "https://pbs.twimg.com/profile_images/avatar.png";
const profile = {
  id: subject,
  username: "ada",
  name: "Ada Lovelace",
  profile_image_url: picture,
};
const otp = "123456";

function createAuth(
  confirmedEmail?: string,
  {
    baseURL = origin,
    proxy = false,
    claimedEmail,
  }: {
    baseURL?: string;
    proxy?: boolean;
    claimedEmail?: string | undefined;
  } = {},
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === "/2/oauth2/token") {
        return Response.json({
          access_token: "x-token",
          token_type: "bearer",
          scope: "users.read tweet.read users.email",
        });
      }
      if (url.searchParams.get("user.fields") === "confirmed_email") {
        return Response.json({
          data: { id: subject, confirmed_email: confirmedEmail },
        });
      }
      if (url.pathname === "/2/users/me")
        return Response.json({ data: { ...profile, email: claimedEmail } });
      throw new Error(`Unexpected provider request to ${url.pathname}`);
    }),
  );
  const db = { user: [], session: [], account: [], verification: [] };
  const auth = betterAuth({
    baseURL,
    basePath: "/auth",
    secret: `test-secret-that-is-long-enough:${baseURL}`,
    database: memoryAdapter(db),
    rateLimit: { enabled: false },
    emailAndPassword: { enabled: true },
    socialProviders: {
      twitter: getTwitterProviderOptions({
        X_CLIENT_ID: "client-id",
        X_CLIENT_SECRET: "client-secret",
      }),
    },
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
      ...(proxy
        ? [
            oAuthProxy({
              currentURL: baseURL,
              productionURL: origin,
              secret: "shared-proxy-test-secret-at-least-32-characters",
            }),
          ]
        : []),
    ],
  });
  const cookies = new Map<string, string>();
  async function send(path: string, body?: unknown) {
    const request = new Request(`${baseURL}/auth${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin: baseURL,
        "content-type": "application/json",
        cookie: [...cookies.values()].join("; "),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const response = await auth.handler(request);
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0] ?? "";
      cookies.set(pair.split("=")[0] ?? "", pair);
    }
    return response;
  }
  async function callback(path = "/sign-in/social") {
    const start = await send(path, {
      provider: "twitter",
      callbackURL: `${origin}/connections`,
      errorCallbackURL: `${origin}/signin`,
    });
    expect(start.ok).toBe(true);
    const { url } = await start.json();
    const state = new URL(url).searchParams.get("state");
    return send(`/callback/twitter?code=x-code&state=${state}`);
  }
  return { callback, cookies, db, send };
}

afterEach(() => vi.unstubAllGlobals());

describe("X sign-in", () => {
  it("creates a verified account when X confirms the email", async () => {
    const { callback, db } = createAuth(email);
    const response = await callback();
    expect(response.headers.get("location")).toBe(`${origin}/connections`);
    expect(db.user).toMatchObject([
      { email, emailVerified: true, name: profile.name, image: picture },
    ]);
    expect(db.account).toMatchObject([
      {
        providerId: "twitter",
        accountId: subject,
        providerHandle: "@ada",
        accessToken: null,
      },
    ]);
  });

  it("creates a linked user only after the email code is accepted", async () => {
    const { callback, db, send } = createAuth();
    const response = await callback();
    const redirect = new URL(response.headers.get("location") ?? "");
    expect(redirect.searchParams.get("error")).toBe("x_email_required");
    const xSignUpAttempt = redirect.searchParams.get("xAttempt");
    expect(xSignUpAttempt).toBeTruthy();
    expect(db.user).toEqual([]);
    expect(db.account).toEqual([]);
    expect(db.session).toEqual([]);

    expect(
      (
        await send("/email-otp/send-verification-otp", {
          email,
          type: "sign-in",
        })
      ).ok,
    ).toBe(true);
    const refused = await send("/sign-in/email-otp", {
      email,
      otp: "999999",
      xSignUpAttempt,
    });
    expect(await refused.json()).toMatchObject({ code: "INVALID_OTP" });
    expect(db.user).toEqual([]);

    const ret = await send("/sign-in/email-otp", {
      email,
      otp,
      xSignUpAttempt,
      name: "Edited",
    });
    expect(ret.ok).toBe(true);
    expect((await ret.json()).user).toMatchObject({
      email,
      emailVerified: true,
      name: profile.name,
      image: picture,
    });
    expect(db.account).toMatchObject([
      { providerId: "twitter", accountId: subject, providerHandle: "@ada" },
    ]);
    expect((await callback()).headers.get("location")).toBe(
      `${origin}/connections`,
    );
  });

  it("links a confirmed X email and signs in its existing user", async () => {
    const { callback, cookies, db, send } = createAuth(email);
    await signInVerified(send, email);
    const { user } = await (await send("/get-session")).json();
    cookies.clear();

    expect((await callback()).headers.get("location")).toBe(
      `${origin}/connections`,
    );
    expect(await (await send("/get-session")).json()).toMatchObject({
      user: { id: user.id, email, name: "Original" },
    });
    expect(db.user).toHaveLength(1);
    expect(db.account).toMatchObject([
      {
        providerId: "twitter",
        accountId: subject,
        userId: user.id,
        providerHandle: "@ada",
        accessToken: null,
        refreshToken: null,
      },
    ]);
  });

  it.each([undefined, email])(
    "keeps the existing user signed out with only a claimed email of %s",
    async (claimedEmail) => {
      const { callback, cookies, db, send } = createAuth(undefined, {
        claimedEmail,
      });
      await signInVerified(send, email);
      cookies.clear();

      if (claimedEmail) expectAccountNotLinkedLogs();
      const location = new URL(
        (await callback()).headers.get("location") ?? "",
      );
      expect(location.searchParams.get("error")).toBe(
        claimedEmail ? "x_account_exists" : "x_email_required",
      );
      expect(await (await send("/get-session")).json()).toBeNull();
      expect(db.user).toHaveLength(1);
      expect(db.account).toEqual([]);
    },
  );

  it("signs in the linked subject owner when X reports another user’s email", async () => {
    const { callback, cookies, db, send } = createAuth(email);
    await signInVerified(send, email);
    await signInVerified(send, "owner@example.com");
    const { user: owner } = await (await send("/get-session")).json();
    expect((await callback("/link-social")).headers.get("location")).toBe(
      `${origin}/connections`,
    );
    cookies.clear();

    expect((await callback()).headers.get("location")).toBe(
      `${origin}/connections`,
    );
    expect(await (await send("/get-session")).json()).toMatchObject({
      user: { id: owner.id, email: owner.email },
    });
    expect(db.account).toMatchObject([
      { userId: owner.id, accountId: subject },
    ]);
  });

  it("requires a verified local email for automatic linking", async () => {
    const { callback, cookies, db, send } = createAuth(email);
    expect(
      (
        await send("/sign-up/email", {
          email,
          name: "Original",
          password: "Strong-test-password",
        })
      ).ok,
    ).toBe(true);
    cookies.clear();

    expectAccountNotLinkedLogs();
    const location = new URL((await callback()).headers.get("location") ?? "");
    expect(location.searchParams.get("error")).toBe("x_account_exists");
    expect(await (await send("/get-session")).json()).toBeNull();
    expect(db.account).toMatchObject([{ providerId: "credential" }]);
  });

  it("connects X from a signed-in session and stores the handle on the link", async () => {
    const { callback, db, send } = createAuth(email);
    await signInVerified(send, email);
    const response = await callback("/link-social");
    expect(response.headers.get("location")).toBe(`${origin}/connections`);
    expect(db.user).toMatchObject([{ name: "Original", emailVerified: true }]);
    expect(db.account).toMatchObject([
      {
        providerId: "twitter",
        accountId: subject,
        providerHandle: "@ada",
        accessToken: null,
      },
    ]);
  });

  it("refuses an unverified local account even when X confirms its email", async () => {
    const { callback, db, send } = createAuth(email);
    expect(
      (
        await send("/sign-up/email", {
          email,
          name: "Original",
          password: "Strong-test-password",
        })
      ).ok,
    ).toBe(true);
    const response = await callback("/link-social");
    expect(
      new URL(response.headers.get("location") ?? "").searchParams.get("error"),
    ).toBe("x_link_session_required");
    expect(db.user).toMatchObject([{ name: "Original", emailVerified: false }]);
    expect(db.account).toMatchObject([{ providerId: "credential" }]);
  });

  it.each([
    { proxy: false, browser: "switched account" },
    { proxy: true, browser: "switched account" },
    { proxy: true, browser: "no session" },
    { proxy: true, browser: "original session" },
  ])(
    "checks the callback's $browser with proxy=$proxy",
    async ({ proxy, browser }) => {
      const clientOrigin = proxy ? "https://preview.example.com" : origin;
      const client = createAuth("other@example.com", {
        baseURL: clientOrigin,
        proxy,
      });
      const production = proxy
        ? createAuth("other@example.com", { proxy: true })
        : client;
      await signInVerified(client.send, email);
      const start = await client.send("/link-social", {
        provider: "twitter",
        callbackURL: `${clientOrigin}/connections`,
        errorCallbackURL: `${clientOrigin}/signin`,
      });
      expect(start.ok).toBe(true);
      const { url } = await start.json();
      const state = new URL(url).searchParams.get("state");

      if (browser === "switched account") {
        await signInVerified(client.send, "second@example.com");
        expect(client.db.session).toHaveLength(2);
      } else if (browser === "no session") {
        client.cookies.clear();
        expect(client.db.session).toHaveLength(1);
      }

      const returned = await production.send(
        `/callback/twitter?code=x-code&state=${state}`,
      );
      const handoff = new URL(returned.headers.get("location") ?? "");
      if (proxy) {
        expect(handoff.origin).toBe(clientOrigin);
        expect(handoff.pathname).toBe("/auth/callback/twitter/oauth-proxy");
        expect(production.db.account).toEqual([]);
      }
      const completed = proxy
        ? await client.send(
            `${handoff.pathname.slice("/auth".length)}${handoff.search}`,
          )
        : returned;
      const destination = new URL(completed.headers.get("location") ?? "");
      if (browser === "original session") {
        expect(destination.href).toBe(`${clientOrigin}/connections`);
        expect(client.db.account).toMatchObject([
          { providerId: "twitter", providerHandle: "@ada" },
        ]);
      } else {
        expect(destination.searchParams.get("error")).toBe(
          "x_link_session_required",
        );
        expect(client.db.account).toEqual([]);
      }
    },
  );

  it("never forwards caller-supplied scopes beyond X's identity lookup", async () => {
    const { send } = createAuth();
    const start = await send("/sign-in/social", {
      provider: "twitter",
      callbackURL: `${origin}/`,
      scopes: ["tweet.write", "offline.access"],
    });
    const { url } = await start.json();
    expect(new URL(url).searchParams.get("scope")).toBe(
      "users.read tweet.read users.email",
    );
  });

  it("does not consume the code or link an existing account in the no-email flow", async () => {
    const { callback, db, send } = createAuth();
    expect(
      (
        await send("/sign-up/email", {
          email,
          name: "Original",
          password: "Strong-test-password",
        })
      ).ok,
    ).toBe(true);
    const response = await callback();
    const attempt = new URL(
      response.headers.get("location") ?? "",
    ).searchParams.get("xAttempt");
    const unproven = await send("/sign-in/email-otp", {
      email,
      otp,
      xSignUpAttempt: attempt,
    });
    expect(await unproven.json()).toMatchObject({ code: "INVALID_OTP" });
    await send("/email-otp/send-verification-otp", { email, type: "sign-in" });
    const refused = await send("/sign-in/email-otp", {
      email,
      otp,
      xSignUpAttempt: attempt,
    });
    expect(await refused.json()).toMatchObject({ code: "x_account_exists" });
    expect(db.account).toMatchObject([{ providerId: "credential" }]);
    expect(db.user).toHaveLength(1);
  });

  it.each([undefined, "other@example.com"])(
    "connects X from a verified local session when its provider email is %s",
    async (confirmedEmail) => {
      const { callback, db, send } = createAuth(confirmedEmail);
      await send("/email-otp/send-verification-otp", {
        email,
        type: "sign-in",
      });
      await send("/sign-in/email-otp", { email, otp, name: "Original" });
      const response = await callback("/link-social");
      expect(response.headers.get("location")).toBe(`${origin}/connections`);
      expect(db.account).toMatchObject([
        { providerId: "twitter", providerHandle: "@ada" },
      ]);
      expect(db.user).toMatchObject([{ email, name: "Original" }]);
    },
  );

  it("starts email confirmation in the preview after the production OAuth proxy", async () => {
    const previewOrigin = "https://preview.example.com";
    const preview = createAuth(undefined, {
      baseURL: previewOrigin,
      proxy: true,
    });
    const production = createAuth(undefined, { proxy: true });
    const start = await preview.send("/sign-in/social", {
      provider: "twitter",
      callbackURL: `${previewOrigin}/`,
      errorCallbackURL: `${previewOrigin}/signin`,
    });
    const { url } = await start.json();
    const authorize = new URL(url);
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      `${origin}/auth/callback/twitter`,
    );
    const returned = await production.send(
      `/callback/twitter?code=x-code&state=${authorize.searchParams.get("state")}`,
    );
    const handoff = new URL(returned.headers.get("location") ?? "");
    expect(handoff.origin).toBe(previewOrigin);
    expect(handoff.pathname).toBe("/auth/callback/twitter/oauth-proxy");
    const completed = await preview.send(
      `${handoff.pathname.slice("/auth".length)}${handoff.search}`,
    );
    const destination = new URL(completed.headers.get("location") ?? "");
    expect(destination.origin).toBe(previewOrigin);
    expect(destination.searchParams.get("error")).toBe("x_email_required");
    expect(destination.searchParams.get("xAttempt")).toBeTruthy();
    expect(production.db.user).toEqual([]);
    expect(preview.db.user).toEqual([]);
  });
});

function expectAccountNotLinkedLogs() {
  expectConsole(
    "warn",
    /^\S+ WARN \[Better Auth\]: User already exist but account isn't linked to twitter/,
  );
  expectConsole("error", /^\S+ ERROR \[Better Auth\]: account_not_linked/);
}

async function signInVerified(
  send: ReturnType<typeof createAuth>["send"],
  address: string,
) {
  expect(
    (
      await send("/email-otp/send-verification-otp", {
        email: address,
        type: "sign-in",
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await send("/sign-in/email-otp", {
        email: address,
        otp,
        name: "Original",
      })
    ).ok,
  ).toBe(true);
}
