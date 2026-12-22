import * as Sentry from "@sentry/node";
import type { GenericEndpointContext, Session, User } from "better-auth";
import { setCookieCache } from "better-auth/cookies";

import prisma from "@/lib/db/prisma";
import { resolveFallbackOrganizationId } from "@/services/preferred-workspace.service";

type SessionRead = {
  session: Session & { activeOrganizationId?: string | null };
  user: User;
};

/**
 * Better Auth stores the personal workspace as no active organization, also
 * for a person who has none (ADR 0005): their personal workspace was deleted
 * while this session was on it. Every session read, by Web and by Core's own
 * middleware, answers with an organization they belong to instead.
 *
 * Core caches the session in a cookie, so the stored row may already name an
 * organization the person switched to. Only a row that is still empty is
 * written, and the answer is what the row then holds.
 *
 * Returns the replaced answer, or undefined to keep the original.
 */
export async function moveSessionToExistingWorkspace(
  ctx: GenericEndpointContext & { context: { returned?: unknown } },
): Promise<SessionRead | undefined> {
  if (ctx.path !== "/get-session") return undefined;
  const read = ctx.context.returned as Partial<SessionRead> | null | undefined;
  if (!read?.session || !read.user || read.session.activeOrganizationId) {
    return undefined;
  }

  const { session, user } = read;
  try {
    const organizationId = await resolveFallbackOrganizationId(user.id);
    if (!organizationId) return undefined;

    await prisma.session.updateMany({
      where: { id: session.id, activeOrganizationId: null },
      data: { activeOrganizationId: organizationId },
    });
    const stored = await prisma.session.findUnique({
      where: { id: session.id },
      select: { activeOrganizationId: true },
    });
    if (!stored?.activeOrganizationId) return undefined;

    const moved: SessionRead = {
      session: {
        ...session,
        activeOrganizationId: stored.activeOrganizationId,
      },
      user,
    };
    const dontRememberMe = await ctx.getSignedCookie(
      ctx.context.authCookies.dontRememberToken.name,
      ctx.context.secret,
    );
    // Not `setSessionCookie`: it marks a new sign-in for later after hooks.
    await setCookieCache(ctx, moved, !!dontRememberMe);
    return moved;
  } catch (error) {
    // The session itself is fine: a failed move must not read as signed out.
    Sentry.captureException(error, {
      tags: { context: "session_workspace_move" },
      extra: { userId: user.id },
    });
    return undefined;
  }
}
