import { createHash } from "node:crypto";
import { defineRequestState } from "@better-auth/core/context";
import type {
  BetterAuthOptions,
  BetterAuthPlugin,
  GenericEndpointContext,
} from "better-auth";
import {
  APIError,
  addOAuthServerContext,
  createAuthMiddleware,
  getOAuthState,
} from "better-auth/api";
import { expireCookie } from "better-auth/cookies";
import { generateRandomString } from "better-auth/crypto";
import { z } from "zod";
import { TIME } from "@/config/constants";

export const X_SIGN_UP_IDENTIFIER_PREFIX = "x-sign-up:";
const EMAIL_REQUIRED = "x_email_required";
const LINK_CODE_REQUIRED = "x_link_code_required";
const ACCOUNT_CONNECTED = "x_account_connected";
export const X_ACCOUNT_EXISTS = "x_account_exists";
const X_LINK_SESSION_REQUIRED = "x_link_session_required";
const proxyCallbackPath = "/callback/:id/oauth-proxy";

const xProfileSchema = z.object({
  data: z.object({
    id: z.string().regex(/^\d+$/),
    username: z.string().regex(/^[A-Za-z0-9_]{1,15}$/),
  }),
});
const pendingSignUpSchema = z.object({
  accountId: z.string(),
  providerHandle: z.string(),
  name: z.string(),
  image: z.string().optional(),
});
type PendingSignUp = z.infer<typeof pendingSignUpSchema>;

const pendingLinkSchema = pendingSignUpSchema
  .pick({ accountId: true, providerHandle: true })
  .extend({
    userId: z.string(),
    email: z.email(),
    sessionId: z.string().nullable(),
  });
type PendingLink = z.infer<typeof pendingLinkSchema>;

function emailHint(email: string) {
  const [name, domain] = email.split("@");
  return `${name?.[0]}…@${domain?.[0]}…`;
}

async function liveSession(ctx: GenericEndpointContext) {
  const token = await ctx.getSignedCookie(
    ctx.context.authCookies.sessionToken.name,
    ctx.context.secret,
  );
  const active = token
    ? await ctx.context.internalAdapter.findSession(token)
    : null;
  return active && active.session.expiresAt > new Date() ? active : null;
}

const request = defineRequestState<{
  providerHandle?: string;
  pendingSignUp?: PendingSignUp;
  pendingLink?: PendingLink;
  linked?: boolean;
}>(() => ({}));

export const validateXUser: NonNullable<
  NonNullable<BetterAuthOptions["user"]>["validateUserInfo"]
> = async ({ user, source }, ctx) => {
  if (source.oauth?.providerId !== "twitter") return;
  if (!ctx.context.socialProviders.some(({ id }) => id === "twitter")) {
    return { error: "oauth_provider_not_found" };
  }
  const { data: profile } = xProfileSchema.safeParse(source.oauth.profile);
  if (!profile) return { error: "unable_to_get_user_info" };
  const { id: accountId, username } = profile.data;
  const providerHandle = `@${username}`;
  await request.set({ providerHandle });

  const confirmedEmail =
    user.emailVerified === true && z.email().safeParse(user.email).success;
  if (source.action === "create-user" && !confirmedEmail) {
    // Better Auth supplies a synthetic address when X doesn't confirm one.
    // Reject the insert and carry the authenticated profile to the email step.
    await request.set({
      pendingSignUp: {
        accountId,
        providerHandle,
        name: user.name ?? "",
        image: user.image ?? undefined,
      },
    });
    return { error: EMAIL_REQUIRED };
  }
  if (source.action === "sign-in" && confirmedEmail && user.email) {
    const target = await ctx.context.internalAdapter.findUserByEmail(
      user.email,
    );
    if (target && target.user.id !== user.id)
      return { error: "account_already_linked_to_different_user" };
  }
  if (source.action !== "link-account") return;

  const state = await getOAuthState();
  if (!state?.link) {
    if (!confirmedEmail || !user.email || !user.id)
      return { error: X_ACCOUNT_EXISTS };
    const proof = ctx.getCookie(proofCookie(ctx).name);
    const active = await liveSession(ctx);
    if (
      !proof ||
      hashProof(proof) !== state?.serverContext?.xBrowser ||
      (active?.session.id ?? null) !== state.serverContext.xSession ||
      (active && active.user.id !== user.id)
    )
      return { error: X_LINK_SESSION_REQUIRED };
    await request.set({
      pendingLink: {
        accountId,
        providerHandle,
        email: user.email.toLowerCase(),
        userId: user.id,
        sessionId: active?.session.id ?? null,
      },
    });
    return { error: LINK_CODE_REQUIRED };
  }

  // Better Auth checks that the initiating session still exists. The browser
  // completing the direct or proxied callback must also be signed in as its owner.
  const { userId, email } = state.link;
  const adapter = ctx.context.internalAdapter;
  const active = await liveSession(ctx);
  if (
    !("encryptedSessionToken" in state.link) ||
    !state.link.encryptedSessionToken ||
    !active ||
    active.session.userId !== userId ||
    !active.user.emailVerified ||
    active.user.email !== email
  ) {
    return { error: X_LINK_SESSION_REQUIRED };
  }
  if (confirmedEmail && user.email?.toLowerCase() === email.toLowerCase())
    return;

  // The verified local address is sufficient when X supplies a different
  // address or no address at all.
  const key = { providerId: "twitter", accountId };
  const existing = await adapter.findAccountByKey(key);
  if (existing && existing.userId !== userId)
    return { error: "account_already_linked_to_different_user" };
  if (
    !existing &&
    !(await adapter.createAccount({ ...key, userId, providerHandle }))
  ) {
    return { error: "unable_to_link_account" };
  }
  await request.set({ linked: true });
  return { error: ACCOUNT_CONNECTED };
};

