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
import { afterResponse } from "@/helpers/after-response";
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
import { clearMailboxNotifications } from "./mailbox-notification.service";

type InboxOfMailbox = { id: string; resendInboxId: string };

/** The folder as Core keeps it: null for the inbox and for sent mail only. */
export function keptFolder(
  folder: ResendThreadFolder | null | undefined,
): MailboxThreadFolder | null {
  return MAILBOX_THREAD_FOLDERS.find((kept) => kept === folder) ?? null;
}

/**
 * Where Resend has the thread now, which Core's copy trails until the event
 * arrives; null when it does not say soon. Never fails: whoever asks has
 * something to go on without it.
 */
export async function currentThreadFolder(
  resendInboxId: string,
  threadId: string,
): Promise<ResendThreadFolder | null> {
  try {
    const { folder } = await getInboxThread(
      { inboxId: resendInboxId, threadId },
      { waitSeconds: 1 },
      2_000,
    );
    return folder;
  } catch {
    return null;
  }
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
 * something later. Received mail brings a thread back from archive and trash,
 * so an email newer than `at` is later too. The caller holds {@link lockInbox}.
 * False when Core knew better.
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

/**
 * {@link writeThreadFolder} on its own. A Mailbox that is gone needs no note.
 * In spam or trash the thread waits on nobody, so its alerts are read.
 */
async function noteThreadFolder(
  mailbox: InboxOfMailbox,
  threadId: string,
  folder: MailboxThreadFolder | null,
  at: Date,
): Promise<void> {
  const written = await prisma.$transaction(
    async (tx) =>
      (await lockInbox(tx, mailbox)) &&
      (await writeThreadFolder(tx, mailbox.id, threadId, folder, at)),
    RECORD_TRANSACTION,
  );
  if (written && (folder === "spam" || folder === "trash"))
    afterResponse(() =>
      clearMailboxNotifications({ mailboxId: mailbox.id, threadId }, null),
    );
}

/**
 * Brings a thread out of the trash, where Resend destroys new mail after 30
 * days, and returns where it is then. Writes nothing. No lock: a repeat is
 * safe, and whoever sees it fail tries again.
 */
export async function rescueFromTrash(
  { id, resendInboxId }: InboxOfMailbox,
  threadId: string,
): Promise<ResendThreadFolder> {
  const { folder } = await getInboxThread(
    { inboxId: resendInboxId, threadId },
    { waitSeconds: 2 },
  );
  if (folder !== "trash") return folder;
  // shortcut: a move made between the read and this one is undone, until Resend takes a move on a condition.
  await moveInboxThread(
    { inboxId: resendInboxId, threadId, folder: "inbox" },
    {
      waitSeconds: 2,
      beforeCall: () =>
        prisma.mailbox.findFirstOrThrow({
          where: { id, resendInboxId, ...LIVE_MAILBOX_WHERE },
          select: { id: true },
        }),
    },
  );
  return "inbox";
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
 * runs after the wait for Resend's window, just before Resend is asked. Mail
 * received since they asked for the trash brings the thread back: its own event
 * may have found the thread not there yet. Returns where the thread was right
 * before, for an undo; null when Resend did not say.
 */
export async function moveMailboxThread(
  mailbox: InboxOfMailbox,
  threadId: string,
  folder: "inbox" | MailboxThreadFolder,
  recheck: () => Promise<unknown>,
): Promise<"inbox" | MailboxThreadFolder | null> {
  // Resend's own event for the move is newer and repairs a note that failed.
  const at = new Date();
  const from = await currentThreadFolder(mailbox.resendInboxId, threadId);
  let asked = false;
  try {
    try {
      await moveInboxThread(
        { inboxId: mailbox.resendInboxId, threadId, folder },
        {
          waitSeconds: 2,
          beforeCall: async () => {
            await recheck();
            asked = true;
          },
        },
      );
      await noteThreadFolder(mailbox, threadId, keptFolder(folder), at).catch(
        (error) =>
          warn(mailbox.id, "Could not note where a Mailbox thread went", error),
      );
    } finally {
      // Also after a failure, once Resend was asked: it may have made the move.
      if (
        asked &&
        folder === "trash" &&
        (await prisma.mailboxEmail.findFirst({
          where: {
            mailboxId: mailbox.id,
            resendThreadId: threadId,
            direction: "inbound",
            receivedAt: { gt: at },
          },
          select: { id: true },
        }))
      )
        await settleReceivedThread(mailbox, {
          threadId,
          folder: null,
          createdAt: at,
        });
    }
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
  } finally {
    await invalidateMailboxThreadCaches(mailbox.id, threadId).catch(() => {});
  }
  return from && (keptFolder(from) ?? "inbox");
}

/** Follows a move made anywhere, Sokosumi's own included. */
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
  const outcome = live ? "followed" : "not_mailbox";
  tryUseLogger()?.set({
    mailboxFolder: {
      outcome,
      ...(live && { mailboxId: live.id, to: folder }),
    },
  });
  if (!live) return outcome;
  await noteThreadFolder(
    { id: live.id, resendInboxId },
    threadId,
    keptFolder(folder),
    createdAt,
  );
  await invalidateMailboxThreadCaches(live.id, threadId).catch(() => {});
  return outcome;
}

/**
 * Once a received email is recorded: its thread must not be in the trash. Spam
 * and archive stay as Resend says; it brings an archived thread back by itself.
 * Resend is asked unless the event settles it, since an event can name no
 * folder and Core can know of a trash the event does not. Call it after the
 * email's row is committed: a move to the trash that lands later looks for that
 * row. Throws when it failed, for Resend to send the event again.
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
  const { threadId } = email;
  const row = await prisma.mailboxThread.findUnique({
    where: {
      mailboxId_resendThreadId: {
        mailboxId: mailbox.id,
        resendThreadId: threadId,
      },
    },
    select: { folder: true },
  });
  const known = row?.folder ?? null;
  let { folder, createdAt: at } = email;
  if (
    folder !== "spam" &&
    !((folder === "inbox" || folder === "sent") && known !== "trash")
  ) {
    at = new Date();
    folder = await rescueFromTrash(mailbox, threadId);
  }
  const kept = keptFolder(folder);
  if (kept !== known) await noteThreadFolder(mailbox, threadId, kept, at);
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
