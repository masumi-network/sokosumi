import { AsyncLocalStorage } from "node:async_hooks";
import { API_KEY_ERROR_CODES, apiKey } from "@better-auth/api-key";
import { i18n } from "@better-auth/i18n";
import { oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { prismaAdapter } from "@better-auth/prisma-adapter";
import { stripe } from "@better-auth/stripe";
import * as Sentry from "@sentry/node";
import { MemberRole, type Prisma } from "@sokosumi/database";
import {
  ENTERPRISE_SUBSCRIPTION_EXCLUSIVITY_MESSAGE,
  hasConsumableEnterpriseContract,
  resolvePurchasedSeats,
} from "@sokosumi/database/helpers";
import {
  memberRepository,
  subscriptionRepository,
} from "@sokosumi/database/repositories";
import { authTranslations } from "@sokosumi/masumi/auth";
import {
  betterAuthUserAdditionalFields,
  CORE_API_ERROR_KINDS,
  getEmailLocale,
  OAUTH_PROVIDER_SCOPES,
  OAUTH_SCOPE_CMO_MCP,
  OAUTH_SCOPE_MCP,
  resolveBetterAuthCookieName,
  resolveBetterAuthCookiePrefix,
} from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import type { DBAdapter } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import {
  admin,
  emailOTP,
  genericOAuth,
  jwt,
  lastLoginMethod,
  oAuthProxy,
  openAPI,
} from "better-auth/plugins";
import { z } from "zod";
import { stripeClient, stripe as stripeSdk } from "@/clients/stripe.client";
import { LIMITS, TIME } from "@/config/constants";
import {
  getBetterAuthProductionUrl,
  getBetterAuthPublicBaseUrl,
  getEnv,
  getWebAppBaseUrl,
  isProductionEnvironment,
} from "@/config/env";
import { sendEmailInBackground } from "@/helpers/background-email";
import { deliverOrganizationCalendarInvalidationsNow } from "@/helpers/calendar-invalidation";
import {
  evaluateUserDeletion,
  throwIfUserDeletionBlocked,
} from "@/helpers/deletion-evaluate";
import {
  applyDesignMdMetadataGuardToUserCreate,
  applyDesignMdMetadataGuardToUserUpdate,
} from "@/helpers/design-md-metadata-auth";
import { deleteStripeCustomerBestEffort } from "@/helpers/stripe-customer-delete";
import { prepareTasksForUserDeletion } from "@/helpers/user-deletion-tasks";
import { canUserUsePreprod } from "@/helpers/user-workspaces";
import {
  cmoMcpOAuthResources,
  cmoMcpResourceIdentifiers,
} from "@/lib/cmo-mcp/resource";
import { cmoEmailFrom } from "@/lib/cuso-email/config";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { runAsBackgroundWork } from "@/lib/evlog";
import { networksThatAreOn } from "@/lib/network";
import {
  mcpOAuthResource,
  mcpResourceIdentifier,
} from "@/lib/sokosumi-mcp/resource";
import { handleStripeAuthWebhookOnEvent } from "@/lib/stripe-auth-webhook-on-event";
import { resolveActiveOrganizationIdForSession } from "@/services/preferred-workspace.service";
import { disconnectLeaverSokoBotIntegrationsBestEffort } from "@/services/soko-bot-integration-leaver.service";
import { reconcileActiveStripeBackedSubscription } from "@/services/stripe-backed-subscription.service";
import {
  handleUserUpdateStripeEmailSync,
  prepareStripeEmailSyncForUserUpdate,
} from "@/services/stripe-user-email.service";
import { getBetterAuthSubscriptionPlans } from "@/services/subscription-catalog.service";
import { webhookService } from "@/services/webhook.service";
import { createAuthCaptchaPlugin } from "./auth-captcha.js";
import { claudeIdpHint } from "./auth-claude-idp-hint";
import {
  emailCodeSignIn,
  resolveEmailCodeSignUpLoginMethod,
} from "./auth-email-code-sign-in";
import { afterAuthRequest } from "./auth-new-session";
import {
  acceptCmoPreviewCallback,
  applyOAuthClientPolicy,
  clientRegistrationOptions,
  ensureCmoCliOAuthClient,
  jwtKeyStoreOptions,
  narrowRegisteredOAuthClientScopes,
  oauthRefreshTokenOptions,
  requireLoopbackConsent,
  revokeUserOAuthTokens,
  signsInToCmo,
} from "./auth-oauth-provider";
import { refuseOAuthProxyCompletionOutsidePreview } from "./auth-oauth-proxy";
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_PREFIX,
} from "./auth-oauth-token-prefixes";
import { createAuthOrganizationPlugin } from "./auth-organization";
import {
  cancelPendingEmailChange,
  pendingEmailChange,
} from "./auth-pending-email-change";
import { createAuthRateLimitStorage } from "./auth-rate-limit";
import { recordSignUpContext } from "./auth-sign-up-context";
import {
  oauthSignUpOptions,
  recordSignUpConversion,
} from "./auth-sign-up-conversion";
import { signUpEmailStatus } from "./auth-sign-up-email-status";
import {
  accountOptions,
  getClaudeProviderConfig,
  isTrustedSocialProviderId,
  socialProviderOptions,
} from "./auth-social-providers";
import {
  validateUpdatedUserName,
  validateUserNameLength,
} from "./auth-user-name";
import {
  CLAUDE_SIGN_UP_PATH,
  validateXUser,
  xIdentity,
} from "./auth-x-identity";
import {
  betterAuthLogger,
  captureBetterAuthOAuthErrorURL,
} from "./evlog-library-logs";
import { isPreprodOn, NETWORKS } from "./network";
import {
  networkFromUserApiKeyPrefix,
  USER_API_KEY_PREFIXES,
} from "./user-api-key";
import { anchorVerificationCallbackToWebApp } from "./verification-email-callback";

