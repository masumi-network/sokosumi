import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { createMiddleware } from "hono/factory";

import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import { forbidden } from "@/helpers/error";
import type { AuthEnv } from "@/middleware/auth";

export type ThirdPartyCoworkerRouteGroup =
  | "tasks"
  | "jobs"
  | "agents"
  | "coworkers"
  | "chats"
  | "users"
  | "workspaces";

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
    // Exclude /workspaces/calendar* and /workspaces/design-md*
    {
      methods: ["GET"],
      pattern: /^\/(?!calendar(?:\/|$)|design-md(?:\/|$))[^/]+$/,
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

/**
 * Centralized fail-closed route guard for non-grandfathered THIRD_PARTY coworkers.
 * Runs right after authMiddleware inside OpenAPIHonoWithAuth.
 */
export function thirdPartyCoworkerRoutePolicyMiddleware(
  group?: ThirdPartyCoworkerRouteGroup,
) {
  return createMiddleware<AuthEnv>(async (c, next) => {
    const { isAuthenticated, authContext } = c.var;
    if (!isAuthenticated || !isRestrictedThirdPartyCoworker(authContext)) {
      return await next();
    }

    if (!isThirdPartyCoworkerRouteAllowed(group, c.req.method, c.req.path)) {
      throw forbidden(
        "Third-party coworkers are not permitted to access this route",
        { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_ROUTE_FORBIDDEN },
      );
    }

    return await next();
  });
}
