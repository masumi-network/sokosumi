import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";

import { notFound, unprocessableEntity } from "@/helpers/error";
import { retriedTransaction } from "@/lib/db/transaction";
import { createCoreLogger } from "@/lib/evlog";
import { type MailboxCaller, mayManageMailboxes } from "@/lib/mailbox/access";
import { MAILBOX_STATE, type MailboxAccess } from "@/lib/mailbox/config";

import { deleteLostMailboxNotifications } from "./mailbox-notification.service";
import { unassignLostRepliers } from "./mailbox-thread.service";

const CONFLICT = "The Mailbox roster changed at the same time. Try again.";

const memberSelect = {
  userId: true,
  access: true,
  user: { select: { name: true, email: true, image: true } },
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
  };
}

/**
 * Locks what a roster read or change rests on until commit (spec T7), and
 * answers 404 unless the caller still manages this live Mailbox: the caller
 * and the person as users, their `Member` rows, then the Mailbox. Whatever
 * would end either one's right then waits, and an Organization exit's trigger
 * removes the new grant. Users come first, in account deletion's order, or
 * the two could deadlock. The Mailbox lock is the one its own update takes, so
 * two managers switching sharing at once queue instead of deadlocking.
 */
async function lockRoster(
  tx: Prisma.TransactionClient,
  caller: MailboxCaller,
  mailboxId: string,
  userId = caller.userId,
): Promise<{ isVerifiedMember: boolean }> {
  // Spares everyone else the locks; the check that counts comes after them.
  if (!caller.canManage) throw notFound("Not Found");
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
  const mailboxes = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM ${sharedTable("mailbox")}
    WHERE "id" = ${mailboxId}::uuid
      AND "workspaceId" = ${caller.workspaceId}::uuid
      AND "state" = ${MAILBOX_STATE.ACTIVE}
    FOR NO KEY UPDATE
  `;
  const manager = users.find((u) => u.id === caller.userId);
  const role = members.find((m) => m.userId === caller.userId)?.role;
  if (
    !manager ||
    !role ||
    !mayManageMailboxes({ ...manager, role }) ||
    mailboxes.length === 0
  )
    throw notFound("Not Found");
  return {
    isVerifiedMember:
      members.some((m) => m.userId === userId) &&
      users.some((u) => u.id === userId && u.emailVerified),
  };
}

/** The roster, read under the same locks: nobody demoted meanwhile sees it. */
export async function listMailboxMembers(
  caller: MailboxCaller,
  mailboxId: string,
) {
  const rows = await retriedTransaction(async (tx) => {
    await lockRoster(tx, caller, mailboxId);
    return tx.mailboxMember.findMany({
      where: { mailboxId },
      select: memberSelect,
      orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
    });
  }, CONFLICT);
  return rows.map(toMember);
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
    const { isVerifiedMember } = await lockRoster(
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
    await unassignLostRepliers(tx, mailboxId);
    await deleteLostMailboxNotifications(tx, mailboxId);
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
    await lockRoster(tx, caller, mailboxId, userId);
    const removed = await tx.mailboxMember.deleteMany({
      where: { mailboxId, userId },
    });
    await unassignLostRepliers(tx, mailboxId);
    await deleteLostMailboxNotifications(tx, mailboxId);
    return removed;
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
    await lockRoster(tx, caller, mailboxId);
    await tx.mailbox.update({
      where: { id: mailboxId },
      data: { sharedWithEveryone },
      select: { id: true },
    });
    await unassignLostRepliers(tx, mailboxId);
    await deleteLostMailboxNotifications(tx, mailboxId);
  }, CONFLICT);
  createCoreLogger({
    operation: "mailbox_roster",
    mailboxId,
    workspaceId: caller.workspaceId,
    actorUserId: caller.userId,
    sharedWithEveryone,
  }).emit();
}
