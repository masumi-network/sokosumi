import { type ChildProcess, spawn as defaultSpawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import { asRecord } from "../api/models/parse-helpers.js";
import { renderOAuthCallbackPage } from "./oauth-callback-page.js";

interface OAuthTokenCredentials {
  authToken: string;
  refreshToken: string | null;
  tokenType: string;
  expiresAt: string | null;
}

interface PkcePair {
  verifier: string;
  challenge: string;
}

interface OAuthAuthorizationUrlOptions {
  authBaseUrl: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scope?: string;
}

interface OAuthTokenRequestOptions {
  authBaseUrl: string;
  clientId: string;
  clientSecret?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

interface OAuthCodeExchangeOptions extends OAuthTokenRequestOptions {
  redirectUri: string;
  code: string;
  codeVerifier: string;
}

interface OAuthRefreshOptions extends OAuthTokenRequestOptions {
  refreshToken: string;
}

interface OAuthRevokeOptions extends OAuthTokenRequestOptions {
  token: string;
  tokenTypeHint: "access_token" | "refresh_token";
}

export interface BrowserLoginOptions extends OAuthTokenRequestOptions {
  scope?: string;
  port?: number;
  callbackPath?: string;
  timeoutMs?: number;
  openUrl?: (url: string) => void | Promise<void>;
}

class OAuthTokenError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "OAuthTokenError";
    this.status = status;
    this.body = body;
  }
}

export function createPkcePair(): PkcePair {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

const DEFAULT_OAUTH_SCOPE = "openid sokosumi:api offline_access";

function trimBaseUrl(value: string | undefined, label: string): string {
  const base = String(value || "")
    .trim()
    .replace(/\/+$/g, "");
  if (!base) throw new Error(`${label} is required`);
  try {
    const parsed = new URL(base);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("unsupported protocol");
    }
    return parsed.toString().replace(/\/+$/g, "");
  } catch {
    throw new Error(`${label} must be a valid HTTP URL`);
  }
}

function requireText(value: string | undefined, label: string): string {
  const text = String(value || "").trim();
  if (!text) throw new Error(`${label} is required`);
  return text;
}

export function buildAuthorizationUrl({
  authBaseUrl,
  clientId,
  redirectUri,
  state,
  codeChallenge,
  scope = DEFAULT_OAUTH_SCOPE,
}: OAuthAuthorizationUrlOptions): string {
  const url = new URL(
    `${trimBaseUrl(authBaseUrl, "authBaseUrl")}/oauth2/authorize`,
  );
  url.searchParams.set("client_id", requireText(clientId, "clientId"));
  url.searchParams.set("redirect_uri", requireText(redirectUri, "redirectUri"));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", requireText(scope, "scope"));
  url.searchParams.set("state", requireText(state, "state"));
  url.searchParams.set(
    "code_challenge",
    requireText(codeChallenge, "codeChallenge"),
  );
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export function parseOAuthCallback(
  callbackUrl: string,
  { expectedState }: { expectedState: string },
): { code: string } {
  let url: URL;
  try {
    url = new URL(callbackUrl);
  } catch {
    throw new Error("OAuth callback URL is invalid");
  }

  const receivedState = url.searchParams.get("state");
  if (!receivedState || receivedState !== expectedState) {
    throw new Error("OAuth state mismatch");
  }

  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    const description = url.searchParams.get("error_description");
    throw new Error(
      `OAuth authorization failed: ${oauthError}${description ? ` (${description})` : ""}`,
    );
  }

  const code = url.searchParams.get("code");
  if (!code) {
    throw new Error("OAuth callback did not include an authorization code");
  }
  return { code };
}

function normalizeTokenResponse(payload: unknown): OAuthTokenCredentials {
  const record = asRecord(payload);
  const accessToken =
    typeof record.access_token === "string" ? record.access_token.trim() : "";
  if (!accessToken) {
    throw new Error("OAuth token response did not include an access token");
  }

  const expiresIn = Number(record.expires_in);
  const expiresAt =
    Number.isFinite(expiresIn) && expiresIn > 0
      ? new Date(Date.now() + expiresIn * 1000).toISOString()
      : null;

  return {
    authToken: accessToken,
    refreshToken:
      typeof record.refresh_token === "string" && record.refresh_token.trim()
        ? record.refresh_token.trim()
        : null,
    tokenType:
      typeof record.token_type === "string" && record.token_type.trim()
        ? record.token_type.trim()
        : "Bearer",
    expiresAt,
  };
}

async function parseResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }

  if (!response.ok) {
    const record = asRecord(payload);
    const message =
      typeof record.error_description === "string"
        ? `OAuth token request failed: ${record.error_description}`
        : `OAuth token request failed with status ${response.status}`;
    throw new OAuthTokenError(message, response.status, payload);
  }

  return payload;
}

const TOKEN_BODY_TIMEOUT_MS = 10_000;

