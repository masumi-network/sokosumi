import "server-only";

import type { Account, Session } from "@sokosumi/utils";
import { resolveBetterAuthCookiePrefix } from "@sokosumi/utils";
import { getSessionCookie } from "better-auth/cookies";
import { err, ok, type Result } from "neverthrow";
import { cacheLife } from "next/cache";
import { headers } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { cache } from "react";
import * as z from "zod";
import { getEnvSecrets } from "@/config/env.secrets";
import { buildAuthHeaders } from "@/lib/clients/core.client";
import { getServerCoreAppBaseUrl } from "@/lib/clients/utils/core-api-base-url";
import { joinCoreApiPath } from "@/lib/clients/utils/core-api-base-url.shared";
import { PREFETCHED_CONTENT_STALE_SECONDS } from "@/lib/navigation/prefetched-content-stale-time";
import { reportCoreAuthReadOutage } from "@/lib/sentry/core-auth-read-outage";

import { getAuthServerClient } from "./auth.server.client";

import type {
  CoreAuthReadError,
  CoreAuthReadErrorReason,
} from "./core-auth-read-error";
import { CORE_AUTH_REQUEST_TIMEOUT_MS } from "./core-auth-timeout";
import { CoreAuthUnavailableError } from "./errors";
import {
  CORE_SOCIAL_PROVIDERS_PATH,
  type CoreSocialProviders,
  CoreSocialProvidersFetchError,
  getCachedCoreSocialProviders,
  isHangingPromiseRejection,
} from "./social-providers-cache";

interface GetSessionOptions {
  refresh?: boolean;
}

export interface OAuthClientPublic {
  client_id?: string;
  client_name?: string;
  client_uri?: string;
  logo_uri?: string;
  /**
   * True when the client has no owner (dynamic client registration). Core adds
   * it to Better Auth's public client fields; the consent page treats a missing
   * value as true.
   */
  selfRegistered?: boolean;
}

const CORE_GET_SESSION_PATH = "/auth/get-session";
const CORE_LIST_ACCOUNTS_PATH = "/auth/list-accounts";
const CORE_EMAIL_CHANGE_STATUS_PATH = "/auth/email-change/status";
const CORE_GET_OAUTH_CLIENT_PUBLIC_PATH = "/auth/oauth2/public-client";
// Anything but a boolean reads as absent, which the consent page treats as
// self-registered.
const SELF_REGISTERED_SCHEMA = z.boolean().optional().catch(undefined);
/**
 * The one Core auth status that means "this browser has no session". 403 and
 * 404 are deliberately absent: on `/auth/get-session` a 403 is Better Auth's
 * trusted-origin check or a WAF rule on the web-to-Core hop, and a 404 means
 * the route is gone. Reading either as "signed out" would log every user out
 * silently and hide the misconfiguration behind a sign-in page.
 */
const CORE_SIGNED_OUT_STATUSES = [401];

/**
 * Classifies a thrown Core auth read failure.
 *
 * `AbortSignal.timeout` covers the body stream as well as the headers, so a
 * stall part-way through the body surfaces here as a `TimeoutError` from
 * `response.json()`. Keep this the only place that names a reason, or a body
 * read gets filed as a parse fault and the 503 reason lies about the outage.
 */
function classifyCoreAuthReadFailure(error: unknown): CoreAuthReadErrorReason {
  if (!(error instanceof Error)) {
    return "network";
  }
  if (error.name === "TimeoutError") {
    return "timeout";
  }
  if (error instanceof SyntaxError) {
    return "invalid_json";
  }
  return "network";
}

