import { createHash, randomBytes } from "node:crypto";
import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import { OAUTH_SCOPE_CMO_MCP } from "@sokosumi/utils";
import { isAPIError } from "better-auth/api";
import { z } from "zod";

import prisma from "@/lib/db/prisma";
import {
  DEFAULT_USER_ROLE,
  type UserAuthenticationContext,
} from "@/middleware/auth";
import {
  BEARER_USER_SELECT,
  isActiveUser,
} from "@/middleware/auth-active-user";
import {
  checkOAuthGrant,
  OAUTH_GRANT_CLIENT_SELECT,
} from "@/middleware/auth-oauth-grant";

import { cmoMcpResourceIdentifiers } from "./resource";
import {
  CMO_AGENT_TOKEN_PREFIX,
  CMO_MCP_API_KEY_CONFIG_ID,
} from "./token-prefix";

type IssuingAuth = NonNullable<
  Parameters<typeof oauthProviderResourceClient>[0]
>;

const cmoAgentTokenMetadataSchema = z.object({
  projectId: z.string().min(1),
  scope: z.literal(OAUTH_SCOPE_CMO_MCP),
  source: z.string().min(1).optional(),
});

export interface CmoMcpCaller {
  userId: string;
  authKind: "agent_token" | "oauth";
  /**
   * When authenticated with a self-registered `cmo_agent_...` bearer token,
   * access is pinned to this single Project. OAuth callers (`cmo:mcp`) may
   * access any Cuso in organizations they belong to (`null`).
   */
  boundProjectId: string | null;
  authContext: UserAuthenticationContext;
}

export type CmoMcpTokenVerification =
  | { status: "active"; caller: CmoMcpCaller }
  | { status: "invalid_token" }
  | { status: "insufficient_scope" };

/** SHA-256 hex digest stored in `apikey.key` so raw tokens never rest in Postgres. */
export function hashCmoAgentToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Mints a CMO.xyz MCP-only scoped bearer token (`cmo_agent_...`) bound to one
 * user and one Project, persisted hashed at rest in `apikey` under
 * `configId = "cmo_mcp"` (zero schema migration; rejected by `/v1/**` and `/mcp`).
 */
export async function mintCmoAgentToken(input: {
  userId: string;
  projectId: string;
  source?: string;
}): Promise<{ token: string; keyId: string }> {
  const token = `${CMO_AGENT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const now = new Date();
  const created = await prisma.apikey.create({
    data: {
      configId: CMO_MCP_API_KEY_CONFIG_ID,
      name: "CMO.xyz MCP Agent Token",
      prefix: CMO_AGENT_TOKEN_PREFIX,
      start: token.slice(0, 16),
      key: hashCmoAgentToken(token),
      referenceId: input.userId,
      enabled: true,
      permissions: OAUTH_SCOPE_CMO_MCP,
      metadata: JSON.stringify({
        projectId: input.projectId,
        scope: OAUTH_SCOPE_CMO_MCP,
        source: input.source ?? "cmo_mcp_register",
      }),
      createdAt: now,
      updatedAt: now,
    },
    select: { id: true },
  });
  return { token, keyId: created.id };
}

function parseAgentTokenMetadata(raw: string | null) {
  if (!raw) return null;
  try {
    const parsed = cmoAgentTokenMetadataSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function verifyCmoAgentToken(
  token: string,
): Promise<CmoMcpTokenVerification> {
  const row = await prisma.apikey.findFirst({
    where: {
      key: hashCmoAgentToken(token),
      configId: CMO_MCP_API_KEY_CONFIG_ID,
      enabled: true,
    },
    select: {
      id: true,
      referenceId: true,
      expiresAt: true,
      metadata: true,
    },
  });
  if (!row) {
    return { status: "invalid_token" };
  }
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
    return { status: "invalid_token" };
  }
  const metadata = parseAgentTokenMetadata(row.metadata);
  if (!metadata) {
    return { status: "invalid_token" };
  }
  const user = await prisma.user.findUnique({
    where: { id: row.referenceId },
    select: BEARER_USER_SELECT,
  });
  if (!isActiveUser(user)) {
    return { status: "invalid_token" };
  }
  return {
    status: "active",
    caller: {
      userId: row.referenceId,
      authKind: "agent_token",
      boundProjectId: metadata.projectId,
      authContext: {
        actor: "user",
        userId: row.referenceId,
        organizationId: null,
        role: DEFAULT_USER_ROLE,
        authenticationMethod: "api_key",
      },
    },
  };
}

/**
 * Verifies a bearer token presented to the CMO.xyz MCP server (`/mcp/cmo` and
 * `https://mcp.cmo.xyz`, ADR 0088).
 *
 * Accepts ONLY:
 * 1. Scoped `cmo_agent_...` bearer tokens stored under `configId = "cmo_mcp"`.
 * 2. Audience-bound OAuth 2.1 `at+jwt` access tokens with `aud` matching
 *    `{origin}/mcp/cmo` or `https://mcp.cmo.xyz` and scope `cmo:mcp`.
 *
 * Strictly rejects `sokosumi:mcp` JWTs, `sokosumi:api` tokens, generic
 * `default` API keys, Coworker keys, and Soko Bot keys.
 */
export async function verifyCmoMcpToken(
  token: string,
  auth: IssuingAuth,
): Promise<CmoMcpTokenVerification> {
  if (token.startsWith(CMO_AGENT_TOKEN_PREFIX)) {
    return verifyCmoAgentToken(token);
  }

  const issuer = (await auth.$context).baseURL;
  let claims: Awaited<ReturnType<typeof verifyOAuthJwt>>;
  try {
    claims = await verifyOAuthJwt(
      auth,
      token,
      cmoMcpResourceIdentifiers(issuer),
    );
  } catch (error) {
    if (isAPIError(error) && error.status === "UNAUTHORIZED") {
      return { status: "invalid_token" };
    }
    throw error;
  }

  const userId = claims.sub;
  const clientId = claims.client_id;
  if (typeof userId !== "string" || typeof clientId !== "string") {
    return { status: "invalid_token" };
  }

  const [user, client] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: BEARER_USER_SELECT,
    }),
    prisma.oauthClient.findUnique({
      where: { clientId },
      select: OAUTH_GRANT_CLIENT_SELECT,
    }),
  ]);
  const status = await checkOAuthGrant(
    {
      userId,
      clientId,
      tokenScopes: typeof claims.scope === "string" ? claims.scope : "",
      user,
      client,
    },
    OAUTH_SCOPE_CMO_MCP,
  );
  if (status === "inactive") {
    return { status: "invalid_token" };
  }
  if (status === "insufficient_scope") {
    return { status };
  }

  return {
    status: "active",
    caller: {
      userId,
      authKind: "oauth",
      boundProjectId: null,
      authContext: {
        actor: "user",
        userId,
        organizationId: null,
        role: DEFAULT_USER_ROLE,
        authenticationMethod: "oauth",
      },
    },
  };
}

function verifyOAuthJwt(auth: IssuingAuth, token: string, audiences: string[]) {
  return oauthProviderResourceClient(auth)
    .getActions()
    .verifyBearerToken(token, {
      verifyOptions: {
        audience: audiences.length === 1 ? audiences[0] : audiences,
        typ: "at+jwt",
      },
    });
}
