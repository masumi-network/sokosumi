import { NotificationKind, type Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  MAILBOX_ASSIGNED_MESSAGE_KEY,
  MAILBOX_NOTE_ADDED_MESSAGE_KEY,
  mailboxNotificationReference,
} from "@sokosumi/utils";

import { markAttentionRead } from "@/helpers/notification-read";
import {
  createNotification,
  deleteNotifications,
  resolveDelivery,
} from "@/helpers/notifications";
import prisma from "@/lib/db/prisma";
import { type MailboxCaller, readableMailboxes } from "@/lib/mailbox/access";
import { shownName } from "@/lib/mailbox/shown-name";
import {
  asMailboxReplier,
  mailboxThreadStates,
} from "./mailbox-thread.service";

/**
 * Who hears about an assignment or an internal note. An alert names the
 * Mailbox and the teammate, never a subject, a sender, an address or the
 * note's text: it also goes out as push and email.
 */
interface MailboxThreadRef {
  mailboxId: string;
  threadId: string;
}

/**
 * Writes one person's alert while nobody can end their access: a roster change
 * either waits and then deletes the alert, or came first and `holds` says no.
 */
async function notify(
  caller: MailboxCaller,
  { mailboxId, threadId }: MailboxThreadRef,
  userId: string,
  { messageKey, eventId }: { messageKey: string; eventId: string },
  holds: (
    tx: Prisma.TransactionClient,
    repliers: Map<string, Date>,
  ) => Promise<boolean>,
): Promise<void> {
  const actor = await prisma.user.findUnique({
    where: { id: caller.userId },
    select: { name: true },
  });
  const mailbox = caller.mailboxes.find(({ id }) => id === mailboxId);
  if (!actor || !mailbox) return;
  const input = {
    userId,
    workspaceId: caller.workspaceId,
    kind: NotificationKind.MAILBOX,
    referenceId: mailboxNotificationReference(mailboxId, threadId),
    eventId,
    messageKey,
    messageParams: {
      actorName: shownName(actor.name),
      mailboxName: mailbox.displayName,
    },
    // Web switches to this Workspace before it opens the thread.
    metadata: { workspaceId: caller.workspaceId },
  };
  // Asked before the transaction, which would hold its locks for the answer.
  const delivery = await resolveDelivery(input);
  await asMailboxReplier(
    caller,
    mailboxId,
    async (tx, repliers) => {
      if (!(await holds(tx, repliers))) return;
      await createNotification(input, tx, {
        ...delivery,
        email: delivery.email && messageKey === MAILBOX_ASSIGNED_MESSAGE_KEY,
      });
    },
    userId,
  );
}

/** Tells the new assignee, unless they took the thread themselves. */
export async function notifyMailboxAssigned(
  caller: MailboxCaller,
  thread: MailboxThreadRef,
  { userId, assignedAt }: { userId: string; assignedAt: Date },
): Promise<void> {
  if (userId === caller.userId) return;
  const at = assignedAt.toISOString();
  await notify(
    caller,
    thread,
    userId,
    { messageKey: MAILBOX_ASSIGNED_MESSAGE_KEY, eventId: at },
    async (tx, repliers) => {
      if (!repliers.has(userId)) return false;
      // Locked, so the next change of the thread clears what is written here.
      const assigned = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM ${sharedTable("mailbox_thread")}
        WHERE "mailboxId" = ${thread.mailboxId}::uuid
          AND "resendThreadId" = ${thread.threadId}
          AND "assigneeUserId" = ${userId}
          AND "assignedAt" = ${at}::text::timestamp
          AND COALESCE("folder", '') NOT IN ('spam', 'trash')
        FOR SHARE
      `;
      return assigned.length > 0;
    },
  );
}

/** Tells the assignee and everyone who wrote an earlier note, never its author. */
export async function notifyMailboxNote(
  caller: MailboxCaller,
  thread: MailboxThreadRef,
  note: { id: string; createdAt: string },
): Promise<void> {
  const { mailboxId, threadId } = thread;
  const [states, earlier] = await Promise.all([
    mailboxThreadStates(mailboxId, [threadId]),
    // Who wrote, never what they wrote.
    prisma.mailboxThreadNote.findMany({
      where: {
        mailboxId,
        resendThreadId: threadId,
        createdAt: { lte: new Date(note.createdAt) },
        id: { not: note.id },
      },
      distinct: ["authorUserId"],
      select: { authorUserId: true },
    }),
  ]);
  const recipients = new Set(earlier.map(({ authorUserId }) => authorUserId));
  recipients.add(states.get(threadId)?.assignee?.id ?? null);
  recipients.delete(caller.userId);
  const results = await Promise.allSettled(
    [...recipients].map(async (userId) => {
      if (!userId) return;
      await notify(
        caller,
        thread,
        userId,
        { messageKey: MAILBOX_NOTE_ADDED_MESSAGE_KEY, eventId: note.id },
        async (tx) => {
          // An earlier author who now only reads still sees the notes.
          const readable = await tx.$queryRaw<unknown[]>`
            ${readableMailboxes(userId, [mailboxId])}
          `;
          return (
            readable.length > 0 &&
            (await tx.mailboxThreadNote.count({ where: { id: note.id } })) > 0
          );
        },
      );
    }),
  );
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
}

/** Whether the person has an unread alert about the thread. */
export async function hasUnreadMailboxNotification(
  { mailboxId, threadId }: MailboxThreadRef,
  userId: string,
): Promise<boolean> {
  const alert = await prisma.notification.findFirst({
    where: {
      userId,
      kind: NotificationKind.MAILBOX,
      referenceId: mailboxNotificationReference(mailboxId, threadId),
      isRead: false,
    },
    select: { id: true },
  });
  return alert !== null;
}

/** Marks the thread's alerts read, for one person or with null for everyone. Never throws. */
export async function clearMailboxNotifications(
  { mailboxId, threadId }: MailboxThreadRef,
  userId: string | null,
): Promise<void> {
  await markAttentionRead(
    userId,
    NotificationKind.MAILBOX,
    mailboxNotificationReference(mailboxId, threadId),
    [MAILBOX_ASSIGNED_MESSAGE_KEY, MAILBOX_NOTE_ADDED_MESSAGE_KEY],
    "mailbox-thread-read",
  );
}

/**
 * Deletes the alerts of everyone who no longer reads the Mailbox. Run it in
 * the transaction that ended the access, after that write and under its
 * Mailbox lock. Leaving the Organization deletes them in its own trigger.
 */
export async function deleteLostMailboxNotifications(
  tx: Prisma.TransactionClient,
  mailboxId: string,
): Promise<void> {
  const ofMailbox = {
    kind: NotificationKind.MAILBOX,
    referenceId: { startsWith: mailboxNotificationReference(mailboxId, "") },
  };
  const alerted = await tx.notification.findMany({
    where: ofMailbox,
    distinct: ["userId"],
    select: { userId: true },
  });
  const lost: string[] = [];
  // One connection, so one after the other; a Mailbox alerts a few people.
  for (const { userId } of alerted) {
    const readable = await tx.$queryRaw<unknown[]>`
      ${readableMailboxes(userId, [mailboxId])}
    `;
    if (readable.length === 0) lost.push(userId);
  }
  if (lost.length > 0)
    await deleteNotifications({ ...ofMailbox, userId: { in: lost } }, tx);
}
