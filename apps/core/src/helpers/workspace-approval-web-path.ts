import prisma from "@/lib/db/prisma";
import {
  type AuthenticationContext,
  isPersonSession,
  requirePersonApproval,
  type UserAuthenticationContext,
} from "@/middleware/auth";

/**
 * Where a person approves Coworker access and vendor grants for their
 * personal workspace (ADR 0077).
 */
export const ACCOUNT_WEB_PATH = "/account";

/** The person a credential acts for, if it names one. */
function personBehind(authContext: AuthenticationContext): string | null {
  if (authContext.actor === "coworker")
    return authContext.context?.userId ?? null;
  return authContext.userId;
}

/**
 * {@link requirePersonApproval} for an organization workspace. An agent is
 * sent to the organization's settings when its person is a member, else to
 * the active organization's settings, so the 403 never names an organization
 * the caller does not belong to. A browser session costs no lookup.
 */
export async function requireOrganizationPersonApproval(
  authContext: AuthenticationContext,
  organizationId: string,
): Promise<UserAuthenticationContext> {
  if (isPersonSession(authContext)) return authContext;

  const userId = personBehind(authContext);
  const organization = userId
    ? await prisma.organization.findFirst({
        where: { id: organizationId, members: { some: { userId } } },
        select: { slug: true },
      })
    : null;
  return requirePersonApproval(
    authContext,
    organization
      ? `/organizations/${encodeURIComponent(organization.slug)}`
      : "/organization",
  );
}

/**
 * {@link requirePersonApproval} for a workspace id (personal or organization).
 * An agent is sent to `/account` for its person's personal workspace, to the
 * organization's settings when its person is a member, or to `/organization`
 * otherwise, so the 403 never leaks an organization the caller cannot access.
 * A browser session costs no lookup.
 */
export async function requireWorkspacePersonApproval(
  authContext: AuthenticationContext,
  workspaceId: string,
): Promise<UserAuthenticationContext> {
  if (isPersonSession(authContext)) return authContext;

  const userId = personBehind(authContext);
  const workspace = userId
    ? await prisma.workspace.findFirst({
        where: {
          id: workspaceId,
          OR: [{ userId }, { organization: { members: { some: { userId } } } }],
        },
        select: {
          userId: true,
          organization: { select: { slug: true } },
        },
      })
    : null;

  const webPath =
    workspace?.userId === userId
      ? ACCOUNT_WEB_PATH
      : workspace?.organization?.slug
        ? `/organizations/${encodeURIComponent(workspace.organization.slug)}`
        : "/organization";
  return requirePersonApproval(authContext, webPath);
}