async function postTokenRequest({
  authBaseUrl,
  body,
  fetchImpl = globalThis.fetch,
  signal,
}: {
  authBaseUrl: string;
  body: Record<string, string>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<OAuthTokenCredentials> {
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch is required for OAuth token exchange");
  }
  // The caller's signal only guards the request until the server answers.
  // Once headers arrive the server may have rotated the refresh token, so the
  // body is read under its own deadline and the new tokens are not dropped.
  const request = new AbortController();
  const onAbort = () => request.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let bodyTimer: NodeJS.Timeout | undefined;
  try {
    const response = await fetchImpl(
      `${trimBaseUrl(authBaseUrl, "authBaseUrl")}/oauth2/token`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
        signal: request.signal,
      },
    );
    signal?.removeEventListener("abort", onAbort);
    bodyTimer = setTimeout(
      () => request.abort(new DOMException("timed out", "TimeoutError")),
      TOKEN_BODY_TIMEOUT_MS,
    );
    return normalizeTokenResponse(await parseResponse(response));
  } finally {
    clearTimeout(bodyTimer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function exchangeAuthorizationCode({
  authBaseUrl,
  clientId,
  clientSecret,
  redirectUri,
  code,
  codeVerifier,
  fetchImpl,
  signal,
}: OAuthCodeExchangeOptions): Promise<OAuthTokenCredentials> {
  const body: Record<string, string> = {
    grant_type: "authorization_code",
    client_id: requireText(clientId, "clientId"),
    redirect_uri: requireText(redirectUri, "redirectUri"),
    code: requireText(code, "code"),
    code_verifier: requireText(codeVerifier, "codeVerifier"),
  };
  if (clientSecret) body.client_secret = String(clientSecret).trim();
  return postTokenRequest({ authBaseUrl, body, fetchImpl, signal });
}

export async function refreshAccessToken({
  authBaseUrl,
  clientId,
  clientSecret,
  refreshToken,
  fetchImpl,
  signal,
}: OAuthRefreshOptions): Promise<OAuthTokenCredentials> {
  const body: Record<string, string> = {
    grant_type: "refresh_token",
    client_id: requireText(clientId, "clientId"),
    refresh_token: requireText(refreshToken, "refreshToken"),
  };
  if (clientSecret) body.client_secret = String(clientSecret).trim();
  return postTokenRequest({ authBaseUrl, body, fetchImpl, signal });
}

/** Ends a token on the server (RFC 7009). A refresh token takes its access tokens with it. */
export async function revokeToken({
  authBaseUrl,
  clientId,
  clientSecret,
  token,
  tokenTypeHint,
  fetchImpl = globalThis.fetch,
  signal,
}: OAuthRevokeOptions): Promise<void> {
  const body: Record<string, string> = {
    client_id: requireText(clientId, "clientId"),
    token: requireText(token, "token"),
    token_type_hint: tokenTypeHint,
  };
  if (clientSecret) body.client_secret = String(clientSecret).trim();
  const response = await fetchImpl(
    `${trimBaseUrl(authBaseUrl, "authBaseUrl")}/oauth2/revoke`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
      signal,
    },
  );
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`OAuth revocation failed with status ${response.status}`);
  }
}

export const OAUTH_LOOPBACK_HOST = "127.0.0.1";
export const DEFAULT_OAUTH_REDIRECT_PORT = 53682;
export const DEFAULT_OAUTH_REDIRECT_PATH = "/oauth/callback";

type BrowserSpawn = (
  command: string,
  args: readonly string[],
  options: {
    detached: boolean;
    stdio: "ignore";
  },
) => ChildProcess;

function openWithCommand(
  command: string,
  args: string[],
  { spawnImpl = defaultSpawn }: { spawnImpl?: BrowserSpawn } = {},
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child: ChildProcess = spawnImpl(command, args, {
      detached: true,
      stdio: "ignore",
    });
    const cleanup = () => {
      child.off("spawn", onSpawn);
      child.off("error", onError);
    };
    const onSpawn = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);
    child.unref();
  });
}

