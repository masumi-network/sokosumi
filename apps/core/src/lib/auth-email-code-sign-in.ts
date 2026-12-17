import { runWithTransaction } from "@better-auth/core/context";
import {
  EMAIL_CODE_SIGN_IN_CREATED_ACCOUNT,
  EMAIL_CODE_SIGN_IN_METHODS_REMOVED,
} from "@sokosumi/utils";
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
} from "better-auth/api";

import type { emailOTP } from "better-auth/plugins/email-otp";

import { resolveSignUpNameBody } from "./auth-user-name";
import {
  CLAUDE_PROVIDER_ID,
  consumeXSignUp,
  type EmailProofProviderId,
  expireXSignUpCookie,
  readXSignUp,
  sameClaudeEmail,
  signUpProofProvider,
  X_ACCOUNT_EXISTS,
} from "./auth-x-identity";

const EMAIL_CODE_SIGN_IN_PATH = "/sign-in/email-otp";
export const EMAIL_CODE_SEND_PATH = "/email-otp/send-verification-otp";

// Hands the before hook's finding to the after hook. A context key the request
// body cannot set.
const REMOVES_SIGN_IN_METHODS = "emailCodeSignInRemovesSignInMethods";

/** A password sign-up for an address that already has an account. */
function userAlreadyExists(): APIError {
  return new APIError("UNPROCESSABLE_ENTITY", {
    code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
    message: "User already exists. Use another email.",
  });
}

function isEmailCodeSignIn(ctx: { path?: string }): boolean {
  return ctx.path === EMAIL_CODE_SIGN_IN_PATH;
}

/**
 * For `lastLoginMethod`: a password sign-up is remembered as `email`, like a
 * password sign-in, though it went through the email code. Sign-in then opens
 * on the password.
 */
export function resolveEmailCodeSignUpLoginMethod(ctx: {
  path?: string;
  body?: { password?: unknown; xSignUpAttempt?: unknown };
  getCookie?: GenericEndpointContext["getCookie"];
  context?: GenericEndpointContext["context"];
}): "email" | EmailProofProviderId | null {
  if (!isEmailCodeSignIn(ctx)) return null;
  const attempt = ctx.body?.xSignUpAttempt;
  if (typeof attempt === "string") {
    // The proof cookie names the provider; the row is gone by now.
    const { getCookie, context } = ctx;
    return getCookie &&
      context &&
      signUpProofProvider({ getCookie, context }, attempt) ===
        CLAUDE_PROVIDER_ID
      ? CLAUDE_PROVIDER_ID
      : "twitter";
  }
  return typeof ctx.body?.password === "string" ? "email" : null;
}

/**
 * Three things around Better Auth's email code sign-in.
 *
 * Codes only sign people in. A send for any other purpose is refused, and
 * `disabledPaths` in `auth.ts` closes the endpoints that would spend one:
 * password resets and email verification keep their links.
 *
 * Password sign-up goes through it. The sign-up page sends the password with
 * the code, so the account is created with its address proven and the
 * password is added once the code is accepted. Plain `/sign-up/email` is
 * closed (`disabledPaths` in `auth.ts`): it created accounts whose address
 * nobody had proven. Every sign-up rule lives here and runs before the code
 * is spent, so a refused sign-up leaves the code to sign in with.
 *
 * A code sign-in to an account whose address is unproven deletes its password
 * and provider links (Better Auth's `revokeUnprovenAccountAccess`). That stays,
 * it protects against pre-hijacked accounts, but the response now says so.
 */
