import { memoryAdapter } from "better-auth/adapters/memory";
import { betterAuth } from "better-auth/minimal";
import { emailOTP } from "better-auth/plugins/email-otp";
import { oAuthProxy } from "better-auth/plugins/oauth-proxy";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  emailCodeSignIn,
  isXLinkCodeDelivery,
} from "./auth-email-code-sign-in";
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

function createAuth(confirmedEmail?: string, baseURL = origin, proxy = false) {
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
        return Response.json({ data: profile });
      throw new Error(`Unexpected provider request to ${url.pathname}`);
    }),
  );
  const db = { user: [], session: [], account: [], verification: [] };
  const delivered: Array<{ email: string; otp: string; connectsX: boolean }> =
    [];
  const generateOTP = vi.fn(() => otp);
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
          generateOTP,
          resendStrategy: "reuse",
          sendVerificationOTP: async ({ email, otp }, ctx) => {
            delivered.push({ email, otp, connectsX: isXLinkCodeDelivery(ctx) });
          },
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
  async function send(
    path: string,
    body?: Record<string, unknown>,
    attempt?: string,
  ) {
    const request = new Request(`${baseURL}/auth${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin: baseURL,
        "content-type": "application/json",
        cookie: [...cookies.values()].join("; "),
      },
      body:
        body === undefined
          ? undefined
          : JSON.stringify(attempt ? { ...body, xLinkAttempt: attempt } : body),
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
  return {
    callback,
    cookies,
    db,
    delivered,
    generateOTP,
    send,
    context: auth.$context,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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

  it.each([false, true])(
    "proves an existing address and connects X in the initiating browser (proxy=%s)",
    async (proxy) => {
      const clientOrigin = proxy ? "https://preview.example.com" : origin;
      const client = createAuth(email, clientOrigin, proxy);
      const production = proxy ? createAuth(email, origin, true) : client;
      await signInVerified(client.send, email);
      client.cookies.clear();
      const start = await client.send("/sign-in/social", {
        provider: "twitter",
        callbackURL: clientOrigin,
        errorCallbackURL: clientOrigin + "/signin",
      });
      const { url } = await start.json();
      const returned = await production.send(
        "/callback/twitter?code=x-code&state=" +
          new URL(url).searchParams.get("state"),
      );
      const handoff = new URL(returned.headers.get("location")!);
      const completed = proxy
        ? await client.send(handoff.pathname.slice(5) + handoff.search)
        : returned;
      const destination = new URL(completed.headers.get("location")!);
      expect(destination.searchParams.get("error")).toBe(
        "x_link_code_required",
      );
      expect(destination.href).not.toContain(encodeURIComponent(email));
      const attempt = destination.searchParams.get("xAttempt")!;
      const hint = destination.searchParams.get("xEmailHint");
      expect(hint).toBe("a…@example.com");
      const verify = (code: string, address = hint) =>
        client.send(
          "/sign-in/email-otp",
          { email: address, otp: code },
          attempt,
        );
      const sendPath = "/email-otp/send-verification-otp";
      await client.send(sendPath, { email, type: "sign-in", connectsX: true });
      expect(client.delivered.at(-1)?.connectsX).toBe(false);
      expect((await verify(otp)).ok).toBe(false);
      client.generateOTP.mockReturnValue("234567");
      expect(
        (await client.send(sendPath, { email: hint, type: "sign-in" }, attempt))
          .ok,
      ).toBe(true);
      expect(client.delivered.at(-1)).toEqual({
        email,
        otp: "234567",
        connectsX: true,
      });
      expect(
        (await client.send("/sign-in/email-otp", { email, otp: "234567" })).ok,
      ).toBe(false);
      expect((await verify(otp)).ok).toBe(false);
      expect((await verify("234567", "other@example.com")).ok).toBe(false);
      const jar = new Map(client.cookies);
      client.cookies.clear();
      expect((await verify("234567")).ok).toBe(false);
      for (const [k, v] of jar) client.cookies.set(k, v);
      expect(client.db.account).toEqual([]);
      const success = await verify("234567");
      expect(await success.json()).toMatchObject({
        user: { email, name: "Original" },
      });
      expect(client.db.account).toMatchObject([
        {
          providerId: "twitter",
          accountId: subject,
          providerHandle: "@ada",
          accessToken: null,
        },
      ]);
      expect(await (await client.send("/get-session")).json()).toMatchObject({
        user: { email, name: "Original" },
      });
      expect(client.db.user).toHaveLength(1);
      client.cookies.clear();
      for (const [name, value] of jar) client.cookies.set(name, value);
      expect(await (await verify("234567")).json()).toMatchObject({
        code: "X_SIGN_UP_EXPIRED",
      });
      if (proxy) expect(production.db.user).toEqual([]);
    },
  );

  it.each([
    "expired pending link",
    "expired code",
    "subject taken",
    "changed address",
    "revoked session",
    "plain sign-in",
  ] as const)("leaves X disconnected after %s", async (scenario) => {
    const client = createAuth(email);
    const { send, callback, cookies, db } = client;
    await signInVerified(send, email);
    if (scenario !== "revoked session") cookies.clear();
    const ret = await callback();
    const destination = new URL(ret.headers.get("location")!);
    const attempt = destination.searchParams.get("xAttempt")!;
    const hint = destination.searchParams.get("xEmailHint");
    expect(destination.searchParams.get("error")).toBe("x_link_code_required");
    await send(
      "/email-otp/send-verification-otp",
      { email: hint, type: "sign-in" },
      attempt,
    );
    const context = await client.context;
    if (scenario === "plain sign-in") {
      await signInVerified(send, email);
      expect(db.account).toEqual([]);
      return;
    }
    if (scenario === "expired pending link")
      vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(
        new Date(Date.now() + 601_000),
      );
    if (scenario === "expired code") {
      const row = await context.adapter.findOne<{ id: string }>({
        model: "verification",
        where: [{ field: "value", value: otp + ":0" }],
      });
      expect(row).toBeTruthy();
      await context.adapter.update({
        model: "verification",
        where: [{ field: "id", value: row!.id }],
        update: { expiresAt: new Date(0) },
      });
    }
    if (scenario === "revoked session") await send("/sign-out", {});
    const owner = (await context.internalAdapter.findUserByEmail(email))!.user;
    if (scenario === "changed address") {
      await context.internalAdapter.updateUser(owner.id, {
        email: "changed@example.com",
      });
      await context.adapter.create({
        model: "user",
        data: { email, name: "Replacement", emailVerified: true },
      });
      const deliveries = client.delivered.length;
      const resend = await send(
        "/email-otp/send-verification-otp",
        { email: hint, type: "sign-in" },
        attempt,
      );
      expect(resend.ok).toBe(false);
      expect(client.delivered).toHaveLength(deliveries);
    }
    if (scenario === "subject taken") {
      const other = await context.adapter.create<
        { email: string; name: string; emailVerified: boolean },
        { id: string }
      >({
        model: "user",
        data: {
          email: "other@example.com",
          name: "Other",
          emailVerified: true,
        },
      });
      await context.adapter.create({
        model: "account",
        data: {
          providerId: "twitter",
          accountId: subject,
          userId: other.id,
        },
      });
    }
    const sessions = db.session.length;
    const response = await send(
      "/sign-in/email-otp",
      { email: hint, otp },
      attempt,
    );
    expect(response.ok).toBe(false);
    expect(db.session).toHaveLength(sessions);
    expect(db.account).not.toContainEqual(
      expect.objectContaining({ providerId: "twitter", userId: owner.id }),
    );
  });

  it("signs in the linked subject owner when X reports another user’s email", async () => {
    const client = createAuth(email);
    await signInVerified(client.send, email);
    await signInVerified(client.send, "owner@example.com");
    const context = await client.context;
    const owner = (await context.internalAdapter.findUserByEmail(
      "owner@example.com",
    ))!.user;
    await context.adapter.create({
      model: "account",
      data: { providerId: "twitter", accountId: subject, userId: owner.id },
    });
    client.cookies.clear();
    const response = await client.callback();
    expect(response.headers.get("location")).toBe(`${origin}/connections`);
    expect(await (await client.send("/get-session")).json()).toMatchObject({
      user: { id: owner.id, email: owner.email },
    });
    expect(client.db.account).toMatchObject([
      { userId: owner.id, accountId: subject },
    ]);
  });

  it.each([false, true])(
    "requires the initiating browser before issuing a pending link (proxy=%s)",
    async (proxy) => {
      const clientOrigin = proxy ? "https://preview.example.com" : origin;
      const client = createAuth(email, clientOrigin, proxy);
      const production = proxy ? createAuth(email, origin, true) : client;
      await signInVerified(client.send, email);
      client.cookies.clear();
      const start = await client.send("/sign-in/social", {
        provider: "twitter",
        callbackURL: clientOrigin,
        errorCallbackURL: clientOrigin + "/signin",
      });
      const { url } = await start.json();
      // Give the other browser the OAuth state cookie too, so this exercises
      // Core's independent host-bound proof even after OAuth state passes.
      for (const name of client.cookies.keys()) {
        if (name.endsWith(".x_sign_up")) client.cookies.delete(name);
      }
      const ret = await production.send(
        "/callback/twitter?code=x-code&state=" +
          new URL(url).searchParams.get("state"),
      );
      const handoff = new URL(ret.headers.get("location")!);
      const completed = proxy
        ? await client.send(
            handoff.pathname.slice("/auth".length) + handoff.search,
          )
        : ret;
      const result = new URL(completed.headers.get("location")!);
      expect(result.searchParams.get("error")).toBe("x_link_session_required");
      expect(result.searchParams.has("xAttempt")).toBe(false);
      expect(client.db.account).toEqual([]);
      expect(await (await client.send("/get-session")).json()).toBeNull();
    },
  );

  it("isolates codes for two attempts at the same email address", async () => {
    const client = createAuth(email);
    await signInVerified(client.send, email);
    client.cookies.clear();
    const start = async () => {
      const result = await client.callback();
      const attempt = new URL(result.headers.get("location")!).searchParams.get(
        "xAttempt",
      )!;
      const send = await client.send(
        "/email-otp/send-verification-otp",
        { email, type: "sign-in" },
        attempt,
      );
      expect(send.ok).toBe(true);
      return attempt;
    };
    await start();
    client.generateOTP.mockReturnValue("234567");
    const second = await start();
    const response = await client.send(
      "/sign-in/email-otp",
      { email, otp },
      second,
    );
    expect(await response.json()).toMatchObject({ code: "INVALID_OTP" });
    expect(client.db.account).toEqual([]);
  });

  it("only verifies an unverified local account when its link code succeeds", async () => {
    const { callback, cookies, db, send } = createAuth(email);
    await send("/sign-up/email", {
      email,
      name: "Local",
      password: "Strong-test-password",
    });
    cookies.clear();
    const location = new URL((await callback()).headers.get("location")!);
    expect(location.searchParams.get("error")).toBe("x_link_code_required");
    expect(db.user).toMatchObject([{ emailVerified: false }]);
    const attempt = location.searchParams.get("xAttempt")!;
    await send(
      "/email-otp/send-verification-otp",
      { email, type: "sign-in" },
      attempt,
    );
    expect((await send("/sign-in/email-otp", { email, otp }, attempt)).ok).toBe(
      true,
    );
    expect(db.user).toMatchObject([{ emailVerified: true, name: "Local" }]);
    expect(db.account).toMatchObject([
      { providerId: "twitter", accountId: subject },
    ]);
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
      const client = createAuth("other@example.com", clientOrigin, proxy);
      const production = proxy
        ? createAuth("other@example.com", origin, true)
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
    const preview = createAuth(undefined, previewOrigin, true);
    const production = createAuth(undefined, origin, true);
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
