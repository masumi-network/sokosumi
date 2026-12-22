import type { Prisma } from "@sokosumi/database";

import { getEnv } from "@/config/env";
import { emailMatchesAllowlist } from "@/helpers/email-allowlist";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import prisma from "@/lib/db/prisma";
import {
  LIVE_MAILBOX_WHERE,
  type MailboxAccess,
  mailboxGate,
} from "@/lib/mailbox/config";
import { type AuthenticationContext, isPersonSession } from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";

/** A person who passed the Mailbox gate in an Organization workspace. */
export interface MailboxCaller {
  userId: string;
  workspaceId: string;
  organizationId: string;
  /** False: only Mailboxes shared with everyone exist for them. */
  onAllowlist: boolean;
  /** Allowlisted owner or admin: manages who reads, never reads by it. */
  canManage: boolean;
}

/**
 * The one guard of every Mailbox route (spec T1, T12): a browser session
 * that impersonates nobody, the gate, a verified email, an Organization
 * workspace, a live `Member` row, and either the allowlist or a Mailbox there
 * that is shared with everyone. Null when any fails, which every route
 * answers as if Mailboxes did not exist. Nothing is cached.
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
  const member = user?.members[0];
  if (!user?.emailVerified || !member) return null;
  const { workspaceId } = workspaceContext;
  const onAllowlist = emailMatchesAllowlist(user.email, gate.allowlist);
  if (!onAllowlist) {
    const shared = await prisma.mailbox.findFirst({
      where: { ...LIVE_MAILBOX_WHERE, workspaceId, sharedWithEveryone: true },
      select: { id: true },
    });
    if (!shared) return null;
  }
  return {
    userId: authContext.userId,
    workspaceId,
    organizationId,
    onAllowlist,
    canManage: onAllowlist && isOrganizationOwnerOrAdmin(member.role),
  };
}

/** What `mailboxAccess` decides on; select it with the caller's id. */
export function mailboxAccessSelect(caller: MailboxCaller) {
  return {
    sharedWithEveryone: true,
    members: { where: { userId: caller.userId }, select: { access: true } },
  } satisfies Prisma.MailboxSelect;
}

/**
 * The one read rule for a live Mailbox of the caller's Workspace: shared with
 * everyone means read and reply, otherwise the caller's roster row counts,
 * and only on the allowlist. Null is no read, admins included.
 */
export function mailboxAccess(
  caller: MailboxCaller,
  mailbox: { sharedWithEveryone: boolean; members: { access: string }[] },
): MailboxAccess | null {
  if (mailbox.sharedWithEveryone) return "reply";
  if (!caller.onAllowlist) return null;
  return (mailbox.members[0]?.access ?? null) as MailboxAccess | null;
}

/**
 * The live Mailbox `mailboxId` names in the caller's active Workspace, when
 * `mailboxAccess` lets the caller read it; null otherwise.
 */
export async function findReadableMailbox(
  caller: MailboxCaller,
  mailboxId: string,
) {
  const mailbox = await prisma.mailbox.findFirst({
    where: {
      id: mailboxId,
      ...LIVE_MAILBOX_WHERE,
      workspaceId: caller.workspaceId,
    },
    select: {
      id: true,
      address: true,
      displayName: true,
      resendInboxId: true,
      ...mailboxAccessSelect(caller),
    },
  });
  return mailbox && mailboxAccess(caller, mailbox) ? mailbox : null;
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
