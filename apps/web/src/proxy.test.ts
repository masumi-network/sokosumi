import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CROSS_ORIGIN_OPENER_POLICY,
  documentSecurityHeaders,
} from "@/config/document-security-headers";

const getSessionCookieMock = vi.fn();
const getEnvSecretsMock = vi.fn();

vi.mock("better-auth/cookies", () => ({
  getSessionCookie: (...args: unknown[]) => getSessionCookieMock(...args),
}));

vi.mock("@/config/env.secrets", () => ({
  getEnvSecrets: () => getEnvSecretsMock(),
}));

describe("proxy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEnvSecretsMock.mockReturnValue({
      MAINTENANCE_MODE: false,
      NETWORK: "Preprod",
      VERCEL_GIT_COMMIT_REF: "codex/evaluate-cookie-prefix-usage",
      VERCEL_ENV: "preview",
      VERCEL_URL: "https://sokosumi-app-preprod-abc123.vercel.app",
    });
    getSessionCookieMock.mockReturnValue("session-token");
  });

  it.each([
    "/n/weekly/archive",
    "/n/weekly/p/hello",
    "/n/weekly",
    "/n/weekly/embed",
  ])("serves public newsletter pages without a session: %s", async (path) => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    getSessionCookieMock.mockReturnValue(null);
    const response = await proxy(
      new NextRequest(`https://app.example.com${path}`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(getSessionCookieMock).not.toHaveBeenCalled();
  });

  it.each(["/bots/seo-bot"])(
    "serves the crawler info page without a session: %s",
    async (path) => {
      const { NextRequest } = await import("next/server");
      const { proxy } = await import("./proxy");
      getSessionCookieMock.mockReturnValue(null);
      const response = await proxy(
        new NextRequest(`https://app.example.com${path}`),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(getSessionCookieMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["/n/weekly/embed", null],
    ["/n/weekly/embed/", null],
    ["/n/weekly", "DENY"],
    ["/n/weekly/archive", "DENY"],
    ["/n/weekly/p/hello", "DENY"],
    ["/n/weekly/embed/child", "DENY"],
    ["/n/weekly/other/embed", "DENY"],
  ])(
    "preserves route-specific framing headers in proxy: %s",
    async (path, framing) => {
      const { NextRequest } = await import("next/server");
      const { proxy } = await import("./proxy");
      getSessionCookieMock.mockReturnValue(null);
      const response = await proxy(
        new NextRequest(`https://app.example.com${path}`),
      );
      expect(response.headers.get("X-Frame-Options")).toBe(framing);
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Content-Security-Policy")).toBeNull();
    },
  );

  it("keeps neighbouring authenticated paths protected", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    getSessionCookieMock.mockReturnValue(null);
    const response = await proxy(
      new NextRequest("https://app.example.com/newsletter/settings"),
    );
    expect(response.status).toBe(307);
    expect(getSessionCookieMock).toHaveBeenCalledOnce();
  });

  it.each([
    "/seo/connections/callback",
    "/seo/connections/return",
    "/composio/callback",
    "/zernio/callback",
    "/composio/handoff",
  ])(
    "keeps OAuth return documents out of sign-in URLs after session expiry: %s",
    async (path) => {
      const { NextRequest } = await import("next/server");
      const { proxy } = await import("./proxy");
      getSessionCookieMock.mockReturnValue(null);
      const response = await proxy(
        new NextRequest(
          `https://preprod.sokosumi.com${path}?session_uri=one-use-secret`,
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(getSessionCookieMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    "/seo",
    "/seo/connections",
    "/seo/connections/callback/extra",
    "/seo/connections/return-extra",
    "/composio",
    "/composio/callback/extra",
    "/composio/handoff-extra",
    "/personal-assistant/integrations/verify",
  ])(
    "keeps neighboring pages and the bot verifier protected: %s",
    async (path) => {
      const { NextRequest } = await import("next/server");
      const { proxy } = await import("./proxy");
      getSessionCookieMock.mockReturnValue(null);
      const response = await proxy(
        new NextRequest(`https://preprod.sokosumi.com${path}`),
      );
      expect(response.status).toBe(307);
      expect(getSessionCookieMock).toHaveBeenCalledOnce();
    },
  );

  it.each([
    "session_uri=one-use-secret",
    "session_uri=one-use-secret&returnUrl=https%3A%2F%2Fevil.example",
  ])(
    "relays a raw managed verifier return before sign-in: %s",
    async (query) => {
      const { NextRequest } = await import("next/server");
      const { proxy } = await import("./proxy");
      getSessionCookieMock.mockReturnValue(null);
      const response = await proxy(
        new NextRequest(
          `https://preprod.sokosumi.com/personal-assistant/integrations/verify?${query}`,
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      const destination = new URL(
        response.headers.get("x-middleware-rewrite") ??
          "https://missing.invalid",
      );
      expect(destination.origin).toBe("https://preprod.sokosumi.com");
      expect(destination.pathname).toBe("/composio/callback");
      expect(destination.searchParams.get("session_uri")).toBe(
        "one-use-secret",
      );
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(response.headers.get("Cross-Origin-Opener-Policy")).toBe(
        CROSS_ORIGIN_OPENER_POLICY,
      );
      expect(getSessionCookieMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["GET", ""],
    ["GET", "session_uri="],
    ["GET", "session_uri=%20%20"],
    ["GET", "session_uri=first&session_uri=second"],
    ["GET", "session_uri=one-use&botId="],
    ["GET", "session_uri=one-use&botId=invalid"],
    ["GET", "session_uri=one-use&botId=first&botId=second"],
    ["GET", "session_uri=one-use&__sokosumi_owner_verification="],
    ["GET", "session_uri=one-use&__sokosumi_owner_verification=1"],
    [
      "GET",
      "session_uri=one-use&__sokosumi_owner_verification=&__sokosumi_owner_verification=1",
    ],
    ["POST", "session_uri=one-use"],
  ])(
    "keeps explicit or malformed owner returns authenticated: %s %s",
    async (method, query) => {
      const { NextRequest } = await import("next/server");
      const { proxy } = await import("./proxy");
      getSessionCookieMock.mockReturnValue(null);
      const response = await proxy(
        new NextRequest(
          `https://preprod.sokosumi.com/personal-assistant/integrations/verify?${query}`,
          { method },
        ),
      );
      expect(response.status).toBe(307);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      expect(getSessionCookieMock).toHaveBeenCalledOnce();
    },
  );

  it("does not rewrite an authenticated owner-verification reentry", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    const response = await proxy(
      new NextRequest(
        "https://preprod.sokosumi.com/personal-assistant/integrations/verify?session_uri=one-use&__sokosumi_owner_verification=1",
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    expect(getSessionCookieMock).toHaveBeenCalledOnce();
  });

  it("checks the session cookie using the preview commit ref", async () => {
    const { NextRequest, NextResponse } = await import("next/server");
    const { proxy } = await import("./proxy");
    const request = new NextRequest(
      "https://sokosumi-app-preprod-git-codex-evaluate-cookie-prefix-usage.preview.sokosumi.com/dashboard?tab=overview",
    );

    const response = await proxy(request);

    expect(getSessionCookieMock).toHaveBeenCalledWith(request, {
      cookiePrefix:
        "sokosumi-preview-preprod-codex-evaluate-cookie-prefix-usage",
    });
    expect(response).toBeInstanceOf(NextResponse);
    expect(response?.headers.get("Cross-Origin-Opener-Policy")).toBe(
      CROSS_ORIGIN_OPENER_POLICY,
    );
  });

  it("edge-redirects anonymous / to /signin with returnUrl without running the app shell", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    getSessionCookieMock.mockReturnValue(null);
    const request = new NextRequest(
      "https://sokosumi-app-preprod-git-codex-evaluate-cookie-prefix-usage.preview.sokosumi.com/",
    );

    const response = await proxy(request);

    expect(response?.status).toBe(307);
    expect(response?.headers.get("location")).toBe(
      "https://sokosumi-app-preprod-git-codex-evaluate-cookie-prefix-usage.preview.sokosumi.com/signin?returnUrl=%2F",
    );
    expect(response?.headers.get("Cross-Origin-Opener-Policy")).toBe(
      CROSS_ORIGIN_OPENER_POLICY,
    );
    expect(getSessionCookieMock).toHaveBeenCalledTimes(1);
  });

  it("serves the push service worker without a session", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    const { NOTIFICATION_SERVICE_WORKER_URL } = await import(
      "@/lib/utils/notification-service-worker"
    );
    getSessionCookieMock.mockReturnValue(null);
    // Built from the app's constant, so renaming the worker without updating
    // `EXCLUDED_PATHS` fails here instead of in production.
    const request = new NextRequest(
      `https://sokosumi-app-preprod-git-codex-evaluate-cookie-prefix-usage.preview.sokosumi.com${NOTIFICATION_SERVICE_WORKER_URL}`,
    );

    const response = await proxy(request);

    // A worker script fetch fails on a redirect, so gating this path would
    // strand readers on the worker version they already installed.
    expect(response?.status).not.toBe(307);
    expect(getSessionCookieMock).not.toHaveBeenCalled();
  });

  it("serves every worker import without a session", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    const { NOTIFICATION_SERVICE_WORKER_URL } = await import(
      "@/lib/utils/notification-service-worker"
    );
    // Read out of the worker's own `importScripts` call, so moving the
    // catalog without updating `EXCLUDED_PATHS` fails here. This one fails
    // harder than the worker's own path: an import that redirects throws, so
    // worker evaluation fails and the reader gets no push worker at all.
    const imported = [
      ...readFileSync(
        join(process.cwd(), "public", NOTIFICATION_SERVICE_WORKER_URL),
        "utf8",
      ).matchAll(/importScripts\("([^"]*)"\);/g),
    ].map((match) => match[1]);
    expect(imported).toHaveLength(2);
    getSessionCookieMock.mockReturnValue(null);
    for (const path of imported) {
      const request = new NextRequest(
        `https://sokosumi-app-preprod-git-codex-evaluate-cookie-prefix-usage.preview.sokosumi.com${path}`,
      );

      const response = await proxy(request);

      expect(response?.status).not.toBe(307);
    }
    expect(getSessionCookieMock).not.toHaveBeenCalled();
  });

  it("passes Sentry tunnel posts through without a session", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    const { SENTRY_TUNNEL_PATH } = await import("@/config/sentry-tunnel");
    getSessionCookieMock.mockReturnValue(null);
    // A redirect keeps the POST, so the report lands on /signin as a 405.
    const response = await proxy(
      new NextRequest(
        `https://app.example.com${SENTRY_TUNNEL_PATH}?o=4509292861325312&p=4509292868010064`,
        { method: "POST" },
      ),
    );

    expect(response?.status).toBe(200);
    expect(response?.headers.get("location")).toBeNull();
    expect(getSessionCookieMock).not.toHaveBeenCalled();
  });

  it("serves .well-known documents without a session", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    const { APPLE_APP_SITE_ASSOCIATION_PATH } = await import(
      "@/config/apple-app-site-association"
    );
    const { CORE_OAUTH_AUTHORIZATION_SERVER_WELL_KNOWN_PATH } = await import(
      "@/lib/auth/oauth-issuer-well-known.server"
    );
    getSessionCookieMock.mockReturnValue(null);
    // Apple's CDN and OAuth clients fetch these with no cookie, and Apple
    // rejects an association file that answers with a redirect.
    for (const path of [
      APPLE_APP_SITE_ASSOCIATION_PATH,
      CORE_OAUTH_AUTHORIZATION_SERVER_WELL_KNOWN_PATH,
    ]) {
      const response = await proxy(
        new NextRequest(`https://app.example.com${path}`),
      );

      expect(response?.status).toBe(200);
      expect(response?.headers.get("location")).toBeNull();
    }
    expect(getSessionCookieMock).not.toHaveBeenCalled();
  });

  it("serves the Apple app callback page without a session", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    getSessionCookieMock.mockReturnValue(null);

    const response = await proxy(
      new NextRequest(
        "https://app.example.com/auth/apple/callback?code=c&state=s",
      ),
    );

    expect(response?.status).toBe(200);
    expect(getSessionCookieMock).not.toHaveBeenCalled();
  });

  it("keeps serving the Apple app site association during maintenance", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    const { APPLE_APP_SITE_ASSOCIATION_PATH } = await import(
      "@/config/apple-app-site-association"
    );
    getEnvSecretsMock.mockReturnValue({
      MAINTENANCE_MODE: true,
      NETWORK: "Mainnet",
      VERCEL_GIT_COMMIT_REF: "main",
      VERCEL_ENV: "production",
      VERCEL_URL: "https://app.example.com",
    });
    getSessionCookieMock.mockReturnValue(null);

    const response = await proxy(
      new NextRequest(
        `https://app.example.com${APPLE_APP_SITE_ASSOCIATION_PATH}`,
      ),
    );

    // A redirect here would make Apple's CDN drop the association, and the
    // app's sign-in would keep failing after maintenance ends.
    expect(response?.status).toBe(200);
    expect(response?.headers.get("location")).toBeNull();
  });

  it("edge-redirects anonymous Welcome with leftover query to /signin preserving returnUrl", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    getSessionCookieMock.mockReturnValue(null);
    const request = new NextRequest(
      "https://sokosumi-app-preprod-git-codex-evaluate-cookie-prefix-usage.preview.sokosumi.com/?dm=new",
    );

    const response = await proxy(request);

    expect(response?.status).toBe(307);
    expect(response?.headers.get("location")).toBe(
      "https://sokosumi-app-preprod-git-codex-evaluate-cookie-prefix-usage.preview.sokosumi.com/signin?returnUrl=%2F%3Fdm%3Dnew",
    );
    expect(response?.headers.get("Cross-Origin-Opener-Policy")).toBe(
      CROSS_ORIGIN_OPENER_POLICY,
    );
    expect(getSessionCookieMock).toHaveBeenCalledTimes(1);
  });

  it("edge-redirects authenticated / to /chat with its query string and no body", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    const request = new NextRequest(
      "https://app.example.com/?notice=room-unavailable&filter=a&filter=b",
    );

    const response = await proxy(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://app.example.com/chat?notice=room-unavailable&filter=a&filter=b",
    );
    expect(await response.text()).toBe("");
    for (const { key, value } of documentSecurityHeaders({
      includeHsts: false,
    })) {
      expect(response.headers.get(key)).toBe(value);
    }
  });

  it("serves /chat itself without redirecting (no redirect loop)", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");

    const response = await proxy(
      new NextRequest("https://app.example.com/chat"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-pathname")).toBe("/chat");
  });

  it("sets a session join cookie on /join/:token without requiring a session", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    const { PENDING_ORGANIZATION_JOIN_COOKIE_NAME } = await import(
      "@/lib/pending-organization-join-cookie"
    );
    getSessionCookieMock.mockReturnValue(null);
    const request = new NextRequest(
      "https://sokosumi-app-preprod-git-codex-evaluate-cookie-prefix-usage.preview.sokosumi.com/join/join_token_1",
    );

    const response = await proxy(request);
    const setCookie = [
      ...response.headers.getSetCookie(),
      response.headers.get("set-cookie") ?? "",
    ].join("\n");

    expect(setCookie).toContain(PENDING_ORGANIZATION_JOIN_COOKIE_NAME);
    expect(setCookie).toContain("join_token_1");
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).not.toMatch(/Max-Age=/i);
    expect(getSessionCookieMock).not.toHaveBeenCalled();
  });

  it("sets every document security header on the protected-route sign-in redirect", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    getSessionCookieMock.mockReturnValue(null);
    const request = new NextRequest("https://app.example.com/tasks");

    const response = await proxy(request);

    expect(response?.status).toBe(307);
    for (const { key, value } of documentSecurityHeaders({
      includeHsts: false,
    })) {
      expect(response?.headers.get(key)).toBe(value);
    }
  });

  it("sets the document security headers on the maintenance redirect", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    getEnvSecretsMock.mockReturnValue({
      MAINTENANCE_MODE: true,
      NETWORK: "Preprod",
      VERCEL_GIT_COMMIT_REF: "main",
      VERCEL_ENV: "production",
      VERCEL_URL: "https://app.example.com",
    });
    const request = new NextRequest("https://app.example.com/tasks");

    const response = await proxy(request);

    expect(response?.status).toBe(307);
    for (const { key, value } of documentSecurityHeaders({
      includeHsts: true,
    })) {
      expect(response?.headers.get(key)).toBe(value);
    }
    expect(response?.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
  });

  it.each(["/reset-password", "/reset-password/exchange"])(
    "sets Referrer-Policy: no-referrer on %s",
    async (path) => {
      const { NextRequest } = await import("next/server");
      const { proxy } = await import("./proxy");
      getSessionCookieMock.mockReturnValue(null);

      const response = await proxy(
        new NextRequest(`https://app.example.com${path}`),
      );

      expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    },
  );

  it("clears the Preprod cookie on a real navigation to /billing", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");
    const request = new NextRequest("https://app.example.com/billing", {
      headers: {
        cookie:
          "sokosumi_network=preprod%3A11111111-1111-4111-8111-111111111111; other=1",
      },
    });

    const response = await proxy(request);

    expect(response.headers.get("set-cookie")).toContain("sokosumi_network=;");
    expect(response.headers.get("x-middleware-request-cookie")).not.toContain(
      "sokosumi_network=",
    );
    expect(response.headers.get("x-middleware-request-cookie")).toContain(
      "other=1",
    );
  });

  it.each([
    ["next-router-prefetch", "1"],
    ["next-router-segment-prefetch", "/_tree"],
    ["purpose", "prefetch"],
    ["sec-purpose", "prefetch"],
  ])(
    "never clears the Preprod cookie on a /billing prefetch (%s)",
    async (header, value) => {
      const { NextRequest } = await import("next/server");
      const { proxy } = await import("./proxy");
      const request = new NextRequest("https://app.example.com/billing", {
        headers: {
          cookie:
            "sokosumi_network=preprod%3A11111111-1111-4111-8111-111111111111",
          [header]: value,
        },
      });

      const response = await proxy(request);

      expect(response.headers.get("set-cookie")).toBeNull();
    },
  );

  it("leaves the cookie untouched on /billing?network=preprod and on Mainnet", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("./proxy");

    const preprodQueryResponse = await proxy(
      new NextRequest("https://app.example.com/billing?network=preprod", {
        headers: {
          cookie:
            "sokosumi_network=preprod%3A11111111-1111-4111-8111-111111111111",
        },
      }),
    );
    expect(preprodQueryResponse.headers.get("set-cookie")).toBeNull();

    const mainnetResponse = await proxy(
      new NextRequest("https://app.example.com/billing"),
    );
    expect(mainnetResponse.headers.get("set-cookie")).toBeNull();
  });
});
