import { createHash } from "node:crypto";
import {
  defineRequestState,
  hasRequestState,
  runWithTransaction,
} from "@better-auth/core/context";
import type {
  BetterAuthOptions,
  BetterAuthPlugin,
  GenericEndpointContext,
} from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getOAuthState,
} from "better-auth/api";
import { expireCookie, setSessionCookie } from "better-auth/cookies";
import { generateRandomString } from "better-auth/crypto";
import { z } from "zod";

/*
 * X sign-in's email proof (ADR 0091), which Sign in with Claude (ADR 0097)
 * and Microsoft share. The wire names (`x_email_required`, `xAttempt`,
 * `xSignUpAttempt`, the `x-sign-up:` rows) predate them and stay, because Web
 * and stored rows use them.
 */
export const CLAUDE_PROVIDER_ID = "claude";
export const MICROSOFT_PROVIDER_ID = "microsoft";
const EMAIL_PROOF_PROVIDER_IDS = [
  "twitter",
  CLAUDE_PROVIDER_ID,
  MICROSOFT_PROVIDER_ID,
] as const;
export type EmailProofProviderId = (typeof EMAIL_PROOF_PROVIDER_IDS)[number];

function isEmailProofProvider(
  value: string | undefined,
): value is EmailProofProviderId {
  return EMAIL_PROOF_PROVIDER_IDS.some((provider) => provider === value);
}

export const X_SIGN_UP_IDENTIFIER_PREFIX = "x-sign-up:";
const X_SIGN_UP_TTL_SECONDS = 10 * 60;
const EMAIL_REQUIRED = "x_email_required";
/** A new Claude account whose address Claude confirmed: terms, then create. */
const CLAUDE_TERMS_REQUIRED = "claude_terms_required";
export const CLAUDE_SIGN_UP_PATH = "/claude/sign-up";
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
const claudeProfileSchema = z.object({
  sub: z.string().min(1).max(255),
  email: z.string().optional(),
});
const microsoftProfileSchema = z.object({
  oid: z.string().min(1),
  email: z.string().optional(),
});
const pendingSignUpSchema = z.object({
  // Rows written before Claude are X's.
  providerId: z.enum(EMAIL_PROOF_PROVIDER_IDS).default("twitter"),
  accountId: z.string(),
  providerHandle: z.string().optional(),
  // The address the provider reported without confirming it. Proving it
  // with the code links an existing account (Claude only).
  email: z.string().optional(),
  name: z.string(),
  image: z.string().optional(),
  // Claude confirmed `email`: the terms step creates the account without a
  // code (`CLAUDE_SIGN_UP_PATH`).
  emailVerified: z.boolean().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
});
type PendingSignUp = z.infer<typeof pendingSignUpSchema>;

const request = defineRequestState<{
  providerHandle?: string;
  pendingSignUp?: PendingSignUp;
  unlinkedClaude?: PendingSignUp;
  linked?: boolean;
}>(() => ({}));

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

async function setRequest(
  patch: Parameters<typeof request.set>[0],
): Promise<void> {
  await request.set({ ...(await request.get()), ...patch });
}

/** Claude's rule: lowercase A to Z only, then compare the whole address. */
export function sameClaudeEmail(
  a: string | undefined,
  b: string | undefined,
): boolean {
  const lower = (value: string) =>
    value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return Boolean(a && b && lower(a) === lower(b));
}

/**
 * Called from Claude's profile mapping, which runs on every callback. Better
 * Auth refuses an unconfirmed address that matches an account before the
 * validation hook runs, so this is where the identity is known for the
 * email-code step that links it.
 */
export async function rememberClaudeProfile(profile: {
  sub?: unknown;
  email?: unknown;
  name: string;
}): Promise<void> {
  if (!(await hasRequestState())) return;
  const parsed = claudeProfileSchema.safeParse(profile);
  if (!parsed.success) return;
  await setRequest({
    unlinkedClaude: {
      providerId: CLAUDE_PROVIDER_ID,
      accountId: parsed.data.sub,
      email: parsed.data.email,
      name: profile.name,
    },
  });
}