export function openInBrowser(
  url: string,
  {
    platform = process.platform,
    spawnImpl = defaultSpawn,
  }: {
    platform?: NodeJS.Platform;
    spawnImpl?: BrowserSpawn;
  } = {},
): Promise<void> {
  const target = requireText(url, "url");
  if (platform === "darwin") {
    return openWithCommand("open", [target], { spawnImpl });
  }
  if (platform === "win32") {
    return openWithCommand("cmd", ["/c", "start", "", target], { spawnImpl });
  }
  return openWithCommand("xdg-open", [target], { spawnImpl });
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(
        new Error(`Could not start OAuth callback server: ${error.message}`),
      );
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, OAUTH_LOOPBACK_HOST);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!server || typeof server.close !== "function") {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

type OAuthCallbackResult = { code: string } | { error: Error };

function waitForCallback({
  server,
  callbackPath,
  timeoutMs,
  signal,
  port,
  expectedState,
}: {
  server: Server;
  callbackPath: string;
  timeoutMs: number;
  signal?: AbortSignal;
  port: number;
  expectedState: string;
}): Promise<OAuthCallbackResult> {
  return new Promise<OAuthCallbackResult>((resolve, reject) => {
    let settled = false;
    let timeout: NodeJS.Timeout;
    const finish = (
      kind: "resolve" | "reject",
      value: OAuthCallbackResult | Error,
    ): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      if (kind === "resolve" && !(value instanceof Error)) {
        resolve(value);
        return;
      }
      reject(value instanceof Error ? value : new Error(String(value)));
    };
    const onAbort = () =>
      finish("reject", new Error("OAuth login was cancelled"));
    timeout = setTimeout(
      () =>
        finish(
          "reject",
          new Error("OAuth login timed out waiting for the browser callback"),
        ),
      timeoutMs,
    );

    server.on(
      "request",
      (request: IncomingMessage, response: ServerResponse) => {
        let url: URL;
        try {
          url = new URL(
            request.url || "/",
            `http://${OAUTH_LOOPBACK_HOST}:${port}`,
          );
        } catch {
          response.statusCode = 400;
          response.end("Invalid callback");
          return;
        }

        if (url.pathname !== callbackPath) {
          response.statusCode = 404;
          response.end("Not found");
          return;
        }

        let result: OAuthCallbackResult;
        try {
          if (settled) throw new Error("OAuth login is no longer waiting");
          if (request.method !== "GET") {
            response.statusCode = 405;
            response.setHeader("allow", "GET");
            response.end("Method not allowed");
            return;
          }
          result = parseOAuthCallback(url.toString(), { expectedState });
        } catch (error) {
          result = {
            error:
              error instanceof Error ? error : new Error("Invalid callback"),
          };
        }
        const isValid = "code" in result;
        response.statusCode = isValid ? 200 : 400;
        response.setHeader("cache-control", "no-store");
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.setHeader("referrer-policy", "no-referrer");
        response.end(renderOAuthCallbackPage(isValid));
        finish("resolve", result);
      },
    );
    if (signal?.aborted) {
      onAbort();
    } else {
      signal?.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export async function loginWithBrowser({
  authBaseUrl,
  clientId,
  clientSecret,
  scope = DEFAULT_OAUTH_SCOPE,
  port = DEFAULT_OAUTH_REDIRECT_PORT,
  callbackPath = DEFAULT_OAUTH_REDIRECT_PATH,
  timeoutMs = 5 * 60 * 1000,
  openUrl = (url) => openInBrowser(url),
  fetchImpl,
  signal,
}: BrowserLoginOptions): Promise<OAuthTokenCredentials> {
  const resolvedClientId = requireText(clientId, "clientId");
  const resolvedPort = Number(port);
  if (
    !Number.isInteger(resolvedPort) ||
    resolvedPort < 1 ||
    resolvedPort > 65535
  ) {
    throw new Error(
      "OAuth callback port must be an integer between 1 and 65535",
    );
  }
  const resolvedPath = callbackPath.startsWith("/")
    ? callbackPath
    : `/${callbackPath}`;
  const pkce = createPkcePair();
  const state = randomBytes(32).toString("base64url");
  const redirectUri = `http://${OAUTH_LOOPBACK_HOST}:${resolvedPort}${resolvedPath}`;
  const server = createServer();
  let callbackPromise: Promise<OAuthCallbackResult> | undefined;

  const callbackAbortController = new AbortController();
  const abortCallback = () => callbackAbortController.abort();
  if (signal?.aborted) {
    callbackAbortController.abort();
  } else {
    signal?.addEventListener("abort", abortCallback, { once: true });
  }

  try {
    await listen(server, resolvedPort);
    const authorizationUrl = buildAuthorizationUrl({
      authBaseUrl,
      clientId: resolvedClientId,
      redirectUri,
      state,
      codeChallenge: pkce.challenge,
      scope,
    });
    callbackPromise = waitForCallback({
      server,
      callbackPath: resolvedPath,
      timeoutMs,
      signal: callbackAbortController.signal,
      port: resolvedPort,
      expectedState: state,
    });
    await openUrl(authorizationUrl);
    const callback = await callbackPromise;
    if ("error" in callback) throw callback.error;
    const { code } = callback;
    return exchangeAuthorizationCode({
      authBaseUrl,
      clientId: resolvedClientId,
      clientSecret,
      redirectUri,
      code,
      codeVerifier: pkce.verifier,
      fetchImpl,
      signal,
    });
  } finally {
    callbackAbortController.abort();
    signal?.removeEventListener("abort", abortCallback);
    await callbackPromise?.catch(() => {});
    await closeServer(server);
  }
}