export function emailCodeSignIn(emailCode: ReturnType<typeof emailOTP>) {
  const signInEmailOTP = emailCode.endpoints.signInEmailOTP;
  return {
    ...emailCode,
    endpoints: {
      ...emailCode.endpoints,
      signInEmailOTP: createAuthEndpoint(
        signInEmailOTP.path,
        signInEmailOTP.options,
        async (ctx) => {
          const xSignUp =
            ctx.body.xSignUpAttempt === undefined
              ? undefined
              : await readXSignUp(ctx, ctx.body.xSignUpAttempt);
          // A new account is the user Better Auth inserted in this request and
          // then signed in. An address checked as free can still gain an
          // account before the endpoint runs; that sign-in is no creation.
          const adapter = ctx.context.internalAdapter;
          let createdUserId: string | undefined;
          const tracking: typeof adapter = {
            ...adapter,
            // Generic in Better Auth; the wrapper only passes through.
            createUser: (async (
              ...args: Parameters<typeof adapter.createUser>
            ) => {
              const user = await adapter.createUser(...args);
              createdUserId = user?.id;
              return user;
            }) as typeof adapter.createUser,
          };
          const withCreated = <T extends { user: { id: string } }>(
            response: T,
          ) =>
            response.user.id === createdUserId
              ? { ...response, [EMAIL_CODE_SIGN_IN_CREATED_ACCOUNT]: true }
              : response;
          if (!xSignUp && typeof ctx.body.password !== "string") {
            ctx.context.internalAdapter = tracking;
            try {
              const result = await signInEmailOTP({
                ...ctx,
                asResponse: false,
                returnHeaders: true,
              });
              ctx.responseHeaders = result.headers;
              return ctx.json(withCreated(result.response));
            } finally {
              ctx.context.internalAdapter = adapter;
            }
          }

          // Hash before writes. The existing endpoint still owns OTP validation
          // and atomic consumption; successful signup and its credential commit together.
          const password = xSignUp
            ? undefined
            : await ctx.context.password.hash(ctx.body.password);
          const existingAccount = () =>
            xSignUp
              ? new APIError("CONFLICT", { code: X_ACCOUNT_EXISTS })
              : userAlreadyExists();
          const internalAdapter = tracking;
          try {
            const result = await runWithTransaction(
              ctx.context.adapter,
              async () => {
                ctx.context.internalAdapter = {
                  ...internalAdapter,
                  // The endpoint looks up the address again after consuming the code.
                  // Refuse a signup collision instead of silently signing in without a password.
                  findUserByEmail: async (...args) => {
                    const found = await internalAdapter.findUserByEmail(
                      ...args,
                    );
                    // Proving the address Claude reported is signing in to
                    // its account once, which links Claude to it (ADR 0097).
                    if (
                      found &&
                      !(
                        xSignUp?.providerId === CLAUDE_PROVIDER_ID &&
                        sameClaudeEmail(found.user.email, xSignUp.email)
                      )
                    ) {
                      throw existingAccount();
                    }
                    return found;
                  },
                };
                const response = await signInEmailOTP({
                  ...ctx,
                  body: xSignUp
                    ? { ...ctx.body, name: xSignUp.name, image: xSignUp.image }
                    : ctx.body,
                  asResponse: false,
                  returnHeaders: true,
                }).catch((error: unknown) => {
                  // Failed OTP attempts must commit their attempt counter. All later
                  // failures roll back user/session creation and restore the code.
                  if (
                    error instanceof APIError &&
                    [
                      "INVALID_OTP",
                      "OTP_EXPIRED",
                      "TOO_MANY_ATTEMPTS",
                    ].includes(error.body?.code ?? "")
                  ) {
                    return { error };
                  }
                  throw error;
                });
                if ("error" in response) return response;
                const userId = response.response.user.id;
                if (xSignUp) {
                  await consumeXSignUp(ctx, xSignUp.identifier);
                  if (
                    await internalAdapter.findAccountByKey({
                      providerId: xSignUp.providerId,
                      accountId: xSignUp.accountId,
                    })
                  ) {
                    throw existingAccount();
                  }
                }
                const account = xSignUp
                  ? await internalAdapter.createAccount({
                      userId,
                      providerId: xSignUp.providerId,
                      accountId: xSignUp.accountId,
                      ...(xSignUp.providerHandle
                        ? { providerHandle: xSignUp.providerHandle }
                        : {}),
                    })
                  : await internalAdapter.linkAccount({
                      userId,
                      providerId: "credential",
                      accountId: userId,
                      password,
                    });
                if (!account)
                  throw new APIError("INTERNAL_SERVER_ERROR", {
                    message: "Failed to link the sign-up account",
                  });
                return response;
              },
            );
            if ("error" in result) throw result.error;
            // Publish cookies only after the credential has committed.
            ctx.responseHeaders = result.headers;
            if (xSignUp) expireXSignUpCookie(ctx, xSignUp.providerId);
            return ctx.json(withCreated(result.response));
          } catch (error) {
            ctx.context.newSession = null;
            throw error;
          } finally {
            ctx.context.internalAdapter = adapter;
          }
        },
      ),
    },
    id: "email-code-sign-in",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === EMAIL_CODE_SEND_PATH,
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.body?.type !== "sign-in") {
              throw new APIError("BAD_REQUEST", {
                message: "Email codes only sign in",
              });
            }
            if (!emailCode.options?.disableSignUp) {
              // Better Auth sends to the same normalized address whether or
              // not it finds an account when code sign-up is enabled.
              return {
                context: {
                  context: {
                    internalAdapter: {
                      findUserByEmail: async () => null,
                    },
                  },
                },
              };
            }
          }),
        },
        {
          matcher: isEmailCodeSignIn,
          handler: createAuthMiddleware(async (ctx) => {
            const password: unknown = ctx.body?.password;
            // Refused in this order: terms, names, password, then an address
            // that has an account.
            if (password !== undefined && !ctx.body?.termsAccepted) {
              throw new APIError("BAD_REQUEST", { code: "TERMS_NOT_ACCEPTED" });
            }
            // A password sign-up needs both names. A code alone may send none,
            // and a new address then gets a nameless account that setup
            // names; the sign-in page sends new addresses to sign-up instead.
            const body =
              password !== undefined ||
              ctx.body?.firstName !== undefined ||
              ctx.body?.lastName !== undefined
                ? resolveSignUpNameBody(ctx.body)
                : ctx.body;
            const email =
              typeof ctx.body?.email === "string"
                ? ctx.body.email.toLowerCase()
                : "";
            const found = await ctx.context.internalAdapter.findUserByEmail(
              email,
              { includeAccounts: true },
            );

            if (password !== undefined) {
              const { minPasswordLength, maxPasswordLength } =
                ctx.context.password.config;
              if (
                typeof password !== "string" ||
                password.length < minPasswordLength
              ) {
                throw new APIError("BAD_REQUEST", {
                  code: "PASSWORD_TOO_SHORT",
                  message: "Password too short",
                });
              }
              if (password.length > maxPasswordLength) {
                throw new APIError("BAD_REQUEST", {
                  code: "PASSWORD_TOO_LONG",
                  message: "Password too long",
                });
              }
              if (found) throw userAlreadyExists();
              return { context: { body } };
            }

            return {
              context: {
                body,
                [REMOVES_SIGN_IN_METHODS]: Boolean(
                  found &&
                    !found.user.emailVerified &&
                    found.accounts.length > 0,
                ),
              },
            };
          }),
        },
      ],
      after: [
        ...emailCode.hooks.after,
        {
          matcher: isEmailCodeSignIn,
          handler: createAuthMiddleware(async (ctx) => {
            const newSession = ctx.context.newSession;
            const returned = ctx.context.returned;
            // The endpoint or an earlier after hook refused the sign-in.
            if (
              !newSession ||
              returned instanceof APIError ||
              typeof returned !== "object" ||
              returned === null
            ) {
              return;
            }

            if (
              REMOVES_SIGN_IN_METHODS in ctx &&
              ctx[REMOVES_SIGN_IN_METHODS] === true
            ) {
              return ctx.json({
                ...returned,
                [EMAIL_CODE_SIGN_IN_METHODS_REMOVED]: true,
              });
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