const ORGANIZATION_ENTERPRISE_CONTRACT_EXCLUSIVE =
  "ORGANIZATION_ENTERPRISE_CONTRACT_EXCLUSIVE";
const ORGANIZATION_SEATS_CHANGE_NOT_ALLOWED =
  "ORGANIZATION_SEATS_CHANGE_NOT_ALLOWED";
const EMAIL_CODE_EXPIRES_IN_SECONDS = 10 * 60;

const env = getEnv();
const apiKeyNetwork = z.enum(NETWORKS).optional();
const apiKeyListBody = z.looseObject({
  apiKeys: z.array(z.looseObject({ prefix: z.string().nullable() })),
});
const createdUserApiKey = z.looseObject({
  id: z.string(),
  configId: z.literal("default"),
  rateLimitEnabled: z.literal(false),
});
const webAppBaseUrl = getWebAppBaseUrl();
const betterAuthBaseUrl = getBetterAuthPublicBaseUrl();
const mcpResource = mcpResourceIdentifier(betterAuthBaseUrl);
const cmoMcpResources = cmoMcpResourceIdentifiers(betterAuthBaseUrl);
const claudeProviderConfig = getClaudeProviderConfig(env);
const betterAuthCookiePrefixParams = {
  network: env.NETWORK,
  vercelEnv: env.VERCEL_ENV,
  vercelGitCommitRef: env.VERCEL_GIT_COMMIT_REF,
};
const betterAuthCookiePrefix = resolveBetterAuthCookiePrefix(
  betterAuthCookiePrefixParams,
);

type StripeBackedLocalSubscription = NonNullable<
  Parameters<typeof reconcileActiveStripeBackedSubscription>[0]
>;

// Best-effort on purpose. The plugin logs and drops an error from this hook,
// so it never reaches Stripe, and moving it to onEvent would not help: a
// Stripe retry replays the plugin's update handler, which rewrites status,
// seats and periods from the event payload with no staleness check, so a
// retried older event can overwrite a newer state. A lost reconciliation is
// repaired by the next update event for the subscription, which can be the
// renewal a full billing period later; Sentry is the signal until then.
async function reconcileAfterSubscriptionUpdate({
  event,
  subscription,
}: {
  event: {
    id: string;
    type: string;
  };
  subscription: StripeBackedLocalSubscription;
}): Promise<void> {
  try {
    await reconcileActiveStripeBackedSubscription(subscription);
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        stripeEventType: event.type,
        stripeSubscriptionId: subscription.stripeSubscriptionId,
      },
      extra: {
        eventId: event.id,
        localSubscriptionId: subscription.id,
        referenceId: subscription.referenceId,
      },
    });
  }
}

/** A deleted account's connections, for their calendar change triggers. */
type CalendarConnectionSnapshot = {
  provider: string;
  composioAccountId: string;
};

const SIGN_OUT_EVERYWHERE_PATHS = new Set([
  "/revoke-sessions",
  "/revoke-other-sessions",
]);

/** Awaits every write, so one failure stops none of the others, then throws. */
async function settleAll(writes: Promise<unknown>[]): Promise<void> {
  for (const result of await Promise.allSettled(writes)) {
    if (result.status === "rejected") throw result.reason;
  }
}

