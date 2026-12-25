import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { HTTPException } from "hono/http-exception";
import { v7 as uuidv7 } from "uuid";

import {
  isMailboxResendFailure,
  listInboxThreads,
  moveInboxThread,
  type Patience,
  type ResendThreadFolder,
} from "@/clients/mailbox-resend.client";
import { notFound, serviceUnavailable, tooManyRequests } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, tryUseLogger } from "@/lib/evlog";
import { invalidateMailboxThreadCaches } from "@/lib/mailbox/cache";
import {
  LIVE_MAILBOX_WHERE,
  MAILBOX_STATE,
  MAILBOX_THREAD_FOLDERS,
  type MailboxThreadFolder,
} from "@/lib/mailbox/config";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";

import { LOCK_TIMEOUT, RECORD_TRANSACTION } from "./mailbox-delivery.service";

type InboxOfMailbox = { id: string; resendInboxId: string };

/** The folder as Core keeps it: null for the inbox and for sent mail only. */
export function keptFolder(
  folder: ResendThreadFolder | null | undefined,
): MailboxThreadFolder | null {
  return MAILBOX_THREAD_FOLDERS.find((kept) => kept === folder) ?? null;
}

/**
 * Notes where Resend has kept the thread since `at`, unless Core knows of
 * something later. Received mail brings a thread back from archive and trash,
 * so an email newer than `at` is later too. Writes nothing once the Mailbox is
 * no longer live; the lock holds off a close.
 */
async function noteThreadFolder(
  mailboxId: string,
  threadId: string,
  folder: MailboxThreadFolder | null,
  at: Date,
): Promise<void> {
  const since = PrismaRaw.sql`${at.toISOString()}::text::timestamp`;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
    const { count } = await tx.mailbox.updateMany({
      where: { id: mailboxId, ...LIVE_MAILBOX_WHERE },
      data: { state: MAILBOX_STATE.ACTIVE },
    });
    if (count === 0) return;
    await tx.$executeRaw`
      INSERT INTO ${sharedTable("mailbox_thread")} AS d
        ("id", "mailboxId", "resendThreadId", "folder", "folderAt")
      SELECT ${uuidv7()}::uuid, ${mailboxId}::uuid, ${threadId}, ${folder}::text, ${since}
      WHERE COALESCE(${folder}::text, 'spam') = 'spam'
        OR NOT EXISTS (
          SELECT 1 FROM ${sharedTable("mailbox_email")} e
          WHERE e."mailboxId" = ${mailboxId}::uuid
            AND e."resendThreadId" = ${threadId}
            AND e."direction" = 'inbound'
            AND e."receivedAt" > ${since}
        )
      ON CONFLICT ("mailboxId", "resendThreadId")
        DO UPDATE SET "folder" = EXCLUDED."folder", "folderAt" = EXCLUDED."folderAt"
        WHERE d."folderAt" IS NULL OR d."folderAt" <= EXCLUDED."folderAt"
    `;
  }, RECORD_TRANSACTION);
}

/**
 * Asks Resend to move the thread, then notes it as of just before Resend was
 * asked: its own event for the move is newer and repairs whatever is lost
 * here. Repeating a move changes nothing.
 */
async function moveThread(
  mailbox: InboxOfMailbox,
  threadId: string,
  folder: "inbox" | MailboxThreadFolder,
  beforeCall?: () => Promise<unknown>,
): Promise<void> {
  let at = new Date();
  await moveInboxThread(
    { inboxId: mailbox.resendInboxId, threadId, folder },
    {
      waitSeconds: 2,
      beforeCall: async () => {
        await beforeCall?.();
        at = new Date();
      },
    },
  );
  await noteThreadFolder(mailbox.id, threadId, keptFolder(folder), at).catch(
    (error: unknown) =>
      warn(mailbox.id, "Could not note where a Mailbox thread went", error),
  );
  await invalidateMailboxThreadCaches(mailbox.id, threadId).catch(() => {});
}

function warn(mailboxId: string, message: string, error: unknown) {
  recordCoreWarning(
    { operation: "mailbox_folder", mailboxId },
    {
      message,
      why: "Resend or the database failed or timed out",
      fix: "None needed: Resend's own event for a move that happened repairs it.",
    },
    { failure: messageSafeErrorFields(error) },
  );
}

/**
 * Moves a thread for a person. `recheck` throws once they may no longer; it
 * runs after the wait for Resend's window, just before Resend is asked.
 */
