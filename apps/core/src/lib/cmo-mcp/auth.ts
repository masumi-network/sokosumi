import { createHash, randomBytes } from "node:crypto";
import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import { OAUTH_SCOPE_CMO_MCP } from "@sokosumi/utils";
import { isAPIError } from "better-auth/api";
import { z } from "zod";

import { getEnv } from "@/config/env";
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

const CMO_PENDING_AGENT_TOKEN_TTL_MS = 30 * 60 * 1_000;
const CMO_ACTIVE_AGENT_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1_000;
/**
 * How often a used agent token stamps `lastRequest`: CMO's quiet-month email
 * reads it as the person's last use of Cuso (docs/features/cmo-recovery-emails.md).
 */
const CMO_AGENT_TOKEN_USE_STAMP_MS = 60 * 60 * 1_000;

export type CmoAgentTokenStatus = "pending_payment" | "active";

const cmoAgentTokenMetadataSchema = z.object({
  projectId: z.string().min(1),
  scope: z.literal(OAUTH_SCOPE_CMO_MCP),
  source: z.string().min(1).optional(),
  status: z.enum(["pending_payment", "active"]).optional(),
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
  /**
   * `"pending_payment"` for a newly registered `cmo_agent_...` token before
   * Polar checkout confirms payment; restricted to checkout/status/wait
   * bootstrap tools until activated.
   */
  accessLevel: CmoAgentTokenStatus;
  /** `apikey.id` when authenticated with a `cmo_agent_...` bearer token. */
  agentKeyId: string | null;
  /**
   * True ONLY when authenticated via OAuth 2.1 using the configured first-party
   * `@cmo-xyz/cli` client (`CMO_CLI_OAUTH_CLIENT_ID`). External MCP clients
   * (Claude, Cursor, OpenClaw) and `cmo_agent_...` tokens are always false.
   */
  isFirstPartyCli?: boolean;
  authContext: UserAuthenticationContext;
}

export interface CmoAgentTokenRecord {
  keyId: string;
  start: string | null;
  projectId: string;
  status: CmoAgentTokenStatus;
  source: string | null;
  createdAt: string;
  expiresAt: string | null;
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
 *
 * Registration tokens start in `"pending_payment"` state with a short 30-minute
 * checkout TTL and are restricted to checkout/status/wait until Polar confirms
 * payment (or a tester grant lands), which promotes them to `"active"`.
 */
export async function mintCmoAgentToken(input: {
  userId: string;
  projectId: string;
  source?: string;
  status?: CmoAgentTokenStatus;
  expiresAt?: Date;
}): Promise<{ token: string; keyId: string; expiresAt: Date }> {
  const token = `${CMO_AGENT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const now = new Date();
  const status: CmoAgentTokenStatus = input.status ?? "pending_payment";
  const expiresAt =
    input.expiresAt ??
    new Date(
      now.getTime() +
        (status === "pending_payment"
          ? CMO_PENDING_AGENT_TOKEN_TTL_MS
          : CMO_ACTIVE_AGENT_TOKEN_TTL_MS),
    );
  const created = await prisma.apikey.create({
    data: {
      configId: CMO_MCP_API_KEY_CONFIG_ID,
      name: "CMO.xyz MCP Agent Token",
      prefix: CMO_AGENT_TOKEN_PREFIX,
      start: token.slice(0, 16),
      key: hashCmoAgentToken(token),
      referenceId: input.userId,
      enabled: true,
      expiresAt,
      permissions: OAUTH_SCOPE_CMO_MCP,
      metadata: JSON.stringify({
        projectId: input.projectId,
        scope: OAUTH_SCOPE_CMO_MCP,
        source: input.source ?? "cmo_mcp_register",
        status,
      }),
      createdAt: now,
      updatedAt: now,
    },
    select: { id: true },
  });
  return { token, keyId: created.id, expiresAt };
}

export function parseCmoAgentTokenMetadata(raw: string | null) {
  if (!raw) return null;
  try {
    const parsed = cmoAgentTokenMetadataSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Checks whether a Project has an active or pending CMO MCP registration key.
 * Used as an explicit marker so deferred research activation never unpauses a
 * manually paused non-MCP Cuso.
 */
export async function hasCmoMcpRegistrationKey(
  projectId: string,
): Promise<boolean> {
  const rows = await prisma.apikey.findMany({
    where: {
      configId: CMO_MCP_API_KEY_CONFIG_ID,
      enabled: true,
      metadata: { contains: projectId },
    },
    select: { metadata: true },
  });
  return rows.some((row) => {
    const meta = parseCmoAgentTokenMetadata(row.metadata);
    return meta?.projectId === projectId;
  });
}

/**
 * Promotes pending registration `cmo_agent_...` tokens for a Project to
 * `"active"` operational access once Polar payment or Tester credits are
 * confirmed. Also marks `termsAccepted = true` on the owning user upon payment.
 */
export async function activatePendingCmoAgentTokens(
  projectId: string,
  now = new Date(),
): Promise<number> {
  const rows = await prisma.apikey.findMany({
    where: {
      configId: CMO_MCP_API_KEY_CONFIG_ID,
      enabled: true,
      metadata: { contains: projectId },
    },
    select: { id: true, referenceId: true, metadata: true },
  });
  let activated = 0;
  const userIds = new Set<string>();
  const activeExpiry = new Date(now.getTime() + CMO_ACTIVE_AGENT_TOKEN_TTL_MS);

  for (const row of rows) {
    const meta = parseCmoAgentTokenMetadata(row.metadata);
    if (!meta || meta.projectId !== projectId) continue;
    if (meta.status !== "pending_payment") continue;
    await prisma.apikey.update({
      where: { id: row.id },
      data: {
        expiresAt: activeExpiry,
        metadata: JSON.stringify({
          ...meta,
          status: "active",
        }),
        updatedAt: now,
      },
    });
    activated += 1;
    userIds.add(row.referenceId);
  }

  if (userIds.size > 0) {
    await prisma.user
      .updateMany({
        where: { id: { in: [...userIds] }, termsAccepted: false },
        data: { termsAccepted: true, updatedAt: now },
      })
      .catch(() => undefined);
  }

  return activated;
}

/** Lists enabled CMO MCP agent tokens belonging to a user (never returns hashes). */
export async function listUserCmoAgentTokens(
  userId: string,
  onlyKeyId?: string | null,
): Promise<CmoAgentTokenRecord[]> {
  const rows = await prisma.apikey.findMany({
    where: {
      referenceId: userId,
      configId: CMO_MCP_API_KEY_CONFIG_ID,
      enabled: true,
      ...(onlyKeyId ? { id: onlyKeyId } : {}),
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      start: true,
      metadata: true,
      createdAt: true,
      expiresAt: true,
    },
  });
  const records: CmoAgentTokenRecord[] = [];
  for (const row of rows) {
    const meta = parseCmoAgentTokenMetadata(row.metadata);
    if (!meta) continue;
    records.push({
      keyId: row.id,
      start: row.start,
      projectId: meta.projectId,
      status: meta.status ?? "active",
      source: meta.source ?? null,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt?.toISOString() ?? null,
    });
  }
  return records;
}

/**
 * Revokes one or all enabled CMO MCP `cmo_agent_...` tokens for a user.
 * Called on password reset, sign-out-everywhere, and owner revocation requests.
 */
export async function revokeUserCmoAgentTokens(
  userId: string,
  keyId?: string,
): Promise<number> {
  const result = await prisma.apikey.updateMany({
    where: {
      referenceId: userId,
      configId: CMO_MCP_API_KEY_CONFIG_ID,
      enabled: true,
      ...(keyId ? { id: keyId } : {}),
    },
    data: {
      enabled: false,
      updatedAt: new Date(),
    },
  });
  return result.count;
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
      lastRequest: true,
    },
  });
  if (!row) {
    return { status: "invalid_token" };
  }
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
    return { status: "invalid_token" };
  }
  const metadata = parseCmoAgentTokenMetadata(row.metadata);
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
  const now = new Date();
  if (
    !row.lastRequest ||
    now.getTime() - row.lastRequest.getTime() >= CMO_AGENT_TOKEN_USE_STAMP_MS
  ) {
    // Losing a stamp only delays it to the next use: never fail the call.
    await prisma.apikey
      .update({ where: { id: row.id }, data: { lastRequest: now } })
      .catch(() => undefined);
  }
  return {
    status: "active",
    caller: {
      userId: row.referenceId,
      authKind: "agent_token",
      boundProjectId: metadata.projectId,
      accessLevel:
        metadata.status === "pending_payment" ? "pending_payment" : "active",
      agentKeyId: row.id,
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

  const cliClientId = getEnv().CMO_CLI_OAUTH_CLIENT_ID;
  const isFirstPartyCli = Boolean(cliClientId && clientId === cliClientId);

  return {
    status: "active",
    caller: {
      userId,
      authKind: "oauth",
      boundProjectId: null,
      accessLevel: "active",
      agentKeyId: null,
      isFirstPartyCli,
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
