import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { parseWwwAuthenticate } from "../mcp/client.js";
import type { CmoAuthRecord } from "./store.js";

export interface OAuthDiscoveryResult {
  resource: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scope: string;
}

export interface BrowserOAuthOptions {
  mcpUrl: string;
  prompt?: "create" | "login";
  /** Optional first-party public PKCE client ID (defaults to `process.env.CMO_CLI_OAUTH_CLIENT_ID`). */
  clientId?: string;
  fetchImpl?: typeof fetch;
  openUrl?: (url: string) => void;
  onStatus?: (message: string) => void;
  timeoutMs?: number;
}

export function createPkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
} {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function openExternalUrl(url: string): void {
  const platform = process.platform;
  const cmd =
    platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
  child.unref();
}

export async function discoverOAuthMetadata(
  mcpUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<OAuthDiscoveryResult> {
  const base = mcpUrl.replace(/\/+$/, "");
  const parsedBase = new URL(base);
  const origin = parsedBase.origin;
  const basePath = parsedBase.pathname.replace(/\/+$/, "");

  // Step 1: Discover protected resource metadata (RFC 9728) via 401 challenge or path-scoped well-known
  const prCandidates: string[] = [];
  let fallbackScope = "cmo:mcp";

  const probe = await fetchImpl(base, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "cuso_list", arguments: {} },
    }),
  }).catch(() => null);

  if (probe && (probe.status === 401 || probe.status === 403)) {
    const challenge = parseWwwAuthenticate(
      probe.headers.get("www-authenticate"),
    );
    if (challenge.resourceMetadataUrl) {
      prCandidates.push(challenge.resourceMetadataUrl);
    }
    if (challenge.scope) {
      fallbackScope = challenge.scope;
    }
  }

  if (basePath && basePath !== "/") {
    prCandidates.push(
      `${origin}/.well-known/oauth-protected-resource${basePath}`,
    );
  }
  prCandidates.push(`${origin}/.well-known/oauth-protected-resource`);

  interface ProtectedResourceMeta {
    resource?: string;
    authorization_servers?: string[];
    scopes_supported?: string[];
  }

  let prJson: ProtectedResourceMeta | null = null;
  let lastPrError = "";
  for (const candidate of [...new Set(prCandidates)]) {
    const prRes = await fetchImpl(candidate, {
      headers: { Accept: "application/json" },
    }).catch(() => null);
    if (prRes?.ok) {
      prJson = (await prRes.json()) as ProtectedResourceMeta;
      break;
    }
    lastPrError = `${candidate} (${prRes ? prRes.status : "network error"})`;
  }

  if (!prJson) {
    throw new Error(
      `Could not read CMO OAuth resource metadata at ${lastPrError}.`,
    );
  }

  const authServer = prJson.authorization_servers?.[0];
  if (!authServer) {
    throw new Error(
      "CMO OAuth metadata did not advertise an authorization server.",
    );
  }

  // Step 2: RFC 8414 Section 3 path-inserted metadata discovery for issuers with a path (e.g. /auth/cmo)
  const asClean = authServer.replace(/\/+$/, "");
  const parsedAs = new URL(asClean);
  const asPath = parsedAs.pathname.replace(/\/+$/, "");
  const asCandidates = [
    ...(asPath && asPath !== "/"
      ? [
          `${parsedAs.origin}/.well-known/oauth-authorization-server${asPath}`,
          `${parsedAs.origin}/.well-known/openid-configuration${asPath}`,
        ]
      : []),
    `${asClean}/.well-known/oauth-authorization-server`,
    `${asClean}/.well-known/openid-configuration`,
  ];

  interface OAuthAuthorizationServerMeta {
    authorization_endpoint?: string;
    token_endpoint?: string;
    registration_endpoint?: string;
  }

  let asMeta: OAuthAuthorizationServerMeta | null = null;

  for (const candidate of [...new Set(asCandidates)]) {
    const res = await fetchImpl(candidate, {
      headers: { Accept: "application/json" },
    }).catch(() => null);
    if (res?.ok) {
      const parsed = (await res.json()) as OAuthAuthorizationServerMeta;
      asMeta = parsed;
      if (parsed.authorization_endpoint && parsed.token_endpoint) break;
    }
  }

  if (!asMeta?.authorization_endpoint || !asMeta?.token_endpoint) {
    throw new Error(
      `Authorization server ${asClean} did not return OAuth endpoints.`,
    );
  }

  return {
    resource: prJson.resource ?? base,
    authorizationEndpoint: asMeta.authorization_endpoint,
    tokenEndpoint: asMeta.token_endpoint,
    ...(asMeta.registration_endpoint
      ? { registrationEndpoint: asMeta.registration_endpoint }
      : {}),
    scope: prJson.scopes_supported?.includes("cmo:mcp")
      ? "cmo:mcp offline_access"
      : fallbackScope,
  };
}

