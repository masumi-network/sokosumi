import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";

import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { retriedTransaction } from "@/lib/db/transaction";
import { createCoreLogger } from "@/lib/evlog";
import { MAILBOX_STATE } from "@/lib/mailbox/config";
import { deleteLostMailboxNotifications } from "./mailbox-notification.service";

/**
 * Every Mailbox that holds a Resend inbox, for a platform admin. One whose
 * Organization was deleted is closed to readers but still holds its inbox, and
 * so may one whose close did not finish (`closing`).
 */
export async function listConnectedMailboxes() {
  const rows = await prisma.mailbox.findMany({
    where: { state: { in: [MAILBOX_STATE.ACTIVE, MAILBOX_STATE.CLOSING] } },
    select: {
      id: true,
      state: true,
      address: true,
      displayName: true,
      workspace: { select: { organization: { select: { name: true } } } },
    },
    orderBy: { address: "asc" },
  });
  return rows.map(({ workspace, state, ...mailbox }) => ({
    ...mailbox,
    closing: state === MAILBOX_STATE.CLOSING,
    organizationName: workspace?.organization?.name ?? null,
  }));
}

/**
 * Undoes a registration: ends every read at once and frees the inbox and its
 * address, so either may be connected again as a new Mailbox. Resend is not
 * asked and keeps the inbox and its mail. The closed row stays as the record
 * of who disconnected it and why; its address is made one no inbox can have.
 * `recheckOperator` runs once the operator's User row is locked, and throws
 * to write nothing.
 */
export async function disconnectMailbox(
  input: { mailboxId: string; reason: string; operatorUserId: string },
  recheckOperator: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<void> {
  const { mailboxId, reason, operatorUserId } = input;
  const workspaceId = await retriedTransaction(async (tx) => {
    // Users before the Mailbox, the order of every roster write.
    await tx.$executeRaw`SELECT "id" FROM ${sharedTable("user")} WHERE "id" = ${operatorUserId} FOR SHARE`;
    await recheckOperator(tx);
    // Waits for a grant or a webhook write in progress; later ones find it closed.
    await tx.$executeRaw`SELECT "id" FROM ${sharedTable("mailbox")} WHERE "id" = ${mailboxId}::uuid FOR UPDATE`;
    const mailbox = await tx.mailbox.findFirst({
      where: { id: mailboxId, state: MAILBOX_STATE.ACTIVE },
      select: {
        id: true,
        address: true,
        resendInboxId: true,
        registrationReason: true,
        workspaceId: true,
      },
    });
    if (!mailbox) throw notFound("Not Found");
    await tx.mailbox.update({
      where: { id: mailbox.id },
      data: {
        state: MAILBOX_STATE.CLOSED,
        closedAt: new Date(),
        sharedWithEveryone: false,
        resendInboxId: null,
        address: `${mailbox.address} (disconnected ${mailbox.id})`,
        registrationReason: [
          mailbox.registrationReason,
          `Disconnected from inbox ${mailbox.resendInboxId} by ${operatorUserId}: ${reason}`,
        ]
          .filter(Boolean)
          .join("\n"),
      },
      select: { id: true },
    });
    await tx.mailboxMember.deleteMany({ where: { mailboxId: mailbox.id } });
    await deleteLostMailboxNotifications(tx, mailbox.id);
    await tx.mailboxThreadReadState.deleteMany({
      where: { mailboxId: mailbox.id },
    });
    await tx.mailboxThread.deleteMany({ where: { mailboxId: mailbox.id } });
    await tx.mailboxThreadNote.deleteMany({ where: { mailboxId: mailbox.id } });
    await tx.mailboxSavedDraft.deleteMany({ where: { mailboxId: mailbox.id } });
    return mailbox.workspaceId;
  }, "The Mailbox changed at the same time. Try again.");
  // Ids only (spec T16).
  createCoreLogger({
    operation: "mailbox_disconnect",
    mailboxId,
    workspaceId,
    operatorUserId,
  }).emit();
}