export async function moveMailboxThread(
  mailbox: InboxOfMailbox,
  threadId: string,
  folder: "inbox" | MailboxThreadFolder,
  recheck: () => Promise<unknown>,
): Promise<void> {
  try {
    await moveThread(mailbox, threadId, folder, recheck);
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    if (isMailboxResendFailure(error, "gone")) throw notFound("Not Found");
    if (isMailboxResendFailure(error, "busy"))
      throw tooManyRequests("Mailbox changes are busy; try again shortly", {
        retryAfterSeconds: 1,
        reportToSentry: false,
      });
    warn(mailbox.id, "Could not move a Mailbox thread", error);
    throw serviceUnavailable("Could not move this thread; try again shortly", {
      retryAfterSeconds: 5,
      reportToSentry: false,
    });
  }
}

/** Follows a move made anywhere, Sokosumi's own included. */
export async function followMailboxThreadFolder(event: {
  inboxId: string;
  threadId: string;
  folder: ResendThreadFolder;
  createdAt: Date;
}): Promise<"not_mailbox" | "followed"> {
  const mailbox = await prisma.mailbox.findFirst({
    where: { resendInboxId: event.inboxId, ...LIVE_MAILBOX_WHERE },
    select: { id: true },
  });
  const outcome = mailbox ? "followed" : "not_mailbox";
  tryUseLogger()?.set({
    mailboxFolder: {
      outcome,
      ...(mailbox && { mailboxId: mailbox.id, to: event.folder }),
    },
  });
  if (!mailbox) return outcome;
  await noteThreadFolder(
    mailbox.id,
    event.threadId,
    keptFolder(event.folder),
    event.createdAt,
  );
  await invalidateMailboxThreadCaches(mailbox.id, event.threadId).catch(
    () => {},
  );
  return outcome;
}

/**
 * After an email was received: its thread belongs in the inbox, unless it is
 * spam. Resend brings an archived thread back by itself and tells only with
 * this email; a trashed one it leaves there, to be destroyed after 30 days
 * with the new email, so Core moves it. Throws when that failed, for Resend to
 * send the event again.
 */
export async function settleReceivedThread(
  mailbox: InboxOfMailbox,
  email: {
    threadId: string;
    /** Where the event says the thread is, when it does. */
    folder: ResendThreadFolder | null;
    createdAt: Date;
  },
): Promise<void> {
  const { threadId, createdAt } = email;
  const known = await prisma.mailboxThread.findUnique({
    where: {
      mailboxId_resendThreadId: {
        mailboxId: mailbox.id,
        resendThreadId: threadId,
      },
    },
    select: { folder: true, folderAt: true },
  });
  // Moved after this email came, so by someone who decided anew.
  if (known?.folderAt && known.folderAt > createdAt) return;
  const folder = email.folder ? keptFolder(email.folder) : known?.folder;
  if (folder === "archive" || folder === "trash") {
    await moveThread(mailbox, threadId, "inbox").catch((error: unknown) => {
      if (!isMailboxResendFailure(error, "gone")) throw error;
    });
    return;
  }
  const kept = folder === "spam" ? folder : null;
  if (kept !== (known?.folder ?? null))
    await noteThreadFolder(mailbox.id, threadId, kept, createdAt);
}

/** A person started it and waits; it shares the window with everyone's reads. */
const FILL: Patience = { waitSeconds: 30 };

/**
 * Notes the folder of every thread that was archived, spam or trash before
 * Core followed folders. Only `scripts/mailbox-fill-folders.mts` runs it. It
 * only reads from Resend and can be repeated.
 */
export async function fillMailboxThreadFolders({
  dryRun,
}: {
  dryRun: boolean;
}): Promise<{ mailboxes: number; threads: number }> {
  const mailboxes = await prisma.mailbox.findMany({
    where: LIVE_MAILBOX_WHERE,
    select: { id: true, resendInboxId: true },
    orderBy: { id: "asc" },
  });
  let threads = 0;
  for (const { id, resendInboxId } of mailboxes) {
    if (!resendInboxId) continue;
    for (const folder of MAILBOX_THREAD_FOLDERS) {
      let after: string | undefined;
      do {
        const at = new Date();
        const page = await listInboxThreads(
          {
            inboxId: resendInboxId,
            limit: 100,
            folders: [folder],
            ...(after ? { after } : {}),
          },
          FILL,
        );
        for (const thread of page.data) {
          threads += 1;
          if (!dryRun) await noteThreadFolder(id, thread.id, folder, at);
        }
        after = page.has_more ? page.data.at(-1)?.id : undefined;
      } while (after);
    }
  }
  return { mailboxes: mailboxes.length, threads };
}
