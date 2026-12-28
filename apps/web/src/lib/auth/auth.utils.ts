import { isCmoMcpOnlyOAuthScope } from "@sokosumi/utils";

import type { AuthMethodId } from "@/lib/schemas/auth";

const AUTH_SESSION_RETRY_WAIT_MS = 500;
const AUTH_SESSION_GET_TIMEOUT_MS = 5_000;
// `error` and `error_description` are what a failed sign-in brings back to the
// page (see `buildAuthErrorCallbackUrl`), not part of the OAuth request.
const AUTH_ERROR_QUERY_KEYS = ["error", "error_description", "xAttempt"];
const AUTH_REDIRECT_EXCLUDED_QUERY_KEYS = new Set([
  "returnUrl",
  "email",
  "invitationId",
  ...AUTH_ERROR_QUERY_KEYS,
]);
const SIGNED_OAUTH_QUERY_PARAMETER_NAMES_KEY = "ba_param";

interface WaitForAuthSessionOptions<TSession = unknown> {
  context: "login" | "signup";
  getSession: () => Promise<TSession | null>;
  logWarning: (message: string) => void;
}

interface AuthSessionResponse<TSession = unknown> {
  data?: {
    session?: TSession | null;
  } | null;
  error?: unknown;
}

function waitForMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getSessionOrNull<TSession>(
  getSession: () => Promise<TSession | null>,
): Promise<TSession | null> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => getSession())
        .catch(() => null),
      new Promise<null>((resolve) => {
        timeoutId = setTimeout(
          () => resolve(null),
          AUTH_SESSION_GET_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

export function createAuthSessionGetter<TSession>(
  getSessionResponse: () => Promise<AuthSessionResponse<TSession> | null>,
): () => Promise<TSession | null> {
  return async () => {
    const sessionResponse = await getSessionResponse();
    if (sessionResponse?.error) {
      // A refused session is a signed-out reader, not an outage: the caller
      // sends them to sign in. Anything else is an answer nobody gave. 403
      // stays an outage, as on the server: on `/auth/get-session` it is the
      // trusted-origin check or a WAF rule, and reading it as signed out
      // would hide that misconfiguration behind a sign-in page.
      if (isSignedOutStatus(sessionResponse.error)) return null;
      throw sessionResponse.error;
    }
    return sessionResponse?.data?.session ?? null;
  };
}

function isSignedOutStatus(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 401
  );
}

/**
 * Some sign-ins keep the document. `/auth/callback/*` leaves with
 * `router.replace` and re-authentication does not navigate at all, so a client
 * the Ably singleton retired for a lost session stays in `globalThis` and
 * leaves the newly signed-in user with dead realtime until a manual reload.
 * Credential and passkey now replace the document, where this is a harmless
 * no-op — it runs before the unload.
 *
 * Call this from every path that ends with a new session: `waitForAuthSession`
 * covers the ones that then redirect, and the re-authentication dialog calls it
 * directly, because it has nothing to wait for and nowhere to go.
 *
 * Dynamic, and deliberately not awaited: this module is imported by server
 * routes and server pages too, and the Ably SDK must stay out of every bundle
 * that does not use realtime. A failure here costs the tab its realtime until
 * the next reload, which is what already happened, so it must not break a
 * sign-in.
 */
export function discardRetiredAblyRealtimeClientAfterSignIn(): void {
  if (typeof window === "undefined") {
    return;
  }

  void import("@/lib/ably/realtime-singleton.client")
    .then((module) => {
      module.discardRetiredAblyRealtimeClient();
    })
    .catch((error: unknown) => {
      console.error("Could not discard the retired Ably client", error);
    });
}

export async function waitForAuthSession<TSession = unknown>({
  context,
  getSession,
  logWarning,
}: WaitForAuthSessionOptions<TSession>): Promise<TSession | null> {
  discardRetiredAblyRealtimeClientAfterSignIn();

  // The cookie is usually in place once the sign-in response resolves, so the
  // first check runs at once; the retry below covers one still settling.
  const session = await getSessionOrNull(getSession);
  if (session) {
    return session;
  }

  logWarning(
    `Session not established after ${context}, waiting for ${AUTH_SESSION_RETRY_WAIT_MS}ms`,
  );
  await waitForMs(AUTH_SESSION_RETRY_WAIT_MS);

  const retrySession = await getSessionOrNull(getSession);
  if (!retrySession) {
    logWarning(
      `Session not established after ${context}, proceeding with redirect anyway`,
    );
  }
  return retrySession ?? null;
}

/** Where an auth page sends the person once they are through. */
interface AuthPageContext {
  returnUrl?: string;
  /** A signed OAuth request. It travels as the page's own query. */
  oauthQuery?: string;
  /** The invitation whose address the next page looks up and locks. */
  invitationId?: string | undefined;
}

export interface AuthRedirectSearchParams {
  [key: string]: string | string[] | undefined;
}

/** A page's `searchParams` prop as `URLSearchParams`, repeated keys kept. */
export async function readSearchParams(
  searchParams: Promise<AuthRedirectSearchParams>,
): Promise<URLSearchParams> {
  const params = await searchParams;
  const read = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        read.append(key, item);
      }
      continue;
    }

    if (value) {
      read.set(key, value);
    }
  }

  return read;
}

