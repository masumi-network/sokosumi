import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";

import { getEnv } from "@/config/env";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import prisma from "@/lib/db/prisma";
import { MAILBOX_STATE, type MailboxAccess } from "@/lib/mailbox/config";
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

/** A person who reads or manages a live Mailbox of their Organization workspace. */
export interface MailboxCaller {
  userId: string;
  workspaceId: string;
  organizationId: string;
  /** Owner or admin: manages who reads, never reads by it. */
  canManage: boolean;
  /** Decided with the caller, so never ask the database again for access. */
  mailboxes: CallerMailbox[];
}

/**
 * The whole manage rule for one person's current rows: Mailboxes are on, a
 * verified email, and an owner or admin role. The guard asks it for the page,
 * and every roster read or change asks it again under its locks.
 */
export function mayManageMailboxes(person: {
  emailVerified: boolean;
  role: string;
}): boolean {
  return (
    Boolean(getEnv().MAILBOX_DOMAIN) &&
    person.emailVerified &&
    isOrganizationOwnerOrAdmin(person.role)
  );
}

interface CallerRow {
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
 * that impersonates nobody, MAILBOX_DOMAIN, a verified email, an Organization
 * workspace, a live `Member` row, and a live Mailbox there that the caller
 * reads or manages. Null when any fails, which every route answers as if
 * Mailboxes did not exist. Nothing is cached.
 *
 * It is also the one read rule. A live Mailbox shared with everyone gives read
 * and reply; otherwise only the caller's roster row counts. Admins get no
 * implicit read. Membership, sharing, state and
 * roster come from one statement: read apart, someone who left before a
 * Mailbox was shared could pass as a member and still get its mail.
 */
export async function resolveMailboxCaller(
  authContext: AuthenticationContext,
  workspaceContext: WorkspaceContext | null,
  db: Pick<typeof prisma, "$queryRaw"> = prisma,
): Promise<MailboxCaller | null> {
  if (!isPersonSession(authContext) || authContext.impersonatedBy) return null;
  if (!getEnv().MAILBOX_DOMAIN) return null;
  const organizationId = workspaceContext?.organizationId;
  if (!workspaceContext || !organizationId) return null;
  const { userId } = authContext;
  const { workspaceId } = workspaceContext;
  const rows = await db.$queryRaw<CallerRow[]>`
    SELECT u."emailVerified", m."role",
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
  const mailboxes = rows.flatMap((row): CallerMailbox[] => {
    if (row.id === null) return [];
    const live = row.state === MAILBOX_STATE.ACTIVE;
    const granted = row.sharedWithEveryone ? "reply" : row.rosterAccess;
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
  const canManage = mayManageMailboxes(person);
  if (!mailboxes.some(({ live, access }) => access || (canManage && live)))
    return null;
  return {
    userId,
    workspaceId,
    organizationId,
    canManage,
    mailboxes,
  };
}

/**
 * The read rule above as rows, for a statement that must decide access and use
 * it at once: those of `mailboxIds` that `userId` reads now, and when their
 * unread mail starts. That is when their access did (on the roster, or once
 * both sharing and membership held, whichever came first), but never before
 * unread state shipped. LEAST and GREATEST skip nulls, so a missing grant
 * drops out. `userId` can be a column of the statement around it.
 */
export function readableMailboxes(
  userId: string | Prisma.Sql,
  mailboxIds: string[],
) {
  return Prisma.sql`
    SELECT b."id", m."id" AS "memberId", GREATEST(b."unreadSince", LEAST(
      r."createdAt",
      CASE WHEN b."sharedWithEveryone"
        THEN GREATEST(b."sharedWithEveryoneAt", m."createdAt") END
    )) AS "since"
    FROM ${sharedTable("mailbox")} b
    JOIN ${sharedTable("workspace")} w ON w."id" = b."workspaceId"
    JOIN ${sharedTable("member")} m
      ON m."organizationId" = w."organizationId" AND m."userId" = ${userId}
    JOIN ${sharedTable("user")} u ON u."id" = m."userId" AND u."emailVerified"
    LEFT JOIN ${sharedTable("mailbox_member")} r
      ON r."mailboxId" = b."id" AND r."userId" = m."userId"
    WHERE b."id" = ANY(${mailboxIds}::uuid[])
      AND b."state" = ${MAILBOX_STATE.ACTIVE}
      AND (b."sharedWithEveryone" OR r."id" IS NOT NULL)`;
}

/**
 * Everyone who may reply from the live Mailbox now, as rows, and when that
 * access began: `readableMailboxes` for all people at once, without those who
 * only read. The roster keeps no time for a change of level, so someone raised
 * to reply counts from when they were added: a change that ends the access must
 * call `unassignLostRepliers`.
 */
export function mailboxRepliers(mailboxId: string) {
  return Prisma.sql`
    SELECT u."id", u."name", u."image", LEAST(
      CASE WHEN r."access" = 'reply' THEN r."createdAt" END,
      CASE WHEN b."sharedWithEveryone"
        THEN GREATEST(b."sharedWithEveryoneAt", m."createdAt") END
    ) AS "since"
    FROM ${sharedTable("mailbox")} b
    JOIN ${sharedTable("workspace")} w ON w."id" = b."workspaceId"
    JOIN ${sharedTable("member")} m ON m."organizationId" = w."organizationId"
    JOIN ${sharedTable("user")} u ON u."id" = m."userId" AND u."emailVerified"
    LEFT JOIN ${sharedTable("mailbox_member")} r
      ON r."mailboxId" = b."id" AND r."userId" = m."userId"
    WHERE b."id" = ${mailboxId}::uuid
      AND b."state" = ${MAILBOX_STATE.ACTIVE}
      AND (b."sharedWithEveryone" OR r."access" = 'reply')`;
}

/** The Mailbox `mailboxId` names, when the caller reads it. */
export function findReadableMailbox(caller: MailboxCaller, mailboxId: string) {
  // PostgreSQL returns UUIDs in lower case; a request may use either.
  const wanted = mailboxId.toLowerCase();
  return caller.mailboxes.find(({ id, access }) => id === wanted && access);
}
