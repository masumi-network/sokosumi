import {
  metadataResponse,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import {
  OAUTH_SCOPE_CMO_MCP,
  OAUTH_SCOPE_CORE_API,
  OAUTH_SCOPE_MCP,
} from "@sokosumi/utils";

import { auth } from "@/lib/auth.js";
import {
  isCmoMcpHost,
  resolveCmoMcpHostHeader,
} from "@/lib/cmo-mcp/resource.js";

/**
 * The issuer `{baseURL}/auth`'s RFC 8414 metadata. Core serves it under the
 * issuer and at the root `.well-known` path, so both read this one handler.
 *
 * MCP clients read it, and Codex registers and authorizes with its whole
 * `scopes_supported`. Open registration refuses `sokosumi:api` (ADR 0076) and
 * forbids combining `sokosumi:mcp` with `cmo:mcp` (ADR 0088), so each host
 * omits the other MCP scope here (RFC 8414 §2 lets a server leave scopes out).
 * Clients made on the developer page still ask for `sokosumi:api`, and CMO
 * reads it from the OpenID configuration, which keeps the full list.
 */
export async function handleOAuthAuthServerMetadata(
  request: Request,
): Promise<Response> {
  const metadata = await auth.api.getOAuthServerConfig({
    request,
    asResponse: false,
  });
  const onCmoMcpHost = isCmoMcpHost(resolveCmoMcpHostHeader(request.headers));
  const otherMcpScope = onCmoMcpHost ? OAUTH_SCOPE_MCP : OAUTH_SCOPE_CMO_MCP;
  return metadataResponse({
    ...metadata,
    scopes_supported: metadata.scopes_supported?.filter(
      (scope) => scope !== OAUTH_SCOPE_CORE_API && scope !== otherMcpScope,
    ),
  });
}

export const handleOpenIdConfiguration =
  oauthProviderOpenIdConfigMetadata(auth);
