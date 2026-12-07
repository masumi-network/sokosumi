import { createMiddleware } from "hono/factory";

import { requireAssignedOrganizationSeat } from "@/helpers/organization-assigned-seat";
import type { EnvVariables } from "@/lib/hono";
import {
  type AuthenticationContext,
  isCoworkerAuthContext,
  isPersonalSokoBotAuthContext,
  isUserAuthContext,
} from "@/middleware/auth";

export function resolveOrganizationProductSeatUser(
  authContext: AuthenticationContext,
): { organizationId: string; userId: string } | null {
  if (isCoworkerAuthContext(authContext)) {
    return null;
  }
  if (isPersonalSokoBotAuthContext(authContext)) {
    return authContext.organizationId
      ? {
          organizationId: authContext.organizationId,
          userId: authContext.userId,
        }
      : null;
  }
  if (!isUserAuthContext(authContext)) {
    return null;
  }
  if (!authContext.organizationId) {
    return null;
  }
  return {
    organizationId: authContext.organizationId,
    userId: authContext.userId,
  };
}

export const organizationProductSeatMiddleware = createMiddleware<EnvVariables>(
  async (c, next) => {
    if (!c.var.isAuthenticated) {
      return await next();
    }

    const seatUser = resolveOrganizationProductSeatUser(c.var.authContext);
    if (!seatUser) {
      return await next();
    }

    // A member with an assigned seat always has pool access regardless of billing plan.
    if (
      isUserAuthContext(c.var.authContext) &&
      c.var.authContext.organizationId === seatUser.organizationId &&
      c.var.authContext.activeOrganizationMembership?.seatAssignedAt != null
    ) {
      return await next();
    }

    await requireAssignedOrganizationSeat(
      seatUser.userId,
      seatUser.organizationId,
    );
    return await next();
  },
);