function parseIdentity(
  providerId: EmailProofProviderId,
  profile: unknown,
): { accountId: string; providerHandle?: string; email?: string } | null {
  if (providerId === CLAUDE_PROVIDER_ID) {
    const { data } = claudeProfileSchema.safeParse(profile);
    return data ? { accountId: data.sub, email: data.email } : null;
  }
  if (providerId === MICROSOFT_PROVIDER_ID) {
    const { data } = microsoftProfileSchema.safeParse(profile);
    return data ? { accountId: data.oid, email: data.email } : null;
  }
  const { data } = xProfileSchema.safeParse(profile);
  return data
    ? { accountId: data.data.id, providerHandle: `@${data.data.username}` }
    : null;
}

export const validateXUser: NonNullable<
  NonNullable<BetterAuthOptions["user"]>["validateUserInfo"]
> = async ({ user, source }, ctx) => {
  const providerId = source.oauth?.providerId;
  if (!source.oauth || !isEmailProofProvider(providerId)) return;
  if (!ctx.context.socialProviders.some(({ id }) => id === providerId)) {
    return { error: "oauth_provider_not_found" };
  }
  const identity = parseIdentity(providerId, source.oauth.profile);
  if (!identity) return { error: "unable_to_get_user_info" };
  const { accountId, providerHandle, email: reportedEmail } = identity;
  if (providerHandle) await setRequest({ providerHandle });

  const confirmedEmail =
    user.emailVerified === true && z.email().safeParse(user.email).success;
  // Better Auth supplies a synthetic address when X doesn't confirm one.
  // Claude's terms come before any new account exists (ADR 0097). Either
  // way, reject the insert and carry the authenticated profile to the step.
  if (
    source.action === "create-user" &&
    (!confirmedEmail || providerId === CLAUDE_PROVIDER_ID)
  ) {
    await setRequest({
      pendingSignUp: {
        providerId,
        accountId,
        providerHandle,
        email: reportedEmail,
        emailVerified: confirmedEmail,
        name: user.name ?? "",
        image: user.image ?? undefined,
        firstName: optionalText(user.firstName),
        lastName: optionalText(user.lastName),
      },
    });
    return {
      error:
        confirmedEmail && providerId === CLAUDE_PROVIDER_ID
          ? CLAUDE_TERMS_REQUIRED
          : EMAIL_REQUIRED,
    };
  }
  if (source.action !== "link-account") return;

  const state = await getOAuthState();
  if (!state?.link) {
    if (!confirmedEmail) return { error: X_ACCOUNT_EXISTS };
    // Better Auth matched the address with a full lowercase. Claude allows
    // only A to Z, so a match that differs elsewhere links nothing.
    if (providerId === CLAUDE_PROVIDER_ID) {
      const local = user.id
        ? await ctx.context.internalAdapter.findUserById(user.id)
        : null;
      if (!sameClaudeEmail(local?.email, reportedEmail))
        return { error: X_ACCOUNT_EXISTS };
    }
    return;
  }

  // Better Auth checks that the initiating session still exists. The browser
  // completing the direct or proxied callback must also be signed in as its owner.
  const { userId, email } = state.link;
  const adapter = ctx.context.internalAdapter;
  const token = await ctx.getSignedCookie(
    ctx.context.authCookies.sessionToken.name,
    ctx.context.secret,
  );
  const active = token ? await adapter.findSession(token) : null;
  if (
    !("encryptedSessionToken" in state.link) ||
    !state.link.encryptedSessionToken ||
    !active ||
    active.session.userId !== userId ||
    active.session.expiresAt <= new Date() ||
    !active.user.emailVerified ||
    active.user.email !== email
  ) {
    return { error: X_LINK_SESSION_REQUIRED };
  }
  const sameEmail = user.email?.toLowerCase() === email.toLowerCase();
  if (confirmedEmail && sameEmail) return;
  // Better Auth refuses a Microsoft account with another address.
  if (providerId === MICROSOFT_PROVIDER_ID && !sameEmail) return;

  // The verified local address is sufficient when the provider does not confirm
  // it, or when X supplies a different address or none.
  const key = { providerId, accountId };
  const existing = await adapter.findAccountByKey(key);
  if (existing && existing.userId !== userId)
    return { error: "account_already_linked_to_different_user" };
  if (
    !existing &&
    !(await adapter.createAccount({
      ...key,
      userId,
      ...(providerHandle ? { providerHandle } : {}),
    }))
  ) {
    return { error: "unable_to_link_account" };
  }
  await setRequest({ linked: true });
  return { error: ACCOUNT_CONNECTED };
};

