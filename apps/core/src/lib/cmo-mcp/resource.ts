import type { OAuthResourceInput } from "@better-auth/oauth-provider";
import {
  OAUTH_SCOPE_CMO_MCP,
  OAUTH_SCOPE_OFFLINE_ACCESS,
  OAUTH_SCOPE_OPENID,
} from "@sokosumi/utils";

/**
 * CMO.xyz's dedicated MCP server as an OAuth protected resource (ADR 0088).
 * Kept free of `@/lib/auth` so the provider config can import it.
 */

const CMO_MCP_HOST = "mcp.cmo.xyz";
export const CMO_MCP_PUBLIC_ORIGIN = `https://${CMO_MCP_HOST}`;
export const CMO_MCP_RESOURCE_NAME = "CMO.xyz (Cuso) MCP";

/** 15 minutes. A JWT cannot be revoked, so it is short-lived (ADR 0076). */
const CMO_MCP_ACCESS_TOKEN_TTL_SECONDS = 900;

/**
 * Ensures zero non-CMO branding or internal URLs leak through error text.
 */
export function sanitizeCmoErrorMessage(message: string): string {
  return message
    .replace(/https?:\/\/[^\s]*sokosumi\.com[^\s]*/gi, "CMO.xyz")
    .replace(/sokosumi/gi, "CMO.xyz")
    .replace(/soko\s*bot/gi, "Cuso");
}

/**
 * True when an incoming request targets the dedicated `mcp.cmo.xyz` host
 * (ignoring any optional port suffix).
 */
export function isCmoMcpHost(hostHeader: string | null | undefined): boolean {
  if (!hostHeader) return false;
  const first = hostHeader.split(",")[0]?.trim() ?? "";
  const host = first.toLowerCase().replace(/:\d+$/, "");
  return host === CMO_MCP_HOST;
}

/** Reads the public host from `X-Forwarded-Host` or `Host`. */
export function resolveCmoMcpHostHeader(
  headers: Pick<Headers, "get">,
): string | null {
  return headers.get("x-forwarded-host") ?? headers.get("host");
}

/**
 * The path-based RFC 8707 resource identifier on Core's origin:
 * `{Core origin}/mcp/cmo`, without a trailing slash.
 */
export function cmoMcpResourceIdentifier(coreUrl: string): string {
  return new URL("/mcp/cmo", coreUrl).href;
}

/**
 * Both RFC 8707 resource identifiers accepted by the CMO.xyz MCP server:
 * Core's `{origin}/mcp/cmo` and the dedicated custom host `https://mcp.cmo.xyz`.
 */
export function cmoMcpResourceIdentifiers(coreUrl: string): string[] {
  const pathResource = cmoMcpResourceIdentifier(coreUrl);
  return pathResource === CMO_MCP_PUBLIC_ORIGIN
    ? [pathResource]
    : [pathResource, CMO_MCP_PUBLIC_ORIGIN];
}

/** The `oauthProvider({ resources })` entries seeded into `oauthResource`. */
export function cmoMcpOAuthResources(coreUrl: string): OAuthResourceInput[] {
  const allowedScopes = [
    OAUTH_SCOPE_OPENID,
    OAUTH_SCOPE_CMO_MCP,
    OAUTH_SCOPE_OFFLINE_ACCESS,
  ];
  return cmoMcpResourceIdentifiers(coreUrl).map((identifier) => ({
    identifier,
    name: CMO_MCP_RESOURCE_NAME,
    accessTokenTtl: CMO_MCP_ACCESS_TOKEN_TTL_SECONDS,
    allowedScopes,
  }));
}

/**
 * Authorization server issuer URL advertised by CMO.xyz MCP protected-resource
 * metadata (RFC 9728 / RFC 8414 §3.3).
 *
 * Distinct from Core's Sokosumi issuer (`{coreOrigin}/auth`) so RFC 9728 ->
 * RFC 8414 clients discover `cmo:mcp` (never `sokosumi:mcp`) while Sokosumi
 * `/mcp` clients continue to discover `sokosumi:mcp` at `{coreOrigin}/auth`:
 * - Custom host (`mcp.cmo.xyz`): `https://mcp.cmo.xyz/auth`
 * - Core path (`/mcp/cmo`): `{coreOrigin}/auth/cmo`
 */
export function cmoMcpAuthorizationServerIdentifier(
  issuer: string,
  options: { customHost?: boolean } = {},
): string {
  if (options.customHost) {
    return new URL("/auth", CMO_MCP_PUBLIC_ORIGIN).href;
  }
  return `${issuer.replace(/\/+$/, "")}/cmo`;
}

/** RFC 9728 protected-resource metadata for the CMO.xyz MCP server. */
export function cmoMcpProtectedResourceMetadata(
  issuer: string,
  options: { customHost?: boolean } = {},
) {
  return {
    resource: options.customHost
      ? CMO_MCP_PUBLIC_ORIGIN
      : cmoMcpResourceIdentifier(issuer),
    resource_name: CMO_MCP_RESOURCE_NAME,
    authorization_servers: [
      cmoMcpAuthorizationServerIdentifier(issuer, options),
    ],
    scopes_supported: [OAUTH_SCOPE_CMO_MCP, OAUTH_SCOPE_OFFLINE_ACCESS],
    bearer_methods_supported: ["header"],
  };
}

/**
 * Builds an absolute callback URL for CMO MCP browser handoffs (Polar checkout
 * completion and direct social OAuth callbacks). On `mcp.cmo.xyz`, callbacks
 * stay cleanly on `https://mcp.cmo.xyz/callbacks/...`; on Core's host or local
 * dev they resolve under `{origin}/mcp/cmo/callbacks/...`.
 */
export function cmoMcpCallbackUrl(
  callbackPath: string,
  requestUrl: string,
  hostHeader?: string | null,
): string {
  const normalizedPath = callbackPath.startsWith("/")
    ? callbackPath
    : `/${callbackPath}`;
  if (isCmoMcpHost(hostHeader)) {
    return new URL(normalizedPath, CMO_MCP_PUBLIC_ORIGIN).href;
  }
  const origin = new URL(requestUrl).origin;
  return new URL(`/mcp/cmo${normalizedPath}`, origin).href;
}

/** RFC 9728 metadata URL advertised in `WWW-Authenticate` challenges. */
export function cmoMcpResourceMetadataUrl(
  issuer: string,
  hostHeader?: string | null,
): string {
  if (isCmoMcpHost(hostHeader)) {
    return new URL(
      "/.well-known/oauth-protected-resource",
      CMO_MCP_PUBLIC_ORIGIN,
    ).href;
  }
  return new URL("/.well-known/oauth-protected-resource/mcp/cmo", issuer).href;
}
