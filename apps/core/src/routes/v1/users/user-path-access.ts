import { z } from "@hono/zod-openapi";

import { forbidden } from "@/helpers/error";
import {
  type AuthenticationContext,
  hasAdminRole,
  isCoworkerAuthContext,
  isSokoBotAuthContext,
  isUserAuthContext,
  requireInteractiveAdminAuthContext,
  requireUserContext,
  type UserContext,
} from "@/middleware/auth";

/** Path segment meaning "the authenticated effective user" (session or context). */
export const USERS_PATH_ME = "me" as const;

/** OpenAPI path param: `me` or a concrete user id (see {@link resolveUsersPathUserId}). */
export const usersRoutePathUserIdSchema = z.string().openapi({
  param: { name: "id", in: "path" },
  description:
    "Pass the literal `me` for the authenticated user, or a concrete user id the caller is allowed to resolve. Coworkers and Soko Bots act as their context user only on the few user routes that accept agent context; every other user route answers them 403.",
  example: "me",
});

/**
 * Resolves the first `/{id}` segment on user routes: `me` → effective user id;
 * otherwise enforces {@link requireAccessToTargetUserData}.
 *
 * Coworkers with `X-Context-User-Id` and sokoBots with their fixed owner
 * may resolve that user's tree (path `me` or matching concrete id). Agent
 * access to non-allowlisted subpaths is still rejected by
 * `agentUserRouteAllowlistMiddleware`.
 */
export function resolveUsersPathUserId(
  authContext: AuthenticationContext,
  pathUserSegment: string,
): { resolvedUserId: string; userContext: UserContext } {
  if (pathUserSegment === USERS_PATH_ME) {
    const userContext = requireEffectiveUserPathContext(authContext);
    return {
      resolvedUserId: userContext.userId,
      userContext,
    };
  }

  const userContext = requireAccessToTargetUserData(
    authContext,
    pathUserSegment,
  );
  return { resolvedUserId: pathUserSegment, userContext };
}

/**
 * Effective user for path `me` and self-id access: session user, or
 * an agent owner context.
 */
function requireEffectiveUserPathContext(
  authContext: AuthenticationContext,
): UserContext {
  if (isUserAuthContext(authContext)) {
    return { source: "session", ...authContext };
  }

  if (isCoworkerAuthContext(authContext) || isSokoBotAuthContext(authContext)) {
    return requireUserContext(authContext);
  }

  throw forbidden("User authentication required");
}

/**
 * Ensures the caller may access or mutate data for `resolvedUserId`:
 * - user matches `resolvedUserId`, or is an admin in an interactive session
 * - agent owner context whose `userId` matches `resolvedUserId`
 *
 * Agent callers still need an allowlisted subpath (profile, credits,
 * organizations list/credits).
 */
export function requireAccessToTargetUserData(
  authContext: AuthenticationContext,
  resolvedUserId: string,
): UserContext {
  if (isUserAuthContext(authContext)) {
    if (authContext.userId === resolvedUserId) {
      return { source: "session", ...authContext };
    }
    if (hasAdminRole(authContext.role)) {
      return {
        source: "session",
        ...requireInteractiveAdminAuthContext(authContext),
      };
    }
    throw forbidden("You are not allowed to access this user's data");
  }

  if (isCoworkerAuthContext(authContext) || isSokoBotAuthContext(authContext)) {
    const userContext = requireUserContext(authContext);
    if (userContext.userId !== resolvedUserId) {
      throw forbidden("You are not allowed to access this user's data");
    }
    return userContext;
  }

  throw forbidden("User authentication required");
}