/** Ends what a session could have set up elsewhere: app tokens, email change. */
async function endAppAccess(
  adapter: Pick<DBAdapter, "deleteMany" | "updateMany">,
  userId: string,
) {
  await settleAll([
    revokeUserOAuthTokens(adapter, userId),
    import("@/lib/cmo-mcp/auth").then(({ revokeUserCmoAgentTokens }) =>
      revokeUserCmoAgentTokens(userId),
    ),
    cancelPendingEmailChange(adapter, userId),
  ]);
}

/**
 * Also ends the credentials that outlive a session (ADR 0099). API keys are
 * turned off, not deleted, so their owner can turn them on again.
 */
async function endAllAccess(
  adapter: Pick<DBAdapter, "deleteMany" | "updateMany">,
  userId: string,
) {
  await settleAll([
    endAppAccess(adapter, userId),
    prisma.apikey.updateMany({
      where: { referenceId: userId, configId: "default" },
      data: { enabled: false },
    }),
    adapter.deleteMany({
      model: "passkey",
      where: [{ field: "userId", value: userId }],
    }),
  ]);
}

// Better Auth exposes its transaction adapter to hooks, but these workspace
// reads need Prisma models outside Better Auth's schema. Keep its actual
// interactive transaction client for the lifetime of the adapter callback.
const authTransaction = new AsyncLocalStorage<Prisma.TransactionClient>();
const authPrisma = new Proxy(prisma, {
  get(client, key) {
    if (key !== "$transaction") return Reflect.get(client, key);
    return <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) =>
      client.$transaction((tx) => authTransaction.run(tx, run, tx));
  },
});