function proofCookie(ctx: GenericEndpointContext) {
  const cookie = ctx.context.createAuthCookie("x_sign_up", {
    maxAge: TIME.EMAIL_CODE_EXPIRES,
    domain: undefined,
  });
  // Only the Core callback host may set the pending sign-up cookie.
  return {
    ...cookie,
    name: cookie.name.replace(/^__Secure-/, "__Host-"),
  };
}

function hashProof(proof: string): string {
  return createHash("sha256").update(proof).digest("hex");
}

export function expiredXAttempt(): APIError {
  return new APIError("BAD_REQUEST", { code: "X_SIGN_UP_EXPIRED" });
}

async function readPending<T>(
  ctx: GenericEndpointContext,
  attempt: unknown,
  namespace: string,
  schema: z.ZodType<T>,
) {
  const proof = ctx.getCookie(proofCookie(ctx).name);
  if (
    !proof ||
    hashProof(proof) !== attempt ||
    !ctx.context.socialProviders.some(({ id }) => id === "twitter")
  ) {
    throw expiredXAttempt();
  }
  const identifier = `${X_SIGN_UP_IDENTIFIER_PREFIX}${namespace}${attempt}`;
  const row =
    await ctx.context.internalAdapter.findVerificationValue(identifier);
  if (!row || row.expiresAt <= new Date()) throw expiredXAttempt();
  return { ...schema.parse(JSON.parse(row.value)), identifier };
}

export function readXSignUp(ctx: GenericEndpointContext, attempt: unknown) {
  return readPending(ctx, attempt, "", pendingSignUpSchema);
}

export async function readXLink(ctx: GenericEndpointContext, attempt: unknown) {
  const link = await readPending(ctx, attempt, "link:", pendingLinkSchema);
  const email = ctx.body?.email;
  if (
    typeof email !== "string" ||
    (email !== emailHint(link.email) && email.toLowerCase() !== link.email)
  )
    throw expiredXAttempt();
  const active = await liveSession(ctx);
  if (
    (active?.session.id ?? null) !== link.sessionId ||
    (active && active.user.id !== link.userId)
  )
    throw expiredXAttempt();
  return link;
}

export async function consumeXSignUp(
  adapter: GenericEndpointContext["context"]["internalAdapter"],
  identifier: string,
) {
  if (!(await adapter.consumeVerificationValue(identifier))) {
    throw expiredXAttempt();
  }
}

export function expireXSignUpCookie(ctx: GenericEndpointContext) {
  expireCookie(ctx, proofCookie(ctx));
}