function recordCoreAuthHttpFailure(
  path: string,
  status: number,
  options?: {
    failureLogMessage?: string;
    sentryIgnoreHttpStatuses?: number[];
  },
): CoreAuthReadError {
  const failureLogMessage =
    options?.failureLogMessage ?? "Failed to fetch from Core auth";
  const authReadError: CoreAuthReadError = {
    path,
    reason: "http",
    status,
  };

  // An expected status (e.g. OAuth-client 404 → "not found") is routine,
  // not an outage: log it at warn and skip the Sentry report so it does
  // not pollute error logs or alerting.
  const isIgnoredStatus =
    options?.sentryIgnoreHttpStatuses?.includes(status) ?? false;
  const logFailure = isIgnoredStatus ? console.warn : console.error;

  logFailure(failureLogMessage, { path, status });

  if (!isIgnoredStatus) {
    reportCoreAuthReadOutage(authReadError, failureLogMessage);
  }

  return authReadError;
}

function recordCoreAuthThrownFailure(
  path: string,
  error: unknown,
  failureLogMessage = "Failed to fetch from Core auth",
): CoreAuthReadError {
  const reason = classifyCoreAuthReadFailure(error);
  const authReadError: CoreAuthReadError = {
    path,
    reason,
  };

  console.error(failureLogMessage, { path, reason, error });
  reportCoreAuthReadOutage(authReadError, failureLogMessage);

  return authReadError;
}