function callbackHtml(title: string, detail: string, ok: boolean): string {
  const accent = ok ? "#FF51FF" : "#B91C1C";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title} · CMO.XYZ CLI</title>
  <style>
    :root { color-scheme: light dark; }
    body { margin:0; min-height:100vh; display:grid; place-items:center; background:#fff; color:#000; font-family:Inter,system-ui,sans-serif; }
    .card { max-width:420px; padding:28px; border:1px solid #000; border-radius:10px; box-shadow:4px 4px 0 ${accent}; background:#fff; }
    h1 { margin:0 0 8px; font-size:20px; }
    p { margin:0; color:rgba(0,0,0,.68); font-size:14px; line-height:1.5; }
    @media (prefers-color-scheme: dark) {
      body { background:#000; color:#fff; }
      .card { background:#111; border-color:rgba(255,255,255,.28); }
      p { color:rgba(255,255,255,.72); }
    }
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <p>${detail}</p>
  </div>
</body>
</html>`;
}

export async function runBrowserOAuthLogin(
  options: BrowserOAuthOptions,
): Promise<CmoAuthRecord> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const openUrl = options.openUrl ?? openExternalUrl;
  const timeoutMs = options.timeoutMs ?? 180_000;

  options.onStatus?.("Discovering CMO.XYZ OAuth configuration...");
  const meta = await discoverOAuthMetadata(options.mcpUrl, fetchImpl);

  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const port = (server.address() as AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  try {
    const configuredClientId =
      options.clientId?.trim() ||
      process.env.CMO_CLI_OAUTH_CLIENT_ID?.trim() ||
      "";
    let clientId = configuredClientId || "cmo-cli";
    if (!configuredClientId && meta.registrationEndpoint) {
      options.onStatus?.("Registering temporary local OAuth client...");
      const regRes = await fetchImpl(meta.registrationEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          client_name: "CMO.XYZ CLI",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: meta.scope,
        }),
      });
      if (regRes.ok) {
        const regData = (await regRes.json()) as { client_id?: string };
        if (regData.client_id) clientId = regData.client_id;
      }
    }

    const state = randomBytes(16).toString("base64url");
    const { codeVerifier, codeChallenge } = createPkcePair();

    const authUrl = new URL(meta.authorizationEndpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", meta.scope);
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("resource", meta.resource);
    if (options.prompt) {
      authUrl.searchParams.set("prompt", options.prompt);
    }

    const isRegister = options.prompt === "create";
    const codePromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            isRegister
              ? "Registration timed out. Run `cmo register` to try again."
              : "Sign-in timed out. Run `cmo login` to try again.",
          ),
        );
      }, timeoutMs);

      server.on("request", (req, res) => {
        const url = new URL(req.url || "/", redirectUri);
        if (url.pathname !== "/callback") {
          res.writeHead(404).end("Not found");
          return;
        }
        const err = url.searchParams.get("error");
        const gotState = url.searchParams.get("state");
        const code = url.searchParams.get("code");

        if (err) {
          clearTimeout(timer);
          res
            .writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
            .end(
              callbackHtml(
                "Sign-in cancelled",
                url.searchParams.get("error_description") || err,
                false,
              ),
            );
          reject(new Error(`OAuth sign-in failed: ${err}`));
          return;
        }

        if (!code || gotState !== state) {
          clearTimeout(timer);
          res
            .writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
            .end(
              callbackHtml(
                "Invalid callback",
                "State verification failed. Please retry from your terminal.",
                false,
              ),
            );
          reject(new Error("OAuth state verification failed."));
          return;
        }

        clearTimeout(timer);
        res
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(
            callbackHtml(
              "Connected to CMO.XYZ",
              "You can close this tab and return to your terminal.",
              true,
            ),
          );
        resolve(code);
      });
    });

    options.onStatus?.(
      isRegister
        ? `Opening browser to create your CMO.XYZ account and connect this terminal:\n${authUrl.toString()}`
        : `Opening browser for sign-in:\n${authUrl.toString()}`,
    );
    openUrl(authUrl.toString());

    const code = await codePromise;

    options.onStatus?.("Exchanging authorization code for CMO access token...");
    const tokenRes = await fetchImpl(meta.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: codeVerifier,
        resource: meta.resource,
      }),
    });

    if (!tokenRes.ok) {
      const text = await tokenRes.text().catch(() => "");
      throw new Error(`Token exchange failed (${tokenRes.status}): ${text}`);
    }

    const tokens = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!tokens.access_token) {
      throw new Error("OAuth server did not return an access_token.");
    }

    const expiresAt =
      typeof tokens.expires_in === "number"
        ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
        : undefined;

    return {
      accessToken: tokens.access_token,
      ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
      tokenType: "oauth",
      ...(expiresAt ? { expiresAt } : {}),
      clientId,
      tokenEndpoint: meta.tokenEndpoint,
      mcpUrl: options.mcpUrl.replace(/\/+$/, ""),
    };
  } finally {
    server.close();
  }
}

export async function refreshOAuthToken(
  auth: CmoAuthRecord,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CmoAuthRecord | null> {
  if (!auth.refreshToken || !auth.tokenEndpoint || !auth.clientId) {
    return null;
  }

  const res = await fetchImpl(auth.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: auth.refreshToken,
      client_id: auth.clientId,
      resource: auth.mcpUrl,
    }),
  });

  if (!res.ok) return null;
  const tokens = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!tokens.access_token) return null;

  return {
    ...auth,
    accessToken: tokens.access_token,
    ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
    ...(typeof tokens.expires_in === "number"
      ? {
          expiresAt: new Date(
            Date.now() + tokens.expires_in * 1000,
          ).toISOString(),
        }
      : {}),
  };
}
