import {
  metadataResponse,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import {
  OAUTH_SCOPE_CMO_MCP,
  OAUTH_SCOPE_CORE_API,
  OAUTH_SCOPE_MCP,
  OAUTH_SCOPE_OPENID,
} from "@sokosumi/utils";

import { auth } from "@/lib/auth.js";
import {
  CMO_MCP_PUBLIC_ORIGIN,
  cmoMcpAuthorizationServerIdentifier,
  isCmoMcpHost,
  resolveCmoMcpHostHeader,
} from "@/lib/cmo-mcp/resource.js";

/**
 * The issuer `{baseURL}/auth`'s RFC 8414 metadata. Core serves it under the
 * issuer and at the root `.well-known` path, so both read this one handler.
 *
 * MCP clients read it, and Codex registers and authorizes with its whole
 * `scopes_supported`. Open registration refuses `sokosumi:api` (ADR 0076) and
 * forbids combining `sokosumi:mcp` with `cmo:mcp` (ADR 0088), so Sokosumi
 * discovery omits `cmo:mcp` and CMO.xyz MCP discovery (`Host: mcp.cmo.xyz` or
 * `/.well-known/oauth-authorization-server/auth/cmo`) omits `sokosumi:mcp` and
 * `openid` (preventing Better Auth from minting an OIDC `id_token` whose `iss`
 * mismatches CMO MCP's RFC 8414 issuer or adding Core's `userinfo` URL to
 * `access_token.aud`) while aligning `issuer` (RFC 8414 §3.3) and
 * `registration_endpoint` so scope-omitting RFC 7591 clients bind to the
 * matching MCP surface.
 * Clients made on the developer page still ask for `sokosumi:api`, and CMO
 * reads it from the OpenID configuration, which keeps the full list.
 */
export async function handleOAuthAuthServerMetadata(
  request: Request,
  options: { cmoMcp?: boolean } = {},
): Promise<Response> {
  const metadata = await auth.api.getOAuthServerConfig({
    request,
    asResponse: false,
  });
  const onCmoMcpHost = isCmoMcpHost(resolveCmoMcpHostHeader(request.headers));
  const isCmoMcpDiscovery = onCmoMcpHost || Boolean(options.cmoMcp);
  const otherMcpScope = isCmoMcpDiscovery
    ? OAUTH_SCOPE_MCP
    : OAUTH_SCOPE_CMO_MCP;
  const cmoOverrides = onCmoMcpHost
    ? {
        issuer: cmoMcpAuthorizationServerIdentifier(metadata.issuer, {
          customHost: true,
        }),
        registration_endpoint: new URL(
          "/auth/oauth2/register",
          CMO_MCP_PUBLIC_ORIGIN,
        ).href,
        token_endpoint: new URL("/auth/oauth2/token", CMO_MCP_PUBLIC_ORIGIN)
          .href,
      }
    : options.cmoMcp
      ? {
          issuer: cmoMcpAuthorizationServerIdentifier(metadata.issuer, {
            customHost: false,
          }),
          registration_endpoint: `${metadata.issuer.replace(/\/+$/, "")}/cmo/oauth2/register`,
        }
      : {};
  return metadataResponse({
    ...metadata,
    ...cmoOverrides,
    scopes_supported: metadata.scopes_supported?.filter(
      (scope) =>
        scope !== OAUTH_SCOPE_CORE_API &&
        scope !== otherMcpScope &&
        (!isCmoMcpDiscovery || scope !== OAUTH_SCOPE_OPENID),
    ),
  });
}

export const handleOpenIdConfiguration =
  oauthProviderOpenIdConfigMetadata(auth);
