import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { HTTPException } from "hono/http-exception";

import {
  deleteInbox,
  isMailboxResendFailure,
} from "@/clients/mailbox-resend.client";
import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { retriedTransaction } from "@/lib/db/transaction";
import { createCoreLogger, recordCoreWarning } from "@/lib/evlog";
import { deleteMailboxCaches } from "@/lib/mailbox/cache";
import { MAILBOX_STATE } from "@/lib/mailbox/config";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { deleteLostMailboxNotifications } from "./mailbox-notification.service";
import {
  OPERATOR,
  orRefuseBusy,
  type RegistrationEnv,
  refuse,
  requireRegistrationEnv,
} from "./mailbox-register.service";

/** By then the request that began a close has ended. */
const UNFINISHED_CLOSE_MS = 5 * 60_000;

/**
 * Closes a Mailbox for good: ends every read, then deletes its Resend inbox
 * and Core's copies of its mail (the email rows, who read them and caches). The row stays with
 * its address, so no Mailbox takes that address again. Resend keeps received
 * mail for a period it does not document.
 *
 * The first transaction commits CLOSING, which nothing serves or records mail
 * for and nothing reopens. Whatever fails after it leaves the row CLOSING with
 * its inbox id, `closed` is false, and closing again repeats every step safely.
 *
 * `recheckOperator` throws when the admin may no longer close. It runs in that
 * transaction, with the admin's User row locked, and just before Resend is
 * asked. Accepted windows: a right lost after that second check does not stop
 * the delete; a read already past its own access check may still write a cached
 * copy (ten minutes at most), and a reply its draft row (ids only), which it
 * removes when it finds the Mailbox closed.
 */
export async function closeMailbox(
  input: { mailboxId: string; reason: string; operatorUserId: string },
  env: RegistrationEnv,
  recheckOperator: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<{ closed: boolean }> {
  const { mailboxId, reason, operatorUserId } = input;
  const { cusoInboxId } = requireRegistrationEnv(env);
  const { workspaceId, resendInboxId } = await retriedTransaction(
    async (tx) => {
      // Users before the Mailbox, the order of every roster write.
      await tx.$executeRaw`SELECT "id" FROM ${sharedTable("user")} WHERE "id" = ${operatorUserId} FOR SHARE`;
      await recheckOperator(tx);
      // Waits for a grant, a reply or a webhook write in progress.
      await tx.$executeRaw`SELECT "id" FROM ${sharedTable("mailbox")} WHERE "id" = ${mailboxId}::uuid FOR UPDATE`;
      const mailbox = await tx.mailbox.findFirst({
        where: {
          id: mailboxId,
          state: { in: [MAILBOX_STATE.ACTIVE, MAILBOX_STATE.CLOSING] },
        },
        select: {
          resendInboxId: true,
          registrationReason: true,
          workspaceId: true,
          closedAt: true,
        },
      });
      if (!mailbox) throw notFound("Not Found");
      if (mailbox.resendInboxId?.toLowerCase() === cusoInboxId.toLowerCase())
        refuse("That is Cuso's inbox");
      await tx.mailbox.update({
        where: { id: mailboxId },
        data: {
          state: MAILBOX_STATE.CLOSING,
          closedAt: mailbox.closedAt ?? new Date(),
          sharedWithEveryone: false,
          registrationReason: [
            mailbox.registrationReason,
            `Closing, with inbox ${mailbox.resendInboxId}, by ${operatorUserId}: ${reason}`,
          ]
            .filter(Boolean)
            .join("\n"),
        },
        select: { id: true },
      });
      await tx.mailboxMember.deleteMany({ where: { mailboxId } });
      await deleteLostMailboxNotifications(tx, mailboxId);
      return mailbox;
    },
    "The Mailbox changed at the same time. Try again.",
  );

  try {
    if (resendInboxId)
      await orRefuseBusy(
        deleteInbox(resendInboxId, {
          ...OPERATOR,
          beforeCall: () => prisma.$transaction(recheckOperator),
        }),
      ).catch((error: unknown) => {
        // The inbox is gone. No proof that its mail is (spec T13).
        if (!isMailboxResendFailure(error, "gone")) throw error;
      });
    await prisma.mailboxEmail.deleteMany({ where: { mailboxId } });
    await prisma.mailboxThreadReadState.deleteMany({ where: { mailboxId } });
    await prisma.mailboxThread.deleteMany({ where: { mailboxId } });
    await prisma.mailboxThreadNote.deleteMany({ where: { mailboxId } });
    await prisma.mailboxSavedDraft.deleteMany({ where: { mailboxId } });
    await deleteMailboxCaches(mailboxId);
    // Last, so CLOSED means done. A CLOSED row that keeps its inbox id is an
    // unreconciled create (`mailbox-create.service.ts`).
    await prisma.mailbox.updateMany({
      where: { id: mailboxId, state: MAILBOX_STATE.CLOSING },
      data: { state: MAILBOX_STATE.CLOSED, resendInboxId: null },
    });
  } catch (error) {
    // Ids and the error class only (spec T16).
    recordCoreWarning(
      { operation: "mailbox_close", mailboxId, workspaceId, operatorUserId },
      {
        message: "A Mailbox close did not finish",
        why: "Resend, Redis or the database did not confirm it, or the admin's right ended",
        fix: "Nobody can open the Mailbox. Finish closing it at /admin/mailboxes.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    // The recheck's own answer: this admin may not finish it.
    if (error instanceof HTTPException) throw error;
    return { closed: false };
  }
  createCoreLogger({
    operation: "mailbox_close",
    mailboxId,
    workspaceId,
    operatorUserId,
  }).emit();
  return { closed: true };
}

/** Reports closes an admin must finish. Deletes nothing: only an admin's own request does. */
export async function reportUnfinishedMailboxCloses(): Promise<{
  unfinishedCloses: number;
}> {
  const mailboxes = await prisma.mailbox.findMany({
    where: {
      state: MAILBOX_STATE.CLOSING,
      closedAt: { lt: new Date(Date.now() - UNFINISHED_CLOSE_MS) },
    },
    select: { id: true },
    orderBy: { closedAt: "asc" },
    take: 20,
  });
  if (mailboxes.length > 0)
    recordCoreWarning(
      { operation: "mailbox_close" },
      {
        message: "Mailboxes wait for an admin to finish closing them",
        why: "Their inbox or Sokosumi's copies of their mail may still exist",
        fix: "Finish closing each at /admin/mailboxes.",
      },
      { mailboxes },
    );
  return { unfinishedCloses: mailboxes.length };
}