async function fetchCoreAuth<T>(
  path: string,
  requestHeaders: Headers,
  options?: {
    failureLogMessage?: string;
    searchParams?: Record<string, string | undefined>;
    sentryIgnoreHttpStatuses?: number[];
  },
): Promise<Result<T, CoreAuthReadError>> {
  const url = new URL(joinCoreApiPath(getServerCoreAppBaseUrl(), path));

  for (const [key, value] of Object.entries(options?.searchParams ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, value);
    }
  }

  try {
    const response = await fetch(url, {
      headers: buildAuthHeaders(requestHeaders),
      cache: "no-store",
      signal: AbortSignal.timeout(CORE_AUTH_REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      return err(recordCoreAuthHttpFailure(path, response.status, options));
    }

    return ok((await response.json()) as T);
  } catch (error) {
    // PPR soft-abort during shell probe — not an auth failure. Rethrow so React
    // / Cache Components can finish the boundary instead of treating this as a
    // Core outage.
    if (isHangingPromiseRejection(error)) {
      throw error;
    }

    return err(
      recordCoreAuthThrownFailure(path, error, options?.failureLogMessage),
    );
  }
}

function parseCoreAuthArrayResponse<T>(
  path: string,
  failureLogMessage: string,
  result: Result<unknown, CoreAuthReadError>,
): Result<T[], CoreAuthReadError> {
  return result.andThen((body) => {
    if (!Array.isArray(body)) {
      const authReadError: CoreAuthReadError = {
        path,
        reason: "invalid_json",
      };
      const shapeFailureMessage = `${failureLogMessage}: response was not an array`;

      console.error(shapeFailureMessage, { path, bodyType: typeof body });
      reportCoreAuthReadOutage(authReadError, shapeFailureMessage);

      return err(authReadError);
    }

    return ok(body as T[]);
  });
}

function getBetterAuthCookiePrefixFromEnv(): string {
  const env = getEnvSecrets();
  return resolveBetterAuthCookiePrefix({
    network: env.NETWORK,
    vercelEnv: env.VERCEL_ENV,
    vercelGitCommitRef: env.VERCEL_GIT_COMMIT_REF,
  });
}

// Headers-only: connection() is illegal under "use cache: private"
// (next-request-in-use-cache). Keep shared auth reads safe for that boundary.
async function getRequestHeaders(): Promise<Headers> {
  return headers();
}

/**
 * Cheap presence check — no Core round-trip. Anonymous auth entry paths
 * (signin/signup) must not pay Core RTT when no session cookie exists.
 */
function hasSessionCookie(requestHeaders: Headers): boolean {
  return (
    getSessionCookie(requestHeaders, {
      cookiePrefix: getBetterAuthCookiePrefixFromEnv(),
    }) != null
  );
}

/**
 * Reads the session from Core, keeping "there is no session" separate from
 * "Core could not be asked".
 *
 * `ok(null)` means the request was answered and carried no session. `err`
 * means a timeout, a network failure, a non-JSON body, or an unexpected HTTP
 * status — an outage, not a signed-out user. Collapsing the two made a five
 * second Core timeout indistinguishable from a logout, so callers answered 401
 * to users whose session was fine.
 */
async function fetchSessionResult(
  requestHeaders: Headers,
  options?: GetSessionOptions,
): Promise<Result<Session | null, CoreAuthReadError>> {
  // Skip Core entirely when the browser did not send a session cookie. Auth
  // entry pages call getSession on every visit; anonymous users were paying a
  // full Core RTT for a guaranteed null.
  if (!hasSessionCookie(requestHeaders)) {
    return ok(null);
  }

  const result = await fetchCoreAuth<Session | null>(
    CORE_GET_SESSION_PATH,
    requestHeaders,
    {
      failureLogMessage: "Failed to fetch session from Core",
      searchParams: {
        disableCookieCache: options?.refresh ? "true" : undefined,
      },
      // Core answers 200 with a null body for a signed-out browser, so a 401
      // here is not expected and still says nothing about Core's health. 403
      // and 404 are not on this list: they read as an outage now, and the
      // misconfiguration behind them (a trusted-origin check, a WAF rule on
      // the web-to-Core hop, a route that is gone) is exactly what should
      // reach Sentry.
      sentryIgnoreHttpStatuses: CORE_SIGNED_OUT_STATUSES,
    },
  );

  return (
    result
      .map((body) => (body?.session && body.user ? body : null))
      // An auth status from Core is this browser's own credentials failing, not
      // Core being unreachable. Reporting it as an outage would answer 503 with
      // `Retry-After` for a condition that never clears, so read it as the
      // signed-out answer it is.
      .orElse((error) =>
        error.reason === "http" &&
        error.status !== undefined &&
        CORE_SIGNED_OUT_STATUSES.includes(error.status)
          ? ok(null)
          : err(error),
      )
  );
}

const getCachedSessionResult = cache(
  async (): Promise<Result<Session | null, CoreAuthReadError>> => {
    return fetchSessionResult(await getRequestHeaders());
  },
);

/**
 * Session read that reports a Core outage instead of hiding it as "no session".
 * Use from route handlers that would otherwise answer 401 for a timeout; an
 * `err` belongs in a 503, never a 401.
 */
export async function getSessionResult(
  options?: GetSessionOptions,
): Promise<Result<Session | null, CoreAuthReadError>> {
  if (options?.refresh) {
    return fetchSessionResult(await getRequestHeaders(), options);
  }

  return getCachedSessionResult();
}

/**
 * Gets the current user's session information. This function only works with
 * session-based authentication, not API keys.
 *
 * @returns Promise resolving to the user's session if valid, null otherwise
 */
export async function getSession(
  options?: GetSessionOptions,
): Promise<Session | null> {
  return (await getSessionResult(options)).unwrapOr(null);
}

async function readRenderSession(): Promise<Session | null> {
  "use cache: private";
  // Shares one read per request; `Infinity` keeps the route's client stale
  // time where the page's own caches set it.
  cacheLife({ stale: Infinity });
  const result = await fetchSessionResult(await getRequestHeaders());
  // Thrown rather than returned, so a Core outage is never kept.
  if (result.isErr()) {
    throw new CoreAuthUnavailableError(result.error.reason);
  }
  return result.value;
}

/**
 * `getSessionResult` for the app frame and the private caches its pages read
 * through. React's per-request cache does not reach into a `"use cache"`
 * scope, so the two read the session from Core once each; this read is one
 * per request for every caller of it, inside a cache or out. An outage is
 * read again uncached for its reason, never kept. Call it only once the
 * request is live (`connection()`), not from a runtime prefetch. Not for
 * Server Actions: a render after the action would see the session from
 * before it.
 */
export async function getRenderSessionResult(): Promise<
  Result<Session | null, CoreAuthReadError>
> {
  try {
    return ok(await readRenderSession());
  } catch (error) {
    unstable_rethrow(error);
    return fetchSessionResult(await getRequestHeaders());
  }
}

async function readPrivateCachedSession(): Promise<Session | null> {
  "use cache: private";
  cacheLife({ stale: PREFETCHED_CONTENT_STALE_SECONDS });
  const result = await fetchSessionResult(await getRequestHeaders());
  // Thrown rather than returned, so a Core outage is never kept as "signed out".
  if (result.isErr()) {
    throw new CoreAuthUnavailableError(result.error.reason);
  }
  return result.value;
}

/**
 * `getSession` for a page that should open from its link prefetch. The
 * prefetch carries a page only when its reads are cached, so this keeps the
 * session in browser memory for this tab only. An outage reads as no session,
 * as in `getSession`.
 */
export function getPrivateCachedSession(): Promise<Session | null> {
  return readPrivateCachedSession().catch(() => null);
}

const getCachedUserAccounts = cache(
  async (): Promise<Result<Account[], CoreAuthReadError>> => {
    const result = await fetchCoreAuth<unknown>(
      CORE_LIST_ACCOUNTS_PATH,
      await getRequestHeaders(),
      {
        failureLogMessage: "Failed to fetch user accounts from Core",
      },
    );

    return parseCoreAuthArrayResponse<Account>(
      CORE_LIST_ACCOUNTS_PATH,
      "Failed to fetch user accounts from Core",
      result,
    );
  },
);

/**
 * Lists accounts linked to the current user via Core Better Auth.
 *
 * Core (`GET /auth/list-accounts`) always responds with a JSON array on 200 —
 * empty means `[]`, not `null`. A non-array 200 body is treated as
 * `invalid_json`. Auth failures are non-ok HTTP responses.
 */
export async function listUserAccounts(): Promise<
  Result<Account[], CoreAuthReadError>
> {
  return getCachedUserAccounts();
}

/**
 * The person's email change as Core records it
 * (`auth-pending-email-change.ts`): the address a link waits for, and an
 * address the account changed to through a link and has not shown yet.
 */
export interface EmailChangeStatus {
  pending: { newEmail: string } | null;
  completed: { newEmail: string } | null;
}

export async function getEmailChangeStatus(): Promise<
  Result<EmailChangeStatus, CoreAuthReadError>
> {
  return fetchCoreAuth<EmailChangeStatus>(
    CORE_EMAIL_CHANGE_STATUS_PATH,
    await getRequestHeaders(),
    { failureLogMessage: "Failed to fetch email change status from Core" },
  );
}

const NO_OPTIONAL_PROVIDERS: CoreSocialProviders = {
  twitter: false,
  claude: false,
};

// A short in-process cache in front of the shared read: concurrent misses
// share one Core request (single-flight), a failure is remembered briefly
// rather than retried on every request, and the last good answer is served
// meanwhile. This keeps a slow or unavailable Core from being asked once per
// page view.
const PROVIDERS_SUCCESS_TTL_MS = 60_000;
const PROVIDERS_FAILURE_TTL_MS = 5_000;
let providersCache:
  | { flags: CoreSocialProviders; expiresAt: number }
  | undefined;
let providersInFlight: Promise<CoreSocialProviders> | undefined;

async function loadSignInProviders(): Promise<CoreSocialProviders> {
  try {
    const flags = await getCachedCoreSocialProviders(getServerCoreAppBaseUrl());
    providersCache = {
      flags,
      expiresAt: Date.now() + PROVIDERS_SUCCESS_TTL_MS,
    };
    return flags;
  } catch (error) {
    if (isHangingPromiseRejection(error)) {
      throw error;
    }

    if (
      error instanceof CoreSocialProvidersFetchError &&
      error.status !== undefined
    ) {
      recordCoreAuthHttpFailure(CORE_SOCIAL_PROVIDERS_PATH, error.status, {
        sentryIgnoreHttpStatuses: [404],
      });
    } else {
      const causeError =
        error instanceof CoreSocialProvidersFetchError
          ? error.causeError
          : error;
      recordCoreAuthThrownFailure(CORE_SOCIAL_PROVIDERS_PATH, causeError);
    }

    const flags = providersCache?.flags ?? NO_OPTIONAL_PROVIDERS;
    providersCache = {
      flags,
      expiresAt: Date.now() + PROVIDERS_FAILURE_TTL_MS,
    };
    return flags;
  }
}

/** The optional sign-in buttons to show; none when Core cannot say. */
export const getSignInProviders = cache(
  async (): Promise<CoreSocialProviders> => {
    const cached = providersCache;
    if (cached && Date.now() < cached.expiresAt) {
      return cached.flags;
    }
    providersInFlight ??= loadSignInProviders().finally(() => {
      providersInFlight = undefined;
    });
    return providersInFlight;
  },
);

const getCachedOAuthClientPublic = cache(
  async (
    clientId: string,
  ): Promise<Result<OAuthClientPublic | null, CoreAuthReadError>> => {
    const result = await fetchCoreAuth<OAuthClientPublic | null>(
      CORE_GET_OAUTH_CLIENT_PUBLIC_PATH,
      await getRequestHeaders(),
      {
        failureLogMessage: "Failed to fetch OAuth client from Core",
        searchParams: { client_id: clientId },
        sentryIgnoreHttpStatuses: [404],
      },
    );

    if (
      result.isErr() &&
      result.error.reason === "http" &&
      result.error.status === 404
    ) {
      return ok(null);
    }

    return result.map((client) =>
      client
        ? {
            ...client,
            selfRegistered: SELF_REGISTERED_SCHEMA.parse(client.selfRegistered),
          }
        : null,
    );
  },
);

/**
 * Fetches public OAuth client metadata for the consent screen.
 *
 * Core (`GET /auth/oauth2/public-client`) returns client JSON on 200. A missing
 * or disabled client is HTTP 404, mapped to `ok(null)` — distinct from outages.
 */
export async function getOAuthClientPublic(
  clientId: string,
): Promise<Result<OAuthClientPublic | null, CoreAuthReadError>> {
  return getCachedOAuthClientPublic(clientId);
}

/**
 * Public OAuth client metadata for the sign-in and sign-up pages, where the
 * visitor has no session yet. Core answers only when `oauthQuery` is a request
 * its OAuth provider signed, so a client id alone reveals nothing.
 *
 * `null` when Core could not name the client; the pages then keep their plain
 * copy.
 */
export async function getOAuthClientPublicPrelogin(
  clientId: string,
  oauthQuery: string,
): Promise<OAuthClientPublic | null> {
  try {
    const { data } = await getAuthServerClient().oauth2.publicClientPrelogin({
      client_id: clientId,
      oauth_query: oauthQuery,
    });
    return data ?? null;
  } catch {
    return null;
  }
}

/** The requested path and query, as `proxy` stamped them on the request. */
export async function getRequestPath(): Promise<string> {
  const headersList = await getRequestHeaders();
  const pathname = headersList.get("x-pathname") ?? "";
  const searchParams = headersList.get("x-search-params") ?? "";
  return pathname + searchParams;
}

/**
 * `/signin` carrying the page the user was on. Shared with the app-shell gates,
 * which redirect for a signed-out browser but must not for a Core outage.
 */
export async function signInRedirectPath(): Promise<string> {
  return `/signin?returnUrl=${encodeURIComponent(await getRequestPath())}`;
}

/**
 * Gets the current user's session or redirects to the login page if no valid session is found.
 * This is useful for protecting routes that require session-based authentication.
 *
 * @returns Promise resolving to the user's session if authenticated
 * @throws {NextError} Redirects to login page with return URL when not authenticated
 */
export async function getSessionOrRedirect(): Promise<Session> {
  const result = await getSessionResult();
  // Redirect only for an answered read that carried no session. A Core stall
  // must not send a signed-in user to /signin: it reads as a logout and the
  // error boundary is the honest, retryable answer.
  if (result.isErr()) {
    throw new CoreAuthUnavailableError(result.error.reason);
  }
  const session = result.value;
  if (session) {
    return session;
  }
  redirect(await signInRedirectPath());
}
