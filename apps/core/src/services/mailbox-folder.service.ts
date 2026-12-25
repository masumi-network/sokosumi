import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { HTTPException } from "hono/http-exception";
import { v7 as uuidv7 } from "uuid";

import {
  getInboxThread,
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

/** Holds off a close and a disconnect; false once the Mailbox no longer has this inbox. */
async function lockInbox(
  tx: Prisma.TransactionClient,
  { id, resendInboxId }: InboxOfMailbox,
): Promise<boolean> {
  await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
  await tx.$executeRaw`SELECT 1 FROM ${sharedTable("mailbox")} WHERE "id" = ${id}::uuid FOR SHARE`;
  const live = await tx.mailbox.findFirst({
    where: { id, resendInboxId, ...LIVE_MAILBOX_WHERE },
    select: { id: true },
  });
  return live !== null;
}

/**
 * Notes where Resend has kept the thread since `at`, unless Core knows of
 * something later; false then. Received mail brings a thread back from archive
 * and trash, so an email newer than `at` is later too. The caller holds
 * {@link lockInbox}.
 */
async function writeThreadFolder(
  tx: Prisma.TransactionClient,
  mailboxId: string,
  threadId: string,
  folder: MailboxThreadFolder | null,
  at: Date,
): Promise<boolean> {
  const since = PrismaRaw.sql`${at.toISOString()}::text::timestamp`;
  const written = await tx.$executeRaw`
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
  return written > 0;
}

/** {@link writeThreadFolder} on its own. A Mailbox that is gone needs no note. */
function noteThreadFolder(
  mailbox: InboxOfMailbox,
  threadId: string,
  folder: MailboxThreadFolder | null,
  at: Date,
): Promise<boolean> {
  return prisma.$transaction(
    async (tx) =>
      !(await lockInbox(tx, mailbox)) ||
      (await writeThreadFolder(tx, mailbox.id, threadId, folder, at)),
    RECORD_TRANSACTION,
  );
}

/** Two waits for Resend's window and two calls, as long as a send may take. */
const MOVE_TRANSACTION = { maxWait: 5_000, timeout: 45_000 };

/** Thrown just before a move that is not needed; `folder` is where the thread is, when known. */
class StaysThere extends Error {
  constructor(readonly folder?: MailboxThreadFolder | null) {
    super("The thread stays where it is");
  }
}

/**
 * Asks Resend to move the thread, then notes it as of just before Resend was
 * asked: its own event for the move is newer and repairs a note that failed.
 * Core moves a thread once at a time and keeps the Mailbox's inbox meanwhile.
 * `beforeCall` runs after the wait for Resend's window. False when the Mailbox
 * no longer has the inbox. Repeating a move changes nothing.
 */
async function moveThread(
  mailbox: InboxOfMailbox,
  threadId: string,
  to: "inbox" | MailboxThreadFolder,
  beforeCall: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<boolean> {
  let moved = false;
  let live = true;
  try {
    live = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`mailbox-thread:${mailbox.id}:${threadId}`}::TEXT, 0))`;
      if (!(await lockInbox(tx, mailbox))) return false;
      let at = new Date();
      let folder = keptFolder(to);
      try {
        await moveInboxThread(
          { inboxId: mailbox.resendInboxId, threadId, folder: to },
          {
            waitSeconds: 2,
            beforeCall: () => {
              at = new Date();
              return beforeCall(tx);
            },
          },
        );
        moved = true;
      } catch (error) {
        if (!(error instanceof StaysThere)) throw error;
        if (error.folder === undefined) return true;
        folder = error.folder;
      }
      await writeThreadFolder(tx, mailbox.id, threadId, folder, at);
      return true;
    }, MOVE_TRANSACTION);
  } catch (error) {
    if (!moved) throw error;
    warn(mailbox.id, "Could not note where a Mailbox thread went", error);
  }
  await invalidateMailboxThreadCaches(mailbox.id, threadId).catch(() => {});
  return live;
}