/**
 * The returnUrl, or else the signed OAuth request, and the invitation; each
 * auth page passes them on to the next.
 */
export function readAuthPageContext(
  searchParams: URLSearchParams,
): AuthPageContext {
  const returnUrl = searchParams.get("returnUrl") ?? undefined;
  return {
    returnUrl,
    oauthQuery: returnUrl
      ? undefined
      : buildSignedOAuthQueryFromSearchParams(searchParams),
    invitationId: searchParams.get("invitationId") ?? undefined,
  };
}

// Typed emails travel as editable session hints, never in the query, which
// reaches server logs and analytics. An invitation travels as its id; each
// page looks up the address and locks it.
export function buildAuthPageUrl(
  path:
    | "/signin"
    | "/signup"
    | "/forgot-password"
    | "/reset-password"
    | "/reset-password/exchange",
  { returnUrl, oauthQuery, invitationId }: AuthPageContext,
): string {
  const searchParams = new URLSearchParams(oauthQuery);

  if (returnUrl) {
    searchParams.set("returnUrl", returnUrl);
  }
  if (invitationId) {
    searchParams.set("invitationId", invitationId);
  }

  const query = searchParams.toString();
  return query ? `${path}?${query}` : path;
}

/** Better Auth's `error` for an expired, used or unknown reset link. */
export const INVALID_RESET_LINK_ERROR = "INVALID_TOKEN";

/**
 * Where a dead reset link goes: the request form, which explains the link
 * expired and keeps the sign-in it started from.
 */
export function buildRequestNewResetLinkUrl(context: AuthPageContext): string {
  return appendQueryParam(
    buildAuthPageUrl("/forgot-password", context),
    "error",
    INVALID_RESET_LINK_ERROR,
  );
}

/**
 * Adds one parameter to a built auth page URL without re-serializing the
 * signed OAuth query already in it.
 */
