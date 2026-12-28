import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { test } from "vitest";

import {
  buildAuthorizationUrl,
  createPkcePair,
  exchangeAuthorizationCode,
  openInBrowser,
  parseOAuthCallback,
  refreshAccessToken,
} from "../../src/auth/oauth.js";

interface FetchRequest {
  url: RequestInfo | URL;
  options?: RequestInit;
}

test("creates a PKCE verifier and matching S256 challenge", () => {
  const pair = createPkcePair();
  const expectedChallenge = createHash("sha256")
    .update(pair.verifier)
    .digest("base64url");

  assert.match(pair.verifier, /^[A-Za-z0-9_-]+$/);
  assert.equal(pair.challenge, expectedChallenge);
});

test("builds an authorization URL without client secrets", () => {
  const url = buildAuthorizationUrl({
    authBaseUrl: "https://api.example.test/auth/",
    clientId: "cli-client",
    redirectUri: "http://127.0.0.1:53682/oauth/callback",
    state: "state-value",
    codeChallenge: "challenge-value",
    scope: "openid sokosumi:api offline_access",
  });

  const parsed = new URL(url);
  assert.equal(parsed.pathname, "/auth/oauth2/authorize");
  assert.equal(parsed.searchParams.get("client_id"), "cli-client");
  assert.equal(
    parsed.searchParams.get("redirect_uri"),
    "http://127.0.0.1:53682/oauth/callback",
  );
  assert.equal(parsed.searchParams.get("response_type"), "code");
  assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");
  assert.equal(parsed.searchParams.get("code_challenge"), "challenge-value");
  assert.equal(
    parsed.searchParams.get("scope"),
    "openid sokosumi:api offline_access",
  );
  assert.equal(parsed.searchParams.get("state"), "state-value");
  assert.equal(parsed.searchParams.get("client_secret"), null);
});

test("accepts only the expected OAuth callback state", () => {
  const callback = parseOAuthCallback(
    "http://127.0.0.1:53682/oauth/callback?code=auth-code&state=state-value",
    { expectedState: "state-value" },
  );

  assert.deepEqual(callback, { code: "auth-code" });
  assert.throws(
    () =>
      parseOAuthCallback(
        "http://127.0.0.1:53682/oauth/callback?code=auth-code&state=wrong",
        { expectedState: "state-value" },
      ),
    /state mismatch/,
  );
  assert.throws(
    () =>
      parseOAuthCallback(
        "http://127.0.0.1:53682/oauth/callback?error=access_denied&state=state-value",
        { expectedState: "state-value" },
      ),
    /access_denied/,
  );
});

