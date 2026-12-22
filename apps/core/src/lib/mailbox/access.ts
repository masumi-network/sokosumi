import { getEnv } from "@/config/env";
import { emailMatchesAllowlist } from "@/helpers/email-allowlist";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import prisma from "@/lib/db/prisma";
import { LIVE_MAILBOX_WHERE, mailboxGate } from "@/lib/mailbox/config";
import { type AuthenticationContext, isPersonSession } from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";

/** A person who passed the Mailbox gate in an Organization workspace. */
export interface MailboxCaller {
  userId: string;
  workspaceId: string;
  organizationId: string;
  /** Organization owner or admin: manages the roster, never reads by it. */
  canManage: boolean;
}

/**
 * The one guard of every Mailbox route (spec T1, T12): a browser session
 * that impersonates nobody, the gate, a verified email on the allowlist, an
 * Organization workspace and a live `Member` row. Null when any fails, which
 * every route answers as if Mailboxes did not exist. Nothing is cached.
 */
export async function resolveMailboxCaller(
  authContext: AuthenticationContext,
  workspaceContext: WorkspaceContext | null,
): Promise<MailboxCaller | null> {
  if (!isPersonSession(authContext) || authContext.impersonatedBy) return null;
  const gate = mailboxGate(getEnv());
  if (!gate) return null;
  const organizationId = workspaceContext?.organizationId;
  if (!workspaceContext || !organizationId) return null;
  const user = await prisma.user.findUnique({
    where: { id: authContext.userId },
    select: {
      email: true,
      emailVerified: true,
      members: {
        where: { organizationId },
        select: { role: true },
        take: 1,
      },
    },
  });
  if (
    !user?.emailVerified ||
    !emailMatchesAllowlist(user.email, gate.allowlist)
  )
    return null;
  const member = user.members[0];
  if (!member) return null;
  return {
    userId: authContext.userId,
    workspaceId: workspaceContext.workspaceId,
    organizationId,
    canManage: isOrganizationOwnerOrAdmin(member.role),
  };
}

/**
 * The live Mailbox `mailboxId` names in the caller's active Workspace, when
 * the caller is on its roster; null otherwise. Admins get no implicit read.
 */
export function findReadableMailbox(caller: MailboxCaller, mailboxId: string) {
  return prisma.mailbox.findFirst({
    where: {
      id: mailboxId,
      ...LIVE_MAILBOX_WHERE,
      workspaceId: caller.workspaceId,
      members: { some: { userId: caller.userId } },
    },
    select: { id: true, address: true, displayName: true, resendInboxId: true },
  });
}

/**
 * The live Mailbox `mailboxId` names in the caller's active Workspace, when
 * the caller manages its roster; null otherwise. It never grants reading.
 */
export async function findManageableMailbox(
  caller: MailboxCaller,
  mailboxId: string,
) {
  if (!caller.canManage) return null;
  return prisma.mailbox.findFirst({
    where: {
      id: mailboxId,
      ...LIVE_MAILBOX_WHERE,
      workspaceId: caller.workspaceId,
    },
    select: { id: true },
  });
}