/**
 * Brings a thread back to the inbox for an email received at or after `since`,
 * from wherever Resend says it is now: a move Core has not heard of yet counts
 * too. Spam stays, and so does a thread moved after `since`, by someone who
 * decided anew. Throws unless that is settled, for Resend to send the event
 * again: mail left in the trash is destroyed after 30 days.
 */
async function restoreThread(
  mailbox: InboxOfMailbox,
  threadId: string,
  since: Date,
): Promise<void> {
  // shortcut: a move made in Resend itself between the read and the move below is undone, until Resend takes a move on a condition.
  await moveThread(mailbox, threadId, "inbox", async (tx) => {
    const known = await tx.mailboxThread.findUnique({
      where: {
        mailboxId_resendThreadId: {
          mailboxId: mailbox.id,
          resendThreadId: threadId,
        },
      },
      select: { folder: true, folderAt: true },
    });
    if (known?.folderAt && known.folderAt > since) throw new StaysThere();
    const { folder } = await getInboxThread(
      { inboxId: mailbox.resendInboxId, threadId },
      { waitSeconds: 2 },
    );
    if (folder === "archive" || folder === "trash") return;
    const kept = keptFolder(folder);
    throw new StaysThere(kept === (known?.folder ?? null) ? undefined : kept);
  });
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
    if (!(await moveThread(mailbox, threadId, folder, recheck)))
      throw notFound("Not Found");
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

/**
 * Follows a move made anywhere, Sokosumi's own included. Word of a move to the
 * trash can come after newer mail that Resend put there too; that mail's own
 * event may have named no folder or been capped, so the thread is brought back.
 */
export async function followMailboxThreadFolder(event: {
  inboxId: string;
  threadId: string;
  folder: ResendThreadFolder;
  createdAt: Date;
}): Promise<"not_mailbox" | "followed"> {
  const { inboxId: resendInboxId, threadId, folder, createdAt } = event;
  const live = await prisma.mailbox.findFirst({
    where: { resendInboxId, ...LIVE_MAILBOX_WHERE },
    select: { id: true },
  });
  const mailbox = live && { id: live.id, resendInboxId };
  const outcome = mailbox ? "followed" : "not_mailbox";
  tryUseLogger()?.set({
    mailboxFolder: {
      outcome,
      ...(mailbox && { mailboxId: mailbox.id, to: folder }),
    },
  });
  if (!mailbox) return outcome;
  const noted = await noteThreadFolder(
    mailbox,
    threadId,
    keptFolder(folder),
    createdAt,
  );
  if (!noted && folder === "trash")
    await restoreThread(mailbox, threadId, createdAt);
  await invalidateMailboxThreadCaches(mailbox.id, threadId).catch(() => {});
  return outcome;
}

/**
 * After an email was received: its thread belongs in the inbox, unless it is
 * spam. Resend brings an archived thread back by itself and tells only with
 * this email; a trashed one it leaves there, to be destroyed after 30 days
 * with the new email, so Core moves it. An event that names no folder may hide
 * that, so Resend is asked. Throws when it failed, for Resend to send the event
 * again.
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
  const { threadId, folder, createdAt } = email;
  if (!folder || folder === "archive" || folder === "trash")
    return restoreThread(mailbox, threadId, createdAt);
  const known = await prisma.mailboxThread.findUnique({
    where: {
      mailboxId_resendThreadId: {
        mailboxId: mailbox.id,
        resendThreadId: threadId,
      },
    },
    select: { folder: true },
  });
  const kept = keptFolder(folder);
  if (kept !== (known?.folder ?? null))
    await noteThreadFolder(mailbox, threadId, kept, createdAt);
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
          if (!dryRun)
            await noteThreadFolder(
              { id, resendInboxId },
              thread.id,
              folder,
              at,
            );
        }
        after = page.has_more ? page.data.at(-1)?.id : undefined;
      } while (after);
    }
  }
  return { mailboxes: mailboxes.length, threads };
}
