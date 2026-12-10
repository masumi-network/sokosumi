import { type NextRequest, NextResponse } from "next/server";

import { APPLE_APP_SITE_ASSOCIATION_PATH } from "@/config/apple-app-site-association";
import { applyDocumentSecurityHeaders } from "@/config/document-security-headers";
import { getEnvSecrets } from "@/config/env.secrets";
import {
  PUSH_WORKER_MESSAGES_PATH,
  PUSH_WORKER_RENEWAL_PATH,
} from "@/config/push-worker-assets";
import { SENTRY_TUNNEL_PATH } from "@/config/sentry-tunnel";
import { hasSessionCookie } from "@/lib/auth/session-cookie";
import {
  COMPOSIO_BOT_VERIFIER_PATH,
  COMPOSIO_CALLBACK_PATH,
  COMPOSIO_MANAGED_RETURN_PATH,
  COMPOSIO_OWNER_VERIFICATION_PARAM,
} from "@/lib/composio/oauth-popup-protocol";
import {
  NETWORK_COOKIE_NAME,
  PREPROD,
  readNetworkChoice,
} from "@/lib/network/network-choice";
import {
  applyPendingOrganizationJoinCookie,
  joinTokenFromJoinPath,
} from "@/lib/pending-organization-join-cookie";
import { SOKO_BOT_ID_PARAM } from "@/lib/soko-bot/bot-id-param";

const EXCLUDED_PATHS = [
  // Documents other systems fetch with no cookie: Apple's CDN reads the app
  // site association and rejects a redirect, and OAuth clients read the
  // authorization server metadata.
  "/.well-known/",
  "/auth/",
  "/signin",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/accept-invitation",
  "/join/",
  "/share/",
  "/n/",
  "/health",
  // The crawler info page: site owners and Cloudflare read it with no session.
  "/bots/",
  "/robots.txt",
  "/sitemap.xml",
  "/manifest.json",
  "/manifest.webmanifest",
  "/favicon.ico",
  "/apple-touch-icon",
  // The push service worker. The browser re-fetches it to check for updates,
  // and a redirect fails a worker script fetch, so a reader whose session
  // cookie expired would keep the worker version they installed.
  //
  // Spelled out rather than imported as `NOTIFICATION_SERVICE_WORKER_URL`: that
  // constant sits in a module that imports zod and the notification schema, and
  // the proxy runs on every request. `proxy.test.ts` builds the URL from the
  // constant, so a rename fails there rather than silently here.
  "/ably-push-sw.js",
  // The catalog that worker imports. An imported script fetch fails on a
  // redirect exactly as the worker's own does, and it fails harder: the
  // import throws, so worker evaluation fails and the reader is left with no
  // push worker at all. `proxy.test.ts` reads this path out of the worker's
  // `importScripts` call, so a move fails there rather than silently here.
  PUSH_WORKER_MESSAGES_PATH,
  PUSH_WORKER_RENEWAL_PATH,
  // Sentry reports from the browser, signed in or not. A redirect would send
  // the POST on to `/signin`, which answers 405 and drops the report.
  SENTRY_TUNNEL_PATH,
  "/maintenance",
];

// Consent documents contain no workspace data. Their server actions still
// require the authenticated initiating viewer and workspace. Match exactly so
// callback credentials cannot enter a sign-in URL after a session expires.
const OAUTH_CONNECTION_DOCUMENT_PATHS = new Set([
  COMPOSIO_MANAGED_RETURN_PATH,
  "/seo/connections/return",
  "/composio/callback",
  "/zernio/callback",
  "/composio/handoff",
]);