export const auth = betterAuth({
  appName: "Sokosumi",
  logger: betterAuthLogger,
  advanced: {
    database: {
      generateId: "uuid",
      joins: true,
    },
    cookiePrefix: betterAuthCookiePrefix,
    ...(env.BETTER_AUTH_COOKIE_DOMAIN
      ? {
          crossSubDomainCookies: {
            enabled: true,
            domain: env.BETTER_AUTH_COOKIE_DOMAIN,
          },
        }
      : {}),
    ipAddress: {
      ipAddressHeaders: ["x-vercel-forwarded-for", "x-forwarded-for"],
    },
  },
  session: {
    cookieCache: {
      enabled: true,
      maxAge: env.BETTER_AUTH_SESSION_COOKIE_CACHE_MAX_AGE,
    },
    storeSessionInDatabase: true,
    // Better Auth defaults this to 24 hours, which lets a day-old session
    // register a passkey and so mint a new permanent login factor.
    freshAge: TIME.SESSION_FRESH_AGE,
  },
  database: prismaAdapter(authPrisma, {
    provider: "postgresql",
    transaction: true,
  }),
  socialProviders: socialProviderOptions,
  account: accountOptions,
  databaseHooks: {
    account: {
      create: {
        after: async (account, _ctx) => {
          if (isTrustedSocialProviderId(account.providerId)) {
            await prisma.user.updateMany({
              where: { id: account.userId, emailVerified: false },
              data: { emailVerified: true },
            });
          }

          waitUntil(
            webhookService.callAccountCreated(
              account.userId,
              account.providerId,
            ),
          );
        },
      },
    },
    session: {
      create: {
        before: async (session, _ctx) => {
          try {
            const activeOrganizationId =
              await resolveActiveOrganizationIdForSession(
                session.userId,
                authTransaction.getStore() ?? prisma,
              );

            return {
              data: {
                ...session,
                activeOrganizationId,
              },
            };
          } catch (error) {
            Sentry.captureException(error, {
              tags: {
                context: "session_create_preferred_organization",
              },
              extra: {
                userId: session.userId,
              },
            });
            return { data: session };
          }
        },
      },
    },
    user: {
      create: {
        before: async (user, _ctx) => {
          validateUserNameLength(user.firstName, user.lastName);
          const withName = {
            ...user,
            name: user.name?.trim() ?? "",
          };
          return {
            data: applyDesignMdMetadataGuardToUserCreate(withName),
          };
        },
        after: async (user, ctx) => {
          // Awaited: the OAuth provider's after hook in this same request
          // takes the sign-up's redirect through Web.
          await recordSignUpConversion(user.id, ctx).catch((error) => {
            Sentry.captureException(error, {
              tags: { context: "sign_up_conversion" },
              extra: { userId: user.id },
            });
          });
          // Awaited: it reads this request's OAuth state.
          await recordSignUpContext(user.id);
          waitUntil(
            stripeClient
              .createUserCustomer({
                email: user.email,
                name: user.name,
                userId: user.id,
              })
              .catch((error) => {
                Sentry.captureException(error, {
                  tags: {
                    context: "stripe_user_customer_creation",
                  },
                  extra: {
                    userId: user.id,
                  },
                });
              }),
          );
          waitUntil(
            runAsBackgroundWork(() =>
              webhookService.callUserWebhook("userCreated", user),
            ),
          );
        },
      },
      update: {
        before: async (data, ctx) => {
          await prepareStripeEmailSyncForUserUpdate(data, ctx, prisma);
          const guarded = await applyDesignMdMetadataGuardToUserUpdate(
            data,
            ctx,
          );
          return { data: guarded };
        },
        after: async (user, _ctx) => {
          waitUntil(
            runAsBackgroundWork(() =>
              webhookService.callUserWebhook("userUpdated", user),
            ),
          );
          waitUntil(handleUserUpdateStripeEmailSync(user));
        },
      },
    },
  },
  secret: env.BETTER_AUTH_SECRET,
  baseURL: betterAuthBaseUrl,
  basePath: "/auth",
  // Failures with no error URL of their own (a social callback whose state is
  // gone, an unreturnable authorize request, a failed account link or proxy
  // hand-off) land here instead of Core's `/auth/error`, which on production
  // bounces to the API host's root. Web's own `errorCallbackURL` still wins.
  onAPIError: { errorURL: `${webAppBaseUrl}/auth/error` },
  // The email code plugin also offers password reset, email verification and
  // email change by code. Sokosumi keeps links for those.
  disabledPaths: [
    // Password sign-up sends the password with an email code instead, so no
    // new account starts with an unproven address (`auth-email-code-sign-in`).
    "/sign-up/email",
    "/email-otp/check-verification-otp",
    "/email-otp/verify-email",
    "/email-otp/request-password-reset",
    "/forget-password/email-otp",
    "/email-otp/reset-password",
    "/email-otp/request-email-change",
    "/email-otp/change-email",
    // Its link can be neither shown nor cancelled; `auth-pending-email-change`
    // replaces it.
    "/change-email",
    // Deletes the User row directly: none of Core's payment blockers, sweeps
    // or Stripe clean-up (`user.deleteUser`) run. Nobody uses it by hand.
    "/admin/remove-user",
  ],
  rateLimit: {
    storage: "secondary-storage",
    // Web's server reads sessions for many visitors from one address.
    customRules: { "/get-session": false },
  },
  // Sessions already use storeSessionInDatabase. Keep verification values
  // there too and use secondary storage only for rate-limit counters.
  verification: { storeInDatabase: true },
  secondaryStorage: createAuthRateLimitStorage(betterAuthCookiePrefix),
  trustedOrigins: Array.from(
    new Set([
      "https://app.sokosumi.com",
      "https://preprod.sokosumi.com",
      webAppBaseUrl,
      // Branch previews of Web call their own Core preview. Production keeps
      // them out: they share its `sokosumi.com` cookies, so a trusted preview
      // could act for anyone signed in to production.
      ...(env.VERCEL_ENV === "preview"
        ? ["https://*.preview.sokosumi.com"]
        : []),
      ...(env.NODE_ENV === "development"
        ? [
            "http://localhost:*",
            "https://localhost:*",
            "http://*.localhost:*",
            "https://*.localhost",
            "https://*.localhost:*",
          ]
        : []),
    ]),
  ),
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      refuseOAuthProxyCompletionOutsidePreview(ctx.path, env.VERCEL_ENV);

      if (
        ctx.path === "/api-key/create" &&
        typeof ctx.body === "object" &&
        ctx.body !== null
      ) {
        if (Object.hasOwn(ctx.body, "prefix")) {
          throw new APIError("BAD_REQUEST", {
            message: "The API key prefix is set by the server.",
          });
        }
        const network = apiKeyNetwork.safeParse(ctx.body.network);
        if (!network.success) {
          throw new APIError("BAD_REQUEST", {
            message: "Network must be mainnet or preprod.",
          });
        }
        if (network.data === "preprod") {
          if (!isPreprodOn()) {
            throw new APIError("FORBIDDEN", {
              kind: CORE_API_ERROR_KINDS.PREPROD_OFF,
              message: "Preprod is switched off",
            });
          }
          const session = await getSessionFromCtx(ctx, {
            disableCookieCache: true,
          });
          if (!session?.user.id) {
            throw APIError.from(
              "UNAUTHORIZED",
              API_KEY_ERROR_CODES.UNAUTHORIZED_SESSION,
            );
          }
          if (!(await canUserUsePreprod(session.user.id))) {
            throw new APIError("FORBIDDEN", {
              kind: CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
              message: "You have no Preprod access",
            });
          }
          return {
            context: { body: { prefix: USER_API_KEY_PREFIXES.preprod } },
          };
        }
      }

      if (ctx.path === "/update-user") {
        await validateUpdatedUserName(ctx);
      }

      await ensureCmoCliOAuthClient(ctx, cmoMcpResources);
      return (
        applyOAuthClientPolicy(ctx, mcpResource, cmoMcpResources) ??
        (await requireLoopbackConsent(ctx))
      );
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (
        ctx.path === "/api-key/create" &&
        ctx.body?.rateLimitEnabled === undefined
      ) {
        const created = createdUserApiKey.safeParse(ctx.context.returned);
        if (created.success) {
          await prisma.apikey.update({
            where: { id: created.data.id },
            data: { rateLimitEnabled: true },
          });
          return ctx.json({ ...created.data, rateLimitEnabled: true });
        }
      }

      if (ctx.path === "/api-key/list") {
        const list = apiKeyListBody.safeParse(ctx.context.returned);
        if (list.success) {
          return ctx.json({
            ...list.data,
            apiKeys: list.data.apiKeys.map((key) => ({
              ...key,
              network: networkFromUserApiKeyPrefix(key.prefix),
            })),
          });
        }
      }

      if (ctx.path === "/organization/leave") {
        const organizationId = ctx.body?.organizationId;
        const userId = ctx.context.session?.user.id;
        if (typeof organizationId === "string") {
          await deliverOrganizationCalendarInvalidationsNow(
            organizationId,
            userId,
          );
          if (userId) {
            await disconnectLeaverSokoBotIntegrationsBestEffort(
              userId,
              organizationId,
            );
          }
        }
      }

      // Signing out everywhere else, or changing the password (even when the
      // person keeps their other sessions), is a compromise signal like a
      // reset. Plain sign-out keeps app tokens (ADR 0046). After hooks also
      // run when the endpoint threw.
      // A password change keeps API keys and passkeys (ADR 0099).
      if (ctx.context.session && !(ctx.context.returned instanceof APIError)) {
        const userId = ctx.context.session.user.id;
        if (SIGN_OUT_EVERYWHERE_PATHS.has(ctx.path)) {
          await endAllAccess(ctx.context.adapter, userId);
        } else if (ctx.path === "/change-password") {
          await endAppAccess(ctx.context.adapter, userId);
        }
      }

      const narrowedRegistration = await narrowRegisteredOAuthClientScopes(
        ctx,
        cmoMcpResources,
      );
      if (narrowedRegistration !== undefined) {
        return narrowedRegistration;
      }

      await captureBetterAuthOAuthErrorURL(ctx.path);
      return await afterAuthRequest(ctx);
    }),
  },
  emailAndPassword: {
    enabled: true,
    maxPasswordLength: LIMITS.PASSWORD_MAX_LENGTH,
    minPasswordLength: LIMITS.PASSWORD_MIN_LENGTH,
    requireEmailVerification: false,
    autoSignIn: true,
    // A password reset is what someone does when they suspect their account is
    // compromised, so every existing session has to go with the old password.
    revokeSessionsOnPasswordReset: true,
    // Sessions alone leave app tokens alive (see `revokeUserOAuthTokens`).
    // A reset has no session, so the after hook cannot name the user; this
    // callback is the one place that gets them. Better Auth ends sessions
    // only after it returns, so a failed token write would keep them alive:
    // end them here first, and attempt the rest whichever fails.
    onPasswordReset: async ({ user }) => {
      const context = await auth.$context;
      try {
        await context.internalAdapter.deleteUserSessions(user.id);
      } finally {
        await endAllAccess(context.adapter, user.id);
      }
    },
    sendResetPassword: async ({ user, url }, request) => {
      const { renderResetPasswordEmail } = await import("@sokosumi/email");
      const email = await renderResetPasswordEmail({
        locale: getEmailLocale(request),
        name: user.name,
        resetLink: url,
      });

      sendEmailInBackground(
        {
          to: user.email,
          tag: "reset-password",
          subject: email.subject,
          html: email.html,
        },
        {
          label: "reset_password_email",
          extra: {
            userId: user.id,
          },
        },
      );
    },
  },
  emailVerification: {
    sendVerificationEmail: async ({ user, url }, request) => {
      const { renderVerificationEmail } = await import("@sokosumi/email");
      const email = await renderVerificationEmail({
        locale: getEmailLocale(request),
        name: user.name,
        verificationLink: anchorVerificationCallbackToWebApp(
          url,
          webAppBaseUrl,
        ),
      });

      sendEmailInBackground(
        {
          to: user.email,
          tag: "verification-email",
          subject: email.subject,
          html: email.html,
        },
        {
          label: "verification_email",
          extra: {
            userId: user.id,
          },
        },
      );
    },
    expiresIn: TIME.EMAIL_VERIFICATION_EXPIRES,
    autoSignInAfterVerification: true,
  },
  user: {
    // Keep the X and Claude email and linking checks in this hook when
    // adding validation.
    validateUserInfo: validateXUser,
    changeEmail: {
      enabled: true,
    },
    deleteUser: {
      enabled: true,
      beforeDelete: async (user) => {
        const evaluation = await evaluateUserDeletion(
          user.id,
          prisma,
          networksThatAreOn().map(createNetworkScope),
        );
        throwIfUserDeletionBlocked(user.id, evaluation);
        // Snapshot before the helper: it deletes the User row in the same
        // transaction as the payment/task sweep. afterDelete still best-effort
        // deletes the Stripe customer.
        const userCustomer = await prisma.user.findUnique({
          where: { id: user.id },
          select: { stripeCustomerId: true },
        });
        (user as { stripeCustomerId?: string | null }).stripeCustomerId =
          userCustomer?.stripeCustomerId ?? null;
        // The calendars' change triggers go after the delete (ADR 0089);
        // nothing while change notifications are off.
        if (getEnv().COMPOSIO_WEBHOOK_SECRET)
          (user as { connections?: CalendarConnectionSnapshot[] }).connections =
            await prisma.sokoBotIntegration.findMany({
              where: {
                sokoBot: { userId: user.id },
                // CALENDAR_PROVIDERS, without loading the calendar module here.
                provider: { in: ["googlecalendar", "outlook"] },
              },
              select: { provider: true, composioAccountId: true },
            });
        // This helper performs the User delete inside the same transaction as
        // its payment/task sweep. Better Auth's following adapter delete is a
        // deliberate not-found no-op; separating them reopens a charge race.
        await prepareTasksForUserDeletion(user.id, prisma);
      },
      afterDelete: async (user) => {
        waitUntil(
          runAsBackgroundWork(() =>
            deleteStripeCustomerBestEffort({
              stripeCustomerId: (user as { stripeCustomerId?: string | null })
                .stripeCustomerId,
              ownerType: "user",
              ownerId: user.id,
            }),
          ),
        );
        const connections =
          (user as { connections?: CalendarConnectionSnapshot[] })
            .connections ?? [];
        if (connections.length > 0)
          waitUntil(
            runAsBackgroundWork(() =>
              import("@/services/connected-calendar-changes").then(
                ({ unsubscribeChanges }) => unsubscribeChanges(connections),
              ),
            ),
          );
      },
    },
    additionalFields: betterAuthUserAdditionalFields,
  },
  plugins: [
    xIdentity(),
    // Sign in with Claude, for CMO.xyz's MCP server (ADR 0097). Both stay
    // idle while the Claude credentials are unset.
    genericOAuth({
      config: claudeProviderConfig ? [claudeProviderConfig] : [],
    }),
    claudeIdpHint({
      loginPage: `${webAppBaseUrl}/signin`,
      cmoResources: cmoMcpResources,
    }),
    createAuthCaptchaPlugin(env.TURNSTILE_SECRET_KEY),
    signUpEmailStatus(),
    pendingEmailChange({
      expiresIn: TIME.EMAIL_VERIFICATION_EXPIRES,
      accountUrl: new URL("/account", webAppBaseUrl).toString(),
      notifyCurrentAddress: async (user, request) => {
        const { renderEmailChangeRequestedEmail } = await import(
          "@sokosumi/email"
        );
        const email = await renderEmailChangeRequestedEmail({
          locale: getEmailLocale(request),
          name: user.name,
          resetLink: new URL("/forgot-password", webAppBaseUrl).toString(),
        });

        sendEmailInBackground(
          {
            to: user.email,
            tag: "email-change-requested",
            subject: email.subject,
            html: email.html,
          },
          {
            label: "email_change_requested_email",
            extra: { userId: user.id },
          },
        );
      },
    }),
    // A code, not a link: it goes back into the tab that asked for it, so a
    // sign-in for another app keeps that app's state, and a mail scanner
    // that opens links cannot use it up.
    emailCodeSignIn(
      emailOTP({
        otpLength: 6,
        expiresIn: EMAIL_CODE_EXPIRES_IN_SECONDS,
        allowedAttempts: 5,
        // Per IP, for sending and for signing in with a code. The default (3 a
        // minute) turns away an office or event behind one address. Guessing
        // stays capped by the five tries per code, and every send by the
        // captcha.
        rateLimit: { window: 60, max: 10 },
        // A resend repeats the code rather than replacing it, so whichever email
        // arrives first works. Reuse needs the code recoverable, so it is stored
        // encrypted with the auth secret instead of hashed.
        storeOTP: "encrypted",
        resendStrategy: "reuse",
        disableSignUp: false,
        sendVerificationOTP: async ({ email, otp }, ctx) => {
          // Local Core has no working email key; sign-up needs the code
          // (ADR 0050). Never outside development: the code signs in.
          // stdout, not console: Sentry's default console integration would
          // keep this line as a breadcrumb on the send failure below.
          if (env.NODE_ENV === "development") {
            process.stdout.write(`[email code] ${email}: ${otp}\n`);
          }
          const cmo = await signsInToCmo();
          const { renderEmailCodeEmail } = await import("@sokosumi/email");
          const renderedEmail = await renderEmailCodeEmail({
            locale: getEmailLocale(ctx?.request, ctx?.headers),
            brand: cmo ? "cmo" : undefined,
            code: otp,
            expiresInMinutes: EMAIL_CODE_EXPIRES_IN_SECONDS / 60,
          });

          // Provider errors can echo the address or code. Report only
          // fixed text, without the original message, stack or cause.
          sendEmailInBackground(
            {
              ...(cmo ? { from: cmoEmailFrom(env) } : {}),
              to: email,
              tag: "email-code",
              subject: renderedEmail.subject,
              html: renderedEmail.html,
            },
            {
              label: "email_code_email",
              message: "Email code delivery failed",
            },
          );
        },
      }),
    ),
    i18n({
      translations: authTranslations,
      defaultLocale: "en",
      detection: ["header", "cookie"],
    }),
    openAPI(),
    admin(),
    apiKey({
      configId: "default",
      references: "user",
      defaultPrefix: USER_API_KEY_PREFIXES.mainnet,
      startingCharactersConfig: {
        charactersLength: USER_API_KEY_PREFIXES.mainnet.length + 6,
      },
      rateLimit: {
        // Core enforces the rolling window. The create hook enables that
        // limit for new keys whose caller did not provide a server override.
        enabled: false,
        // The plugin measures timeWindow in milliseconds; TIME is a seconds
        // table. The value is snapshotted onto each ApiKey row at creation.
        timeWindow: TIME.RATE_LIMIT_WINDOW * 1_000,
        maxRequests: LIMITS.API_KEY_MAX_REQUESTS_PER_MINUTE,
      },
      enableMetadata: true,
      // A key must authenticate a request, never become a session. The plugin
      // mints a synthetic session that looks freshly created, which is enough
      // for the passkey plugin to register a new passkey. A leaked key would
      // then buy permanent interactive access that revoking the key cannot
      // take back. Core reads keys through `verifyApiKey` in the bearer
      // middleware, so no first-party caller needs the session.
      enableSessionForAPIKeys: false,
    }),
    jwt({
      disableSettingJwtHeader: true,
      ...jwtKeyStoreOptions(isProductionEnvironment(env)),
    }),
    createAuthOrganizationPlugin(),
    passkey({
      rpID: env.BETTER_AUTH_RP_ID,
      rpName: "Sokosumi",
    }),
    lastLoginMethod({
      cookieName: resolveBetterAuthCookieName(
        betterAuthCookiePrefixParams,
        "last_used_login_method",
      ),
      customResolveMethod: (ctx) =>
        ctx.path === CLAUDE_SIGN_UP_PATH
          ? "claude"
          : resolveEmailCodeSignUpLoginMethod(ctx),
    }),
    oauthProvider({
      loginPage: `${webAppBaseUrl}/signin`,
      // Where `prompt=create` lands, signed in or not, and where a social
      // sign-up no Web page has counted yet goes before the client. The page
      // reports back through `/oauth2/continue`.
      signup: oauthSignUpOptions(webAppBaseUrl),
      // The sign-in and sign-up pages name the requesting client before
      // anyone is signed in. Answered only for a request this provider signed.
      allowPublicClientPrelogin: true,
      consentPage: `${webAppBaseUrl}/oauth/consent`,
      scopes: [...OAUTH_PROVIDER_SCOPES, OAUTH_SCOPE_MCP, OAUTH_SCOPE_CMO_MCP],
      // A token requested with `resource={origin}/mcp` is a 15-minute JWT
      // for Core's MCP server, never usable at `/v1` (ADR 0076). Tokens for
      // `/mcp/cmo` or `https://mcp.cmo.xyz` carry `cmo:mcp` and never work at
      // `/mcp` or `/v1` (ADR 0088). Per-client resource links stay enforced.
      resources: [
        mcpOAuthResource(betterAuthBaseUrl),
        ...cmoMcpOAuthResources(betterAuthBaseUrl),
      ],
      // Each cold start writes the fields `mcpOAuthResource` sets (name,
      // access-token TTL, allowed scopes) onto the existing row, so a change
      // to them ships with the deploy. Columns it leaves out, such as
      // `disabled` or `refreshTokenTtl`, keep any edit made in the database.
      resourceSeedMode: "merge",
      // Open self-registration for MCP clients: public PKCE clients capped
      // at the MCP scopes and linked to the MCP resource (ADR 0076, ADR 0088).
      ...clientRegistrationOptions(mcpResource, cmoMcpResources),
      // Maintenance must skip seed writes, and registration can only allow configured resources.
      ...(env.MAINTENANCE_MODE
        ? { resources: [], clientRegistrationAllowedResources: [] }
        : {}),
      grantTypes: ["authorization_code", "refresh_token"],
      // Production keeps exact redirect URI matching (ADR 0045).
      ...(env.VERCEL_ENV === "preview"
        ? { validateRedirectUri: acceptCmoPreviewCallback }
        : {}),
      accessTokenExpiresIn: 7_200, // 2 hours (default: 3_600)
      ...oauthRefreshTokenOptions,
      idTokenExpiresIn: 72_000, // 20 hours (default: 3_600)
      codeExpiresIn: 600, // 10 minutes (default: 600)
      prefix: {
        opaqueAccessToken: OAUTH_ACCESS_TOKEN_PREFIX,
        refreshToken: OAUTH_REFRESH_TOKEN_PREFIX,
        clientSecret: "soko_client_secret_",
      },
    }),
    oAuthProxy({
      productionURL: getBetterAuthProductionUrl(),
      // Without this the plugin compares the production URL to the request
      // URL. That was plain HTTP behind Vercel's TLS termination until
      // `withPublicScheme`, so production proxied its own sign-ins.
      currentURL: betterAuthBaseUrl,
      secret: env.OAUTH_PROXY_SECRET,
    }),
    // Better Auth Stripe plugin webhook (POST /auth/stripe/webhook). Point the
    // Stripe Dashboard here only; billing events are handled from onEvent.
    stripe({
      stripeClient: stripeSdk,
      stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET,
      createCustomerOnSignUp: false,
      subscription: {
        enabled: true,
        plans: async () => await getBetterAuthSubscriptionPlans(),
        // customer.subscription.created reconciles in onEvent instead, where
        // a failure reaches Stripe and is retried.
        onSubscriptionUpdate: reconcileAfterSubscriptionUpdate,
        getCheckoutSessionParams: async () => ({
          params: {
            automatic_tax: {
              enabled: true,
            },
            billing_address_collection: "required",
            customer_update: {
              address: "auto",
              name: "auto",
            },
            tax_id_collection: {
              enabled: true,
            },
          },
        }),
        authorizeReference: async ({ referenceId, user, action }, ctx) => {
          const member =
            await memberRepository.getMemberByUserIdAndOrganizationId(
              user.id,
              referenceId,
              prisma,
            );

          if (
            !member ||
            (member.role !== MemberRole.OWNER &&
              member.role !== MemberRole.ADMIN)
          ) {
            return false;
          }

          if (
            action === "upgrade-subscription" &&
            (await hasConsumableEnterpriseContract(referenceId, prisma))
          ) {
            throw new APIError("BAD_REQUEST", {
              code: ORGANIZATION_ENTERPRISE_CONTRACT_EXCLUSIVE,
              message: ENTERPRISE_SUBSCRIPTION_EXCLUSIVITY_MESSAGE,
            });
          }

          // A running plan changes seats through the seats route only. This
          // route would take a lower count to Stripe's portal with immediate
          // proration, past reductions at renewal (ADR 0063). `|| 1` is how
          // the plugin reads a missing count.
          if (action === "upgrade-subscription") {
            const subscription =
              await subscriptionRepository.resolveActiveSubscriptionByReferenceId(
                referenceId,
                prisma,
              );
            if (
              subscription?.stripeSubscriptionId &&
              (ctx?.body?.seats || 1) !==
                resolvePurchasedSeats(subscription.seats)
            ) {
              throw new APIError("BAD_REQUEST", {
                code: ORGANIZATION_SEATS_CHANGE_NOT_ALLOWED,
                message:
                  "Change seats from the Seats card. A plan switch keeps the purchased seats.",
              });
            }
          }

          return true;
        },
      },
      organization: {
        enabled: true,
      },
      onEvent: async (event) => {
        await handleStripeAuthWebhookOnEvent(event);
      },
    }),
  ],
});