function appendQueryParam(url: string, name: string, value: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${name}=${encodeURIComponent(value)}`;
}

// Resolution base used to validate redirect paths when `window` is unavailable
// (SSR). The `.invalid` TLD is reserved and never resolvable, so any input that
// resolves to a different origin (absolute or protocol-relative URL) is rejected
// while genuine same-origin relative paths are preserved.
const SSR_REDIRECT_ORIGIN = "https://localhost.invalid";

/**
 * `returnUrl` as a path on `origin`, or `fallback` when it leads elsewhere.
 * `origin` defaults to the page's own on the client and a reserved
 * placeholder during SSR.
 */
export function sanitizeAuthRedirectPath(
  returnUrl: string | undefined,
  fallback: string = "/",
  origin?: string,
): string {
  // `trim` also drops Unicode spaces such as U+00A0, which `new URL` would
  // keep as part of a same-origin path.
  const value = returnUrl?.trim();
  if (!value) {
    return fallback;
  }

  // Only same-origin paths survive: absolute (`https://evil`) and
  // protocol-relative (`//evil`) URLs resolve to a different origin and fall
  // back, closing the open-redirect vector. A survivor comes back as its path
  // alone: a value naming the placeholder origin must not reach the browser
  // with it, and a bare `#fragment` must leave the current page.
  const baseOrigin =
    origin ??
    (typeof window !== "undefined"
      ? window.location.origin
      : SSR_REDIRECT_ORIGIN);

  try {
    const parsedUrl = new URL(value, baseOrigin);
    if (parsedUrl.origin !== baseOrigin) {
      return fallback;
    }
    // `/.//evil` stays on this origin, but its pathname is `//evil`.
    // `new URL` and `location.replace` both read that as another host.
    const path = parsedUrl.pathname + parsedUrl.search + parsedUrl.hash;
    return new URL(path, baseOrigin).origin === baseOrigin ? path : fallback;
  } catch {
    return fallback;
  }
}

export function getAbsoluteRedirectUrlForOrigin(
  origin: string,
  returnUrl: string | undefined,
  fallback: string = "/",
): string {
  return new URL(sanitizeAuthRedirectPath(returnUrl, fallback, origin), origin)
    .href;
}

/**
 * Absolute callback/redirect URL for `authClient` when Better Auth runs on Core.
 *
 * Relative paths resolve against the auth-server origin (e.g. `api.preprod…`),
 * so `/chat` becomes `https://api.preprod…/chat` instead of the web app.
 */
export function getAbsoluteAuthRedirectUrl(
  returnUrl: string | undefined,
  fallback: string = "/",
): string {
  return getAbsoluteRedirectUrlForOrigin(
    window.location.origin,
    returnUrl,
    fallback,
  );
}

/**
 * Builds an absolute auth callback URL for Better Auth `callbackURL` /
 * `newUserCallbackURL` (social, credential).
 *
 * The result is an **absolute** URL anchored to the current web origin. This
 * matters when the browser `authClient` targets the Core Better Auth instance
 * (a different origin, e.g. `api.preprod.sokosumi.com`): Better Auth resolves a
 * relative `callbackURL` against the auth-server origin, so a bare
 * `/auth/callback/signin` would both land on the Core domain and collide with
 * Core's own `/auth/callback/:provider` route — surfacing as `state_not_found`.
 * Anchoring to `window.location.origin` (already a trusted origin) sends the
 * user back to the web app after the OAuth callback completes.
 */
function buildAuthCallbackUrl(
  path: string,
  provider: AuthMethodId,
  returnUrl?: string,
): string {
  const params = new URLSearchParams({ provider });
  if (returnUrl) {
    params.set("returnUrl", sanitizeAuthRedirectPath(returnUrl, "/"));
  }
  return `${window.location.origin}${path}?${params.toString()}`;
}

/**
 * Better Auth `errorCallbackURL` for social sign-in: the page the person
 * started on, which explains the `error` Better Auth appends. Without it a
 * failure lands on Core's bare error page. `pathname` sends
 * the failure to another auth page with the same query instead, for a page
 * that would only start the sign-in again.
 */
function buildAuthErrorCallbackUrl(pathname?: string): string {
  const url = new URL(window.location.href);
  if (pathname) {
    url.pathname = pathname;
  }
  for (const key of AUTH_ERROR_QUERY_KEYS) {
    url.searchParams.delete(key);
  }
  url.hash = "";
  return url.href;
}

/**
 * Where Better Auth sends a social sign-in back to: Web's callback for an
 * account it knew, for one it just created, and for an error.
 * `errorPathname` sends the error to another auth page (see
 * `buildAuthErrorCallbackUrl`).
 */
export function buildSocialCallbackUrls(
  provider: AuthMethodId,
  returnUrl: string | undefined,
  errorPathname?: string,
) {
  return {
    callbackURL: buildAuthCallbackUrl(
      "/auth/callback/signin",
      provider,
      returnUrl,
    ),
    newUserCallbackURL: buildAuthCallbackUrl(
      "/auth/callback/signup",
      provider,
      returnUrl,
    ),
    errorCallbackURL: buildAuthErrorCallbackUrl(errorPathname),
  };
}