test("exchanges an authorization code using form encoding", async () => {
  let request: FetchRequest | undefined;
  const fetchImpl: typeof fetch = async (url, options) => {
    request = { url, options };
    return new Response(
      JSON.stringify({
        access_token: "access-token",
        refresh_token: "refresh-token",
        token_type: "Bearer",
        expires_in: 7200,
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  };

  const credentials = await exchangeAuthorizationCode({
    authBaseUrl: "https://api.example.test/auth",
    clientId: "cli-client",
    redirectUri: "http://127.0.0.1:53682/oauth/callback",
    code: "auth-code",
    codeVerifier: "verifier",
    fetchImpl,
  });

  if (!request?.options) throw new Error("fetch request was not captured");
  assert.equal(request.url, "https://api.example.test/auth/oauth2/token");
  assert.equal(request.options.method, "POST");
  const headers = request.options.headers;
  assert.ok(headers && !Array.isArray(headers));
  assert.equal(
    new Headers(headers).get("content-type"),
    "application/x-www-form-urlencoded",
  );
  const body = new URLSearchParams(String(request.options.body));
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("client_id"), "cli-client");
  assert.equal(
    body.get("redirect_uri"),
    "http://127.0.0.1:53682/oauth/callback",
  );
  assert.equal(body.get("code"), "auth-code");
  assert.equal(body.get("code_verifier"), "verifier");
  assert.equal(credentials.authToken, "access-token");
  assert.equal(credentials.refreshToken, "refresh-token");
  assert.equal(credentials.tokenType, "Bearer");
  assert.ok(credentials.expiresAt);
  assert.ok(Date.parse(credentials.expiresAt) >= Date.now() + 7_000_000);
});

test("refreshes an access token with the refresh token", async () => {
  let request: FetchRequest | undefined;
  const fetchImpl: typeof fetch = async (url, options) => {
    request = { url, options };
    return new Response(
      JSON.stringify({
        access_token: "fresh-access-token",
        refresh_token: "new-refresh-token",
        expires_in: 3600,
      }),
      { status: 200 },
    );
  };

  const credentials = await refreshAccessToken({
    authBaseUrl: "https://api.example.test/auth",
    clientId: "cli-client",
    refreshToken: "refresh-token",
    fetchImpl,
  });

  if (!request?.options) throw new Error("fetch request was not captured");
  assert.equal(request.url, "https://api.example.test/auth/oauth2/token");
  const body = new URLSearchParams(String(request.options.body));
  assert.equal(body.get("grant_type"), "refresh_token");
  assert.equal(body.get("client_id"), "cli-client");
  assert.equal(body.get("refresh_token"), "refresh-token");
  assert.equal(credentials.authToken, "fresh-access-token");
  assert.equal(credentials.refreshToken, "new-refresh-token");
});

test("an abort after the server answered does not drop the rotated refresh token", async () => {
  const controller = new AbortController();
  const fetchImpl: typeof fetch = async (_url, init) => {
    const body = new ReadableStream({
      start(stream) {
        // Like real fetch, the request signal also errors the response body.
        init?.signal?.addEventListener("abort", () =>
          stream.error(init.signal?.reason),
        );
        setTimeout(() => {
          if (init?.signal?.aborted) return;
          stream.enqueue(
            new TextEncoder().encode(
              JSON.stringify({
                access_token: "fresh",
                refresh_token: "rotated",
                expires_in: 3600,
              }),
            ),
          );
          stream.close();
        }, 30);
      },
    });
    setTimeout(() => controller.abort(new Error("caller gave up")), 5);
    return new Response(body, { status: 200 });
  };
  const credentials = await refreshAccessToken({
    authBaseUrl: "https://api.example.test/auth",
    clientId: "cli-client",
    refreshToken: "refresh-token",
    fetchImpl,
    signal: controller.signal,
  });
  assert.equal(credentials.refreshToken, "rotated");
});

function createFakeBrowserProcess(): {
  child: ChildProcess;
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: { detached: boolean; stdio: "ignore" },
  ) => ChildProcess;
} {
  const child = new EventEmitter() as ChildProcess;
  child.unref = () => child;
  const spawnImpl = (
    _command: string,
    _args: readonly string[],
    _options: { detached: boolean; stdio: "ignore" },
  ) => child;
  return { child, spawnImpl };
}

test("waits for the browser process to spawn before resolving", async () => {
  const { child, spawnImpl } = createFakeBrowserProcess();
  const openPromise = openInBrowser("https://example.test", {
    platform: "linux",
    spawnImpl,
  });
  const state = await Promise.race([
    openPromise.then(() => "resolved"),
    new Promise<"pending">((resolve) => setImmediate(() => resolve("pending"))),
  ]);

  assert.equal(state, "pending");
  child.emit("spawn");
  await openPromise;
});

test("rejects when the browser process fails to spawn", async () => {
  const { child, spawnImpl } = createFakeBrowserProcess();
  const launchError = new Error("spawn xdg-open ENOENT");
  const openPromise = openInBrowser("https://example.test", {
    platform: "linux",
    spawnImpl,
  });

  child.emit("error", launchError);

  await assert.rejects(openPromise, launchError);
});
