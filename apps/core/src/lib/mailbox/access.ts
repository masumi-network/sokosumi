import { sharedTable } from "@sokosumi/database/sql-tables";

import { getEnv } from "@/config/env";
import { emailMatchesAllowlist } from "@/helpers/email-allowlist";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import prisma from "@/lib/db/prisma";
import {
  MAILBOX_STATE,
  type MailboxAccess,
  mailboxGate,
} from "@/lib/mailbox/config";
import { type AuthenticationContext, isPersonSession } from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";

/** A Mailbox of the caller's Workspace that is not closed. */
export interface CallerMailbox {
  id: string;
  address: string;
  displayName: string;
  resendInboxId: string | null;
  live: boolean;
  sharedWithEveryone: boolean;
  /** What the caller may do with its mail; null is no read. */
  access: MailboxAccess | null;
}

/** A person who passed the Mailbox gate in an Organization workspace. */
export interface MailboxCaller {
  userId: string;
  workspaceId: string;
  organizationId: string;
  /** Allowlisted owner or admin: manages who reads, never reads by it. */
  canManage: boolean;
  /** Decided with the caller, so never ask the database again for access. */
  mailboxes: CallerMailbox[];
}

/**
 * The whole manage rule for one person's current rows: the gate, a verified
 * email on the allowlist, and an owner or admin role. The guard asks it for
 * the page, and every roster read or change asks it again under its locks.
 */
export function mayManageMailboxes(person: {
  email: string;
  emailVerified: boolean;
  role: string;
}): boolean {
  const gate = mailboxGate(getEnv());
  return (
    gate !== null &&
    person.emailVerified &&
    emailMatchesAllowlist(person.email, gate.allowlist) &&
    isOrganizationOwnerOrAdmin(person.role)
  );
}

interface CallerRow {
  email: string;
  emailVerified: boolean;
  role: string;
  /** Null when the Workspace has no Mailbox. */
  id: string | null;
  address: string;
  displayName: string;
  resendInboxId: string | null;
  state: string;
  sharedWithEveryone: boolean;
  rosterAccess: MailboxAccess | null;
}

/**
 * The one guard of every Mailbox route (spec T1, T12): a browser session
 * that impersonates nobody, the gate, a verified email, an Organization
 * workspace, a live `Member` row, and either the allowlist or a Mailbox there
 * that is shared with everyone. Null when any fails, which every route
 * answers as if Mailboxes did not exist. Nothing is cached.
 *
 * It is also the one read rule. A live Mailbox shared with everyone gives read
 * and reply; otherwise the caller's roster row counts, and only on the
 * allowlist. Admins get no implicit read. Membership, sharing, state and
 * roster come from one statement: read apart, someone who left before a
 * Mailbox was shared could pass as a member and still get its mail.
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
  const { userId } = authContext;
  const { workspaceId } = workspaceContext;
  const rows = await prisma.$queryRaw<CallerRow[]>`
    SELECT u."email", u."emailVerified", m."role",
      b."id", b."address", b."displayName", b."resendInboxId", b."state",
      b."sharedWithEveryone", r."access" AS "rosterAccess"
    FROM ${sharedTable("user")} u
    JOIN ${sharedTable("member")} m
      ON m."userId" = u."id" AND m."organizationId" = ${organizationId}
    LEFT JOIN ${sharedTable("mailbox")} b
      ON b."workspaceId" = ${workspaceId}::uuid
      AND b."state" <> ${MAILBOX_STATE.CLOSED}
    LEFT JOIN ${sharedTable("mailbox_member")} r
      ON r."mailboxId" = b."id" AND r."userId" = u."id"
    WHERE u."id" = ${userId}
    ORDER BY b."createdAt", b."id"
  `;
  const [person] = rows;
  if (!person?.emailVerified) return null;
  const onAllowlist = emailMatchesAllowlist(person.email, gate.allowlist);
  const mailboxes = rows.flatMap((row): CallerMailbox[] => {
    if (row.id === null) return [];
    const live = row.state === MAILBOX_STATE.ACTIVE;
    const granted = row.sharedWithEveryone
      ? "reply"
      : onAllowlist
        ? row.rosterAccess
        : null;
    return [
      {
        id: row.id,
        address: row.address,
        displayName: row.displayName,
        resendInboxId: row.resendInboxId,
        live,
        sharedWithEveryone: row.sharedWithEveryone,
        access: live ? granted : null,
      },
    ];
  });
  if (!onAllowlist && !mailboxes.some((mailbox) => mailbox.access)) return null;
  return {
    userId,
    workspaceId,
    organizationId,
    canManage: mayManageMailboxes(person),
    mailboxes,
  };
}

/** The Mailbox `mailboxId` names, when the caller reads it. */
export function findReadableMailbox(caller: MailboxCaller, mailboxId: string) {
  // PostgreSQL returns UUIDs in lower case; a request may use either.
  const wanted = mailboxId.toLowerCase();
  return caller.mailboxes.find(({ id, access }) => id === wanted && access);
}