export function xIdentity() {
  return {
    id: "x-identity",
    schema: {
      account: {
        fields: {
          providerHandle: {
            type: "string",
            required: false,
            input: false,
            returned: false,
          },
        },
      },
    },
    init: () => ({
      options: {
        databaseHooks: {
          account: {
            create: { before: storeXAccountIdentity },
            update: { before: storeXAccountIdentity },
          },
        },
      },
    }),
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            (ctx.path === "/sign-in/social" || ctx.path === "/link-social") &&
            ctx.body?.provider === "twitter",
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.path === "/sign-in/social") {
              const proof = generateRandomString(32);
              const cookie = proofCookie(ctx);
              ctx.setCookie(cookie.name, proof, cookie.attributes);
              await addOAuthServerContext({
                xBrowser: hashProof(proof),
                xSession: (await liveSession(ctx))?.session.id ?? null,
              });
            }
            return { context: { body: { scopes: [] } } };
          }),
        },
        {
          matcher: (ctx) =>
            (ctx.path === "/callback/:id" || ctx.path === proxyCallbackPath) &&
            ctx.params?.id === "twitter",
          handler: createAuthMiddleware(async (ctx) => {
            // Let the X validation gate offer proof to an unverified local address too.
            // Only this callback's options change. The gate refuses every implicit link.
            if (ctx.context.options.user?.validateUserInfo !== validateXUser)
              throw expiredXAttempt();
            return {
              context: {
                context: {
                  options: {
                    account: {
                      accountLinking: { requireLocalEmailVerified: false },
                    },
                  },
                },
              },
            };
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) =>
            (ctx.path === "/callback/:id" || ctx.path === proxyCallbackPath) &&
            ctx.params?.id === "twitter",
          handler: createAuthMiddleware(async (ctx) => {
            const { pendingSignUp, pendingLink, linked } = await request.get();
            if (!pendingSignUp && !pendingLink && !linked) {
              // Better Auth rejects a matching unverified local address before
              // the validation hook runs. Give it the same explicit-link path.
              const location = ctx.context.responseHeaders?.get("location");
              const destination =
                location && URL.parse(location, ctx.context.baseURL);
              if (
                destination &&
                destination.searchParams.get("error") === "account_not_linked"
              ) {
                destination.searchParams.set("error", X_ACCOUNT_EXISTS);
                throw ctx.redirect(destination.href);
              }
              return;
            }
            const state = await getOAuthState();
            if (!state) return;
            if (linked) {
              const callback = new URL(state.callbackURL, ctx.context.baseURL);
              const destination =
                ctx.path === proxyCallbackPath
                  ? (callback.searchParams.get("callbackURL") ?? callback.href)
                  : callback.href;
              throw ctx.redirect(destination);
            }
            const pending = pendingLink ?? pendingSignUp;
            if (!pending || !state.errorURL) return;
            const destination = new URL(state.errorURL, ctx.context.baseURL);
            const proof = generateRandomString(32);
            const attempt = hashProof(proof);
            await ctx.context.internalAdapter.createVerificationValue({
              identifier: `${X_SIGN_UP_IDENTIFIER_PREFIX}${pendingLink ? "link:" : ""}${attempt}`,
              value: JSON.stringify(pending),
              expiresAt: new Date(Date.now() + TIME.EMAIL_CODE_EXPIRES * 1000),
            });
            const cookie = proofCookie(ctx);
            ctx.setCookie(cookie.name, proof, cookie.attributes);
            destination.searchParams.set(
              "error",
              pendingLink ? LINK_CODE_REQUIRED : EMAIL_REQUIRED,
            );
            if (pendingLink)
              destination.searchParams.set(
                "xEmailHint",
                emailHint(pendingLink.email),
              );
            destination.searchParams.set("xAttempt", attempt);
            throw ctx.redirect(destination.href);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

async function storeXAccountIdentity(data: {
  providerId?: string | undefined;
}) {
  if (data.providerId !== "twitter") return;
  const { providerHandle } = await request.get();
  // The token already served its only purpose at the identity endpoint.
  return {
    data: {
      ...(providerHandle ? { providerHandle } : {}),
      accessToken: null,
      refreshToken: null,
    },
  };
}
