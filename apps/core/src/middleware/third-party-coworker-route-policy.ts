import { CoworkerGrantStatus } from "@sokosumi/database";
import { workspaceRepository } from "@sokosumi/database/repositories";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { createMiddleware } from "hono/factory";

import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import { getCoworkerGrant, grantHasScope } from "@/helpers/coworker-grants";
import { forbidden } from "@/helpers/error";
import type { NetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { type AuthEnv, isCoworkerAuthContext } from "@/middleware/auth";
import type { CoworkerGrantScope } from "@/schemas/coworker-grant.schema";

type RoutePolicyEnv = {
  Variables: AuthEnv["Variables"] & {
    networkScope?: NetworkScope;
  };
};

export type ThirdPartyCoworkerRouteGroup =
  | "tasks"
  | "jobs"
  | "agents"
  | "coworkers"
  | "chats"
  | "users"
  | "workspaces"
  | "projects"
  | "drive";

interface AllowedRoutePattern {
  readonly methods: readonly string[];
  readonly pattern: RegExp;
}

/**
 * Strict Phase 1 allowlist of route subpaths reachable by non-grandfathered
 * THIRD_PARTY coworkers. Every unlisted router group and subpath fails closed
 * with 403 `third_party_route_forbidden`.
 *
 * Subpaths are matched after stripping an optional `/v1/<group>` or `/<group>`
 * mount prefix so full-app requests and standalone sub-router tests behave
 * identically.
 */
const ALLOWED_SUBPATHS_BY_GROUP: Readonly<
  Record<ThirdPartyCoworkerRouteGroup, readonly AllowedRoutePattern[]>
> = {
  coworkers: [
    { methods: ["GET"], pattern: /^\/me$/ },
    { methods: ["GET"], pattern: /^\/me\/events$/ },
    // Handler itself enforces 403 `coworker_billing_not_allowed` for THIRD_PARTY.
    { methods: ["POST"], pattern: /^\/me\/usage$/ },
  ],
  tasks: [
    { methods: ["GET", "POST"], pattern: /^\/$/ },
    // Exclude /tasks/schedules* and internal /tasks/{id}/seo-* / integrations/*
    {
      methods: ["GET"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+$/,
    },
    {
      methods: ["GET"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/workspace$/,
    },
    {
      methods: ["GET", "POST"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/events$/,
    },
    {
      methods: ["POST"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/events\/context-v1$/,
    },
    {
      methods: ["GET", "POST"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/files$/,
    },
    {
      methods: ["POST"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/files\/context-v1$/,
    },
    {
      methods: ["GET", "POST"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/jobs$/,
    },
    {
      methods: ["POST"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/x402-jobs$/,
    },
    {
      methods: ["POST"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/x402-payments$/,
    },
    {
      methods: ["GET"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/links$/,
    },
    {
      methods: ["GET"],
      pattern: /^\/(?!schedules(?:\/|$))[^/]+\/receipt$/,
    },
  ],
  agents: [
    { methods: ["GET"], pattern: /^\/$/ },
    { methods: ["GET"], pattern: /^\/[^/]+$/ },
    { methods: ["GET"], pattern: /^\/[^/]+\/input-schema$/ },
    { methods: ["GET"], pattern: /^\/[^/]+\/reviews$/ },
    { methods: ["GET"], pattern: /^\/[^/]+\/jobs$/ },
  ],
  jobs: [
    { methods: ["GET"], pattern: /^\/$/ },
    { methods: ["GET", "PATCH"], pattern: /^\/[^/]+$/ },
    { methods: ["GET"], pattern: /^\/[^/]+\/events$/ },
    { methods: ["GET"], pattern: /^\/[^/]+\/files$/ },
    { methods: ["GET"], pattern: /^\/[^/]+\/files\/[^/]+\/content$/ },
    { methods: ["GET"], pattern: /^\/[^/]+\/input-request$/ },
    { methods: ["GET"], pattern: /^\/[^/]+\/links$/ },
    { methods: ["POST"], pattern: /^\/[^/]+\/inputs$/ },
    { methods: ["POST"], pattern: /^\/[^/]+\/refund$/ },
  ],
  chats: [
    // Only replying/uploading in rooms a human added the coworker to;
    // unsolicited 1:1 DM creation (`POST /chats/rooms`) stays blocked.
    { methods: ["POST"], pattern: /^\/(?:rooms\/)?[^/]+\/messages$/ },
    { methods: ["POST"], pattern: /^\/(?:rooms\/)?[^/]+\/files$/ },
  ],
  users: [
    // Explicitly excludes `GET /users/registered` (email -> userId oracle).
    // Supports both `/v1/users/{id}(/workspaces(/preferred)?)` and standalone
    // `users/[id]` sub-router mounts (`/`, `/workspaces`, `/workspaces/preferred`).
    { methods: ["GET"], pattern: /^\/$/ },
    { methods: ["GET"], pattern: /^\/workspaces$/ },
    { methods: ["GET"], pattern: /^\/workspaces\/preferred$/ },
    { methods: ["GET"], pattern: /^\/(?!registered(?:\/|$))[^/]+$/ },
    {
      methods: ["GET"],
      pattern: /^\/(?!registered(?:\/|$))[^/]+\/workspaces$/,
    },
    {
      methods: ["GET"],
      pattern: /^\/(?!registered(?:\/|$))[^/]+\/workspaces\/preferred$/,
    },
  ],
  workspaces: [
    // Only allow GET /workspaces/{uuid}; explicitly prevents slug endpoints
    // such as /calendar*, /design-md*, and /social-posts from matching.
    {
      methods: ["GET"],
      pattern:
        /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    },
  ],
  // Projects and Drive are denied by default and opened strictly per granted CoworkerGrant scope.
  projects: [],
  drive: [],
};

interface ScopedRoutePattern extends AllowedRoutePattern {
  readonly scope: CoworkerGrantScope;
}

const SCOPED_SUBPATHS_BY_GROUP: Readonly<
  Partial<Record<ThirdPartyCoworkerRouteGroup, readonly ScopedRoutePattern[]>>
> = {
  tasks: [
    {
      methods: ["GET", "POST", "PATCH", "DELETE"],
      pattern: /^\/schedules(?:\/.*)?$/,
      scope: "tasks.create_and_schedule",
    },
  ],
  projects: [
    {
      methods: ["GET"],
      pattern: /^\/(?:[^/]+(?:\/(?:context-md|design-md|brand-brain))?)?$/,
      scope: "workspace.data.read",
    },
    {
      methods: ["PUT", "POST"],
      pattern:
        /^\/[^/]+\/(?:brand-brain(?:\/answers)?|social-posts|newsletter)$/,
      scope: "workspace.data.write",
    },
  ],
  drive: [
    {
      methods: ["GET"],
      pattern:
        /^\/(?:files|folders|resources|search|recents|collections|tables|tasks)(?:\/.*)?$/,
      scope: "workspace.data.read",
    },
    {
      methods: ["POST", "PATCH", "PUT", "DELETE"],
      pattern: /^\/(?:files|folders|tables)(?:\/.*)?$/,
      scope: "workspace.data.write",
    },
  ],
};

function normalizeSubpathForGroup(
  requestPath: string,
  group: ThirdPartyCoworkerRouteGroup,
): string {
  const trimmed = requestPath.replace(/\/+$/, "") || "/";
  const v1Prefix = `/v1/${group}`;
  if (trimmed === v1Prefix) {
    return "/";
  }
  if (trimmed.startsWith(`${v1Prefix}/`)) {
    return trimmed.slice(v1Prefix.length) || "/";
  }
  const barePrefix = `/${group}`;
  if (trimmed === barePrefix) {
    return "/";
  }
  if (trimmed.startsWith(`${barePrefix}/`)) {
    return trimmed.slice(barePrefix.length) || "/";
  }
  return trimmed;
}

export function isThirdPartyCoworkerRouteAllowed(
  group: ThirdPartyCoworkerRouteGroup | undefined,
  method: string,
  requestPath: string,
): boolean {
  if (!group) {
    return false;
  }
  const normalizedMethod = method.toUpperCase();
  const subpath = normalizeSubpathForGroup(requestPath, group);
  return ALLOWED_SUBPATHS_BY_GROUP[group].some(
    (rule) =>
      rule.methods.includes(normalizedMethod) && rule.pattern.test(subpath),
  );
}

export function getRequiredThirdPartyCoworkerScope(
  group: ThirdPartyCoworkerRouteGroup | undefined,
  method: string,
  requestPath: string,
): CoworkerGrantScope | null {
  if (!group) {
    return null;
  }
  const rules = SCOPED_SUBPATHS_BY_GROUP[group];
  if (!rules) {
    return null;
  }
  const normalizedMethod = method.toUpperCase();
  const subpath = normalizeSubpathForGroup(requestPath, group);
  const match = rules.find(
    (rule) =>
      rule.methods.includes(normalizedMethod) && rule.pattern.test(subpath),
  );
  return match?.scope ?? null;
}

/**
 * Centralized fail-closed route guard for non-grandfathered THIRD_PARTY coworkers.
 * Runs after coworkerContextMiddleware and networkScopeMiddleware inside OpenAPIHonoWithAuth.
 */
export function thirdPartyCoworkerRoutePolicyMiddleware(
  group?: ThirdPartyCoworkerRouteGroup,
) {
  return createMiddleware<RoutePolicyEnv>(async (c, next) => {
    const { isAuthenticated, authContext } = c.var;
    let requestNetwork: Network | undefined;
    try {
      requestNetwork = c.var.networkScope?.network;
    } catch {
      // A refused Preprod scope proxy throws on property read; fail closed as preprod.
      requestNetwork = "preprod";
    }
    if (
      isAuthenticated &&
      authContext &&
      isCoworkerAuthContext(authContext) &&
      requestNetwork !== undefined
    ) {
      authContext.requestNetwork = requestNetwork;
    }
    if (
      !isAuthenticated ||
      !isRestrictedThirdPartyCoworker(authContext, requestNetwork)
    ) {
      return await next();
    }

    const baseAllowed = isThirdPartyCoworkerRouteAllowed(
      group,
      c.req.method,
      c.req.path,
    );
    const requiredScope = baseAllowed
      ? null
      : getRequiredThirdPartyCoworkerScope(group, c.req.method, c.req.path);

    if (!baseAllowed && !requiredScope) {
      throw forbidden(
        "Third-party coworkers are not permitted to access this route",
        { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_ROUTE_FORBIDDEN },
      );
    }

    // Resolve CoworkerGrant whenever context headers are present (or a scoped
    // route requires them) to enforce pause/revoke/expiry kill switches across
    // every contextual route and check optional scopes.
    if (requiredScope || authContext.context) {
      if (!authContext.context) {
        if (requiredScope) {
          throw forbidden(
            "Third-party coworkers require a granted workspace scope for this route",
            { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_ROUTE_FORBIDDEN },
          );
        }
      } else {
        const workspace = await workspaceRepository
          .resolveWorkspaceForContext(
            authContext.context.userId,
            authContext.context.organizationId,
            prisma,
          )
          .catch(() => null);
        const grant = workspace
          ? await getCoworkerGrant({
              coworkerId: authContext.coworkerId,
              workspaceId: workspace.id,
            })
          : null;

        if (grant?.pausedAt) {
          throw forbidden("This Coworker is paused in this workspace", {
            kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED,
          });
        }
        if (
          grant &&
          (grant.status === CoworkerGrantStatus.REVOKED ||
            grant.status === CoworkerGrantStatus.DENIED)
        ) {
          throw forbidden("This Coworker grant was revoked or denied", {
            kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED,
          });
        }
        if (grant?.expiresAt && grant.expiresAt <= new Date()) {
          throw forbidden("This Coworker grant has expired", {
            kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED,
          });
        }
        if (requiredScope && !grantHasScope(grant, requiredScope)) {
          throw forbidden(
            `Third-party coworker is missing required scope "${requiredScope}"`,
            { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_ROUTE_FORBIDDEN },
          );
        }
      }
    }

    return await next();
  });
}