function proofCookie(
  ctx: Pick<GenericEndpointContext, "context">,
  providerId: EmailProofProviderId,
) {
  const name = providerId === "twitter" ? "x_sign_up" : `${providerId}_sign_up`;
  const cookie = ctx.context.createAuthCookie(name, {
    maxAge: X_SIGN_UP_TTL_SECONDS,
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

function expiredSignUp(): APIError {
  return new APIError("BAD_REQUEST", { code: "X_SIGN_UP_EXPIRED" });
}

/** The provider whose proof cookie this request carries for `attempt`. */
export function signUpProofProvider(
  ctx: Pick<GenericEndpointContext, "context" | "getCookie">,
  attempt: unknown,
): EmailProofProviderId | undefined {
  return EMAIL_PROOF_PROVIDER_IDS.find((providerId) => {
    const proof = ctx.getCookie(proofCookie(ctx, providerId).name);
    return proof && hashProof(proof) === attempt;
  });
}

export async function readXSignUp(
  ctx: GenericEndpointContext,
  attempt: unknown,
) {
  const providerId = signUpProofProvider(ctx, attempt);
  if (
    !providerId ||
    !ctx.context.socialProviders.some(({ id }) => id === providerId)
  ) {
    throw expiredSignUp();
  }
  const identifier = `${X_SIGN_UP_IDENTIFIER_PREFIX}${attempt}`;
  const row =
    await ctx.context.internalAdapter.findVerificationValue(identifier);
  if (!row || row.expiresAt <= new Date()) throw expiredSignUp();
  const pending = pendingSignUpSchema.parse(JSON.parse(row.value));
  if (pending.providerId !== providerId) throw expiredSignUp();
  return { ...pending, identifier };
}

export async function consumeXSignUp(
  ctx: GenericEndpointContext,
  identifier: string,
) {
  if (
    !(await ctx.context.internalAdapter.consumeVerificationValue(identifier))
  ) {
    throw expiredSignUp();
  }
}

export function expireXSignUpCookie(
  ctx: GenericEndpointContext,
  providerId: EmailProofProviderId,
) {
  expireCookie(ctx, proofCookie(ctx, providerId));
}

/**
 * The terms step's "Create account" for a new Claude identity whose address
 * Claude confirmed. The proof cookie and attempt from the callback name it.
 * With the signed `oauth_query`, the OAuth provider then continues the
 * connector's request (consent next). Web counts the sign-up itself, as the
 * email-code page does.
 */
const claudeSignUp = createAuthEndpoint(
  CLAUDE_SIGN_UP_PATH,
  {
    method: "POST",
    body: z.object({
      xSignUpAttempt: z.string(),
      oauth_query: z.string().optional(),
    }),
  },
  async (ctx) => {
    const pending = await readXSignUp(ctx, ctx.body.xSignUpAttempt);
    const { email } = pending;
    if (
      pending.providerId !== CLAUDE_PROVIDER_ID ||
      !pending.emailVerified ||
      !email
    ) {
      throw expiredSignUp();
    }
    const adapter = ctx.context.internalAdapter;
    const user = await runWithTransaction(ctx.context.adapter, async () => {
      await consumeXSignUp(ctx, pending.identifier);
      if (
        (await adapter.findUserByEmail(email)) ||
        (await adapter.findAccountByKey({
          providerId: CLAUDE_PROVIDER_ID,
          accountId: pending.accountId,
        }))
      ) {
        throw new APIError("CONFLICT", { code: X_ACCOUNT_EXISTS });
      }
      const created = await adapter.createUser(
        {
          email,
          emailVerified: true,
          name: pending.name,
          ...(pending.firstName ? { firstName: pending.firstName } : {}),
          ...(pending.lastName ? { lastName: pending.lastName } : {}),
        },
        { method: "claude-terms" },
      );
      await adapter.createAccount({
        userId: created.id,
        providerId: CLAUDE_PROVIDER_ID,
        accountId: pending.accountId,
      });
      return created;
    });
    const session = await adapter.createSession(user.id);
    await setSessionCookie(ctx, { session, user });
    expireXSignUpCookie(ctx, CLAUDE_PROVIDER_ID);
    return ctx.json({ user });
  },
);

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
    endpoints: { claudeSignUp },
    hooks: {
      before: [
        {
          // Only the scopes each provider's options name: never a caller's,
          // so Claude is never asked for `offline_access`.
          matcher: (ctx) =>
            (ctx.path === "/sign-in/social" || ctx.path === "/link-social") &&
            isEmailProofProvider(ctx.body?.provider),
          handler: createAuthMiddleware(async () => ({
            context: { body: { scopes: [] } },
          })),
        },
      ],
      after: [
        {
          matcher: (ctx) =>
            (ctx.path === "/callback/:id" || ctx.path === proxyCallbackPath) &&
            isEmailProofProvider(ctx.params?.id),
          handler: createAuthMiddleware(async (ctx) => {
            const remembered = await request.get();
            const { linked, unlinkedClaude } = remembered;
            let { pendingSignUp } = remembered;
            if (!pendingSignUp && !linked) {
              // Better Auth rejects a matching unverified local address before
              // the validation hook runs. X gets the explicit-link path; Claude
              // requires that the person signs in to that account once, so the
              // email code proves it and links (ADR 0097).
              const location = ctx.context.responseHeaders?.get("location");
              const destination =
                location && URL.parse(location, ctx.context.baseURL);
              if (
                !destination ||
                destination.searchParams.get("error") !== "account_not_linked"
              ) {
                return;
              }
              // Web's notice for this code already tells the person to sign in
              // and connect Microsoft in Account Settings.
              if (ctx.params?.id === MICROSOFT_PROVIDER_ID) return;
              if (ctx.params?.id !== CLAUDE_PROVIDER_ID || !unlinkedClaude) {
                destination.searchParams.set("error", X_ACCOUNT_EXISTS);
                throw ctx.redirect(destination.href);
              }
              pendingSignUp = unlinkedClaude;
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
            if (!pendingSignUp || !state.errorURL) return;
            const destination = new URL(state.errorURL, ctx.context.baseURL);
            const proof = generateRandomString(32);
            const attempt = hashProof(proof);
            await ctx.context.internalAdapter.createVerificationValue({
              identifier: `${X_SIGN_UP_IDENTIFIER_PREFIX}${attempt}`,
              value: JSON.stringify(pendingSignUp),
              expiresAt: new Date(Date.now() + X_SIGN_UP_TTL_SECONDS * 1000),
            });
            const cookie = proofCookie(ctx, pendingSignUp.providerId);
            ctx.setCookie(cookie.name, proof, cookie.attributes);
            destination.searchParams.set(
              "error",
              pendingSignUp.emailVerified
                ? CLAUDE_TERMS_REQUIRED
                : EMAIL_REQUIRED,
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
  if (data.providerId === CLAUDE_PROVIDER_ID) {
    // Only Claude's `sub` is kept. The tokens served sign-in alone, and the
    // ID token holds the address and name (Linked Identity Terms).
    return { data: { accessToken: null, refreshToken: null, idToken: null } };
  }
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