function normalizeOAuthQueryValue(key: string, value: string): string {
  // Better Auth signs with standard base64. A `+` that reaches the query
  // unescaped parses as a space under form-style parsing. Restore the
  // signature before serializing it back to `%2B`.
  return key === "sig" ? value.replaceAll(" ", "+") : value;
}

export function serializeOAuthSearchParams(
  searchParams: URLSearchParams,
): string {
  const normalizedSearchParams = new URLSearchParams();

  for (const [key, value] of searchParams.entries()) {
    normalizedSearchParams.append(key, normalizeOAuthQueryValue(key, value));
  }

  return normalizedSearchParams.toString();
}

export function buildSignedOAuthQueryFromSearchParams(
  searchParams: Pick<URLSearchParams, "has" | "getAll" | "entries">,
): string | undefined {
  if (
    !searchParams.has("client_id") ||
    !searchParams.has("exp") ||
    !searchParams.has("sig")
  ) {
    return undefined;
  }

  const signedParameterNames = new Set(
    searchParams.getAll(SIGNED_OAUTH_QUERY_PARAMETER_NAMES_KEY),
  );
  const signedSearchParams = new URLSearchParams();

  for (const [key, value] of searchParams.entries()) {
    const isSignedParameter =
      signedParameterNames.size === 0 ||
      key === "sig" ||
      key === SIGNED_OAUTH_QUERY_PARAMETER_NAMES_KEY ||
      signedParameterNames.has(key);

    if (isSignedParameter && !AUTH_REDIRECT_EXCLUDED_QUERY_KEYS.has(key)) {
      signedSearchParams.append(key, value);
    }
  }

  return serializeOAuthSearchParams(signedSearchParams);
}

/**
 * The signed request asks the person to sign in again (`prompt=login`, or a
 * `max_age`), even when they already have a session.
 */
export function oauthRequestRequiresSignIn(oauthQuery: string): boolean {
  return (
    new URLSearchParams(oauthQuery).has("max_age") ||
    hasOAuthPrompt(oauthQuery, "login")
  );
}

/** Where the native Sokosumi app (`apps/apple`) takes its OAuth redirect. */
const APPLE_APP_OAUTH_CALLBACK_PATH = "/auth/apple/callback";

/**
 * The signed request comes from the native Sokosumi app, whose sign-in sheet
 * forgets everything once it closes. Its people register on the website, so
 * the account goes through the website's onboarding, then sign in from the app.
 */
export function oauthRequestSignsUpOnWebsite(oauthQuery: string): boolean {
  const redirectUri = new URLSearchParams(oauthQuery).get("redirect_uri");
  return (
    URL.parse(redirectUri ?? "")?.pathname === APPLE_APP_OAUTH_CALLBACK_PATH
  );
}

/**
 * Less of the signed request's life is left than a new sign-in or sign-up
 * takes. Core signs a request for ten minutes (`exp`, in seconds, from its
 * `codeExpiresIn`) and refuses it afterwards.
 */
const OAUTH_REQUEST_MIN_REMAINING_MS = 2 * 60_000;

export function oauthRequestExpiresSoon(oauthQuery: string): boolean {
  return !(
    oauthRequestExpiresAt(oauthQuery) - Date.now() >
    OAUTH_REQUEST_MIN_REMAINING_MS
  );
}

/**
 * How long past `exp` a request still goes to Core, whose clock may lag this
 * one. Calling it expired early would turn away a request Core still accepts.
 */
const OAUTH_REQUEST_CLOCK_SKEW_MS = 30_000;

/**
 * The signed request is past its `exp`, beyond the clock-skew margin, so Core
 * refuses it.
 */
