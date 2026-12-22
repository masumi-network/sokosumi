import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";

import { getEnv } from "@/config/env";
import { emailMatchesAllowlist } from "@/helpers/email-allowlist";
import { notFound, unprocessableEntity } from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import prisma from "@/lib/db/prisma";
import { retriedTransaction } from "@/lib/db/transaction";
import { createCoreLogger } from "@/lib/evlog";
import type { MailboxCaller } from "@/lib/mailbox/access";
import {
  LIVE_MAILBOX_WHERE,
  MAILBOX_STATE,
  type MailboxAccess,
  mailboxGate,
} from "@/lib/mailbox/config";

const CONFLICT = "The Mailbox roster changed at the same time. Try again.";

const memberSelect = {
  userId: true,
  access: true,
  user: {
    select: { name: true, email: true, emailVerified: true, image: true },
  },
} satisfies Prisma.MailboxMemberSelect;

function toMember({
  userId,
  access,
  user,
}: Prisma.MailboxMemberGetPayload<{ select: typeof memberSelect }>) {
  return {
    userId,
    name: user.name,
    email: user.email,
    image: user.image,
    access: access as MailboxAccess,
    gateOpen:
      user.emailVerified &&
      emailMatchesAllowlist(user.email, mailboxGate(getEnv())?.allowlist ?? []),
  };
}

export async function listMailboxMembers(mailboxId: string) {
  const rows = await prisma.mailboxMember.findMany({
    where: { mailboxId },
    select: memberSelect,
    orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
  });
  return rows.map(toMember);
}

/**
 * Locks the caller and the person as users, then their `Member` rows, until
 * commit, and refuses a caller who no longer manages. Users come first, in
 * account deletion's order, or the two could deadlock.
 */
async function lockPeople(
  tx: Prisma.TransactionClient,
  caller: MailboxCaller,
  userId: string,
): Promise<{ isVerifiedMember: boolean }> {
  const userIds = [...new Set([caller.userId, userId])];
  const users = await tx.$queryRaw<{ id: string; emailVerified: boolean }[]>`
    SELECT "id", "emailVerified" FROM ${sharedTable("user")}
    WHERE "id" = ANY(${userIds}::text[])
    ORDER BY "id"
    FOR SHARE
  `;
  const members = await tx.$queryRaw<{ userId: string; role: string }[]>`
    SELECT "userId", "role" FROM ${sharedTable("member")}
    WHERE "organizationId" = ${caller.organizationId}
      AND "userId" = ANY(${userIds}::text[])
    ORDER BY "id"
    FOR SHARE
  `;
  const callerRole = members.find((m) => m.userId === caller.userId)?.role;
  if (!callerRole || !isOrganizationOwnerOrAdmin(callerRole))
    throw notFound("Not Found");
  return {
    isVerifiedMember:
      members.some((m) => m.userId === userId) &&
      users.some((u) => u.id === userId && u.emailVerified),
  };
}

/**
 * Locks what a roster change rests on until commit (spec T7): the people,
 * then the live Mailbox. An Organization exit then waits and its trigger
 * removes the new grant.
 */
async function lockRosterChange(
  tx: Prisma.TransactionClient,
  caller: MailboxCaller,
  mailboxId: string,
  userId: string,
): Promise<{ isVerifiedMember: boolean }> {
  const people = await lockPeople(tx, caller, userId);
  const mailboxes = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM ${sharedTable("mailbox")}
    WHERE "id" = ${mailboxId}::uuid
      AND "workspaceId" = ${caller.workspaceId}::uuid
      AND "state" = ${MAILBOX_STATE.ACTIVE}
    FOR SHARE
  `;
  if (mailboxes.length === 0) throw notFound("Not Found");
  return people;
}

/** Ids only (spec T16). */
function logRosterChange(
  caller: MailboxCaller,
  mailboxId: string,
  userId: string,
  access: MailboxAccess | null,
) {
  createCoreLogger({
    operation: "mailbox_roster",
    mailboxId,
    workspaceId: caller.workspaceId,
    memberUserId: userId,
    actorUserId: caller.userId,
    access: access ?? "removed",
  }).emit();
}

/** Adds a verified Organization member or sets their level; repeating it changes nothing. */
export async function setMailboxMember(
  caller: MailboxCaller,
  mailboxId: string,
  userId: string,
  access: MailboxAccess,
) {
  const row = await retriedTransaction(async (tx) => {
    const { isVerifiedMember } = await lockRosterChange(
      tx,
      caller,
      mailboxId,
      userId,
    );
    if (!isVerifiedMember)
      throw unprocessableEntity(
        "Only organization members with a verified email can be added.",
      );
    const where = { mailboxId_userId: { mailboxId, userId } };
    // Selecting a relation here would make Prisma read, then insert, and two
    // grants at once would fail; without one it is a single ON CONFLICT.
    await tx.mailboxMember.upsert({
      where,
      create: { mailboxId, userId, access, addedByUserId: caller.userId },
      update: { access },
      select: { id: true },
    });
    return tx.mailboxMember.findUniqueOrThrow({ where, select: memberSelect });
  }, CONFLICT);
  logRosterChange(caller, mailboxId, userId, access);
  return toMember(row);
}

/** Takes a person off the roster; removing someone who is not on it is fine. */
export async function removeMailboxMember(
  caller: MailboxCaller,
  mailboxId: string,
  userId: string,
): Promise<void> {
  const { count } = await retriedTransaction(async (tx) => {
    await lockRosterChange(tx, caller, mailboxId, userId);
    return tx.mailboxMember.deleteMany({ where: { mailboxId, userId } });
  }, CONFLICT);
  if (count > 0) logRosterChange(caller, mailboxId, userId, null);
}

/** Opens the Mailbox to every verified Organization member, or closes it to the roster again. */
export async function setMailboxSharedWithEveryone(
  caller: MailboxCaller,
  mailboxId: string,
  sharedWithEveryone: boolean,
): Promise<void> {
  await retriedTransaction(async (tx) => {
    await lockPeople(tx, caller, caller.userId);
    const { count } = await tx.mailbox.updateMany({
      where: {
        id: mailboxId,
        ...LIVE_MAILBOX_WHERE,
        workspaceId: caller.workspaceId,
      },
      data: { sharedWithEveryone },
    });
    if (count === 0) throw notFound("Not Found");
  }, CONFLICT);
  createCoreLogger({
    operation: "mailbox_roster",
    mailboxId,
    workspaceId: caller.workspaceId,
    actorUserId: caller.userId,
    sharedWithEveryone,
  }).emit();
}