function isPrefetchRequest(request: NextRequest): boolean {
  const h = request.headers;
  return (
    h.has("next-router-prefetch") ||
    h.has("next-router-segment-prefetch") ||
    h.get("purpose") === "prefetch" ||
    h.get("sec-purpose")?.includes("prefetch") === true
  );
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const searchParams = request.nextUrl.search;
  const env = getEnvSecrets();
  const securityHeaderOptions = {
    includeHsts: env.VERCEL_ENV === "production",
  };

  const isMaintenanceMode = env.MAINTENANCE_MODE;
  if (isMaintenanceMode) {
    if (pathname.startsWith("/api")) {
      const maintenanceApiResponse = NextResponse.json(
        { error: "Service is under maintenance" },
        { status: 503 },
      );
      applyDocumentSecurityHeaders(
        maintenanceApiResponse,
        securityHeaderOptions,
      );
      return maintenanceApiResponse;
    }
    // The association file stays up: Apple's CDN re-reads it, and a redirect
    // would leave the Apple app unable to sign in after maintenance ends.
    if (
      pathname !== "/maintenance" &&
      pathname !== APPLE_APP_SITE_ASSOCIATION_PATH
    ) {
      const maintenanceRedirect = NextResponse.redirect(
        new URL("/maintenance", request.url),
      );
      applyDocumentSecurityHeaders(maintenanceRedirect, securityHeaderOptions);
      return maintenanceRedirect;
    }
  }

  const resetBillingNetwork =
    request.method === "GET" &&
    (pathname === "/billing" || pathname.startsWith("/billing/")) &&
    !isPrefetchRequest(request) &&
    request.nextUrl.searchParams.get("network") !== PREPROD &&
    hasSessionCookie(request) &&
    readNetworkChoice(request.headers.get("cookie")) !== null;

  let response: NextResponse;
  if (resetBillingNetwork) {
    const requestHeaders = new Headers(request.headers);
    const strippedCookie = request.headers
      .get("cookie")
      ?.split(";")
      .map((part) => part.trim())
      .filter((part) => part && !part.startsWith(`${NETWORK_COOKIE_NAME}=`))
      .join("; ");
    if (strippedCookie) requestHeaders.set("cookie", strippedCookie);
    else requestHeaders.delete("cookie");
    response = NextResponse.next({ request: { headers: requestHeaders } });
    response.cookies.delete({ name: NETWORK_COOKIE_NAME, path: "/" });
  } else {
    response = NextResponse.next();
  }
  response.headers.set("x-pathname", pathname);
  if (pathname !== "/zernio/callback") {
    response.headers.set("x-search-params", searchParams);
  }
  applyDocumentSecurityHeaders(response, {
    ...securityHeaderOptions,
    pathname,
  });

  // Persist `/join/:token` on the response (not an RSC cookies().set).
  const joinToken = joinTokenFromJoinPath(pathname);
  if (joinToken) {
    applyPendingOrganizationJoinCookie(
      response.cookies,
      joinToken,
      request.nextUrl.protocol === "https:",
    );
  }

  // Skip session check for excluded paths (but still set headers above)
  const sessionUris = request.nextUrl.searchParams.getAll("session_uri");
  if (
    request.method === "GET" &&
    pathname === COMPOSIO_BOT_VERIFIER_PATH &&
    sessionUris.length === 1 &&
    sessionUris[0]?.trim() &&
    !request.nextUrl.searchParams.has(SOKO_BOT_ID_PARAM) &&
    !request.nextUrl.searchParams.has(COMPOSIO_OWNER_VERIFICATION_PARAM)
  ) {
    const callback = request.nextUrl.clone();
    callback.pathname = COMPOSIO_CALLBACK_PATH;
    const relay = NextResponse.rewrite(callback);
    applyDocumentSecurityHeaders(relay, {
      ...securityHeaderOptions,
      pathname: COMPOSIO_CALLBACK_PATH,
    });
    relay.headers.set("Cache-Control", "no-store");
    relay.headers.set("Referrer-Policy", "no-referrer");
    return relay;
  }
  if (
    OAUTH_CONNECTION_DOCUMENT_PATHS.has(pathname) ||
    EXCLUDED_PATHS.some((path) => pathname.startsWith(path))
  ) {
    return response;
  }

  if (!hasSessionCookie(request)) {
    const currentUrl = pathname + searchParams;
    const returnUrl = encodeURIComponent(currentUrl);
    const signInRedirect = NextResponse.redirect(
      new URL(`/signin?returnUrl=${returnUrl}`, request.url),
    );
    applyDocumentSecurityHeaders(signInRedirect, securityHeaderOptions);
    return signInRedirect;
  }

  // Home lives at /chat. Redirecting here sends a bodiless 307; a page-level
  // redirect() under PPR streamed a 200 with the whole app shell first.
  if (pathname === "/") {
    const chatRedirect = NextResponse.redirect(
      new URL(`/chat${searchParams}`, request.url),
    );
    applyDocumentSecurityHeaders(chatRedirect, securityHeaderOptions);
    return chatRedirect;
  }

  // Workspace gate (not ready → /setup) is enforced server-side in
  // AuthenticatedAppFrame via Core workspace access.

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - api (API routes)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - images directory in /public (public static images)
     * - icons directory in /public (public static brand SVGs)
     * - legal directory in /public (public static legal documents)
     * - js directory in /public (public static js files)
     */
    "/((?!api|_next/static|_next/image|images|icons|public|legal|js).*)",
  ],
};