export function oauthRequestHasExpired(oauthQuery: string): boolean {
  const expirations = new URLSearchParams(oauthQuery).getAll("exp");
  // This shortcut only recognizes the integer seconds Core issues. Missing,
  // ambiguous or malformed expiry still needs Core's request validation.
  if (expirations.length !== 1 || !/^[1-9]\d*$/.test(expirations[0] ?? "")) {
    return false;
  }
  const expiresAt = oauthRequestExpiresAt(oauthQuery);
  return (
    Number.isSafeInteger(expiresAt) &&
    Number.isFinite(new Date(expiresAt).getTime()) &&
    Date.now() > expiresAt + OAUTH_REQUEST_CLOCK_SKEW_MS
  );
}

function oauthRequestExpiresAt(oauthQuery: string): number {
  return Number(new URLSearchParams(oauthQuery).get("exp")) * 1000;
}

function hasOAuthPrompt(oauthQuery: string, prompt: string): boolean {
  return (
    new URLSearchParams(oauthQuery)
      .get("prompt")
      ?.split(" ")
      .includes(prompt) ?? false
  );
}

/**
 * The signed request comes from a product's "Create account"
 * (`prompt=create`).
 */
export function oauthRequestAsksForNewAccount(oauthQuery: string): boolean {
  return hasOAuthPrompt(oauthQuery, "create");
}

/** A product whose Log in and Register wear its own look. */
export type OAuthRequestBrand = "cmo";

const CMO_CALLBACK_PATH = "/api/auth/callback/sokosumi";

/**
 * The look the signed request's product gets: CMO.xyz for CMO web sign-ins
 * (whose callback lives on cmo.xyz or local CMO) and for third-party CMO.xyz
 * MCP OAuth clients requesting only `cmo:mcp` without Sokosumi scopes.
 */
export function oauthRequestBrand(
  oauthQuery: string,
): OAuthRequestBrand | undefined {
  const params = new URLSearchParams(oauthQuery);
  if (isCmoMcpOnlyOAuthScope(params.get("scope"))) {
    return "cmo";
  }
  const redirect = URL.parse(params.get("redirect_uri") ?? "");
  if (redirect?.pathname !== CMO_CALLBACK_PATH) {
    return undefined;
  }
  const host = redirect.hostname;
  return host === "cmo.xyz" || host.endsWith(".cmo.xyz") || host === "localhost"
    ? "cmo"
    : undefined;
}

/**
 * The product a sign-in page names in its tab title and cookie notice: the
 * one the person is signing in to.
 */
export function authProductName(brand: OAuthRequestBrand | undefined): string {
  return brand === "cmo" ? "CMO.XYZ" : "Sokosumi";
}

/**
 * Where a finished sign-in or sign-up goes: the page's returnUrl, or else back
 * into the OAuth request the page carries.
 */
export function readAuthReturnUrl(
  searchParams: URLSearchParams,
): string | undefined {
  // An empty returnUrl counts as none; `readAuthPageContext` drops it too.
  return (
    searchParams.get("returnUrl") ||
    buildOAuthResumeUrlFromSearchParams(searchParams)
  );
}

/**
 * Where a person with an OAuth request goes when a sign-in leaves the page
 * (a social sign-in the OAuth provider did not answer): the
 * sign-in page with the signed request as its own query. Arriving there signed
 * in hands the request back to the provider. Explicit reauthentication resumes
 * at consent, whose provider endpoint checks that the new session satisfies
 * the signed request before clearing its login prompt or maximum age.
 */
function buildOAuthResumeUrlFromSearchParams(
  searchParams: URLSearchParams,
): string | undefined {
  const oauthQuery = buildSignedOAuthQueryFromSearchParams(searchParams);
  if (!oauthQuery) return undefined;

  if (oauthRequestRequiresSignIn(oauthQuery)) {
    return `/oauth/consent?${oauthQuery}`;
  }

  return buildAuthPageUrl("/signin", { oauthQuery });
}

/**
 * Core's OAuth provider refused the signed OAuth request the page carries: it
 * is older than ten minutes, or it was altered. Retrying cannot succeed; the
 * person has to start again from the product that sent them.
 */
export function isRejectedOAuthRequestError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "error" in error &&
    error.error === "invalid_signature"
  );
}
