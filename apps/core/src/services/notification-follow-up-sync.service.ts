import * as Sentry from "@sentry/node";
import { NotificationKind, type Prisma } from "@sokosumi/database";
import {
  RESEND_BATCH_MAX_SIZE,
  type SendEmailInput,
  sendEmails,
} from "@/clients/email.client";
import { cusoRoomOf } from "@/helpers/cuso-room-chat-email";
import { NON_PREPROD_NOTIFICATION_WHERE } from "@/helpers/notification-feed";
import {
  FOLLOW_UP_SOURCE_MESSAGE_KEYS,
  followUpEventId,
  followUpMessageKeyFor,
} from "@/helpers/notification-follow-up";
import { buildFollowUpEmail } from "@/helpers/notification-follow-up-email";
import { readNotificationRowJson } from "@/helpers/notification-row-json";
import type { CreateNotificationInput } from "@/helpers/notifications";
import {
  createNotification,
  publishClearedNotifications,
  resolveDelivery,
} from "@/helpers/notifications";
import prisma from "@/lib/db/prisma";

/** How long a notification waits on the reader before it is said again. */
const NOTIFICATION_FOLLOW_UP_DELAY_MS = 24 * 60 * 60 * 1000;

/**
 * How far back of the day-old mark one run looks.
 *
 * Two hours against an hourly run survives one late or missed run. Bounded so a
 * run never re-reads every old unread row; an outage longer than the window
 * loses those reminders.
 */
const NOTIFICATION_FOLLOW_UP_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Page size, not a cap on the run. Not measured.
 *
 * The handler's deadline can end a run anywhere. Consecutive windows overlap by
 * one hour, so an unreached row in the newer half is read again and one in the
 * older half is lost. The run goes oldest first.
 */
export const NOTIFICATION_FOLLOW_UP_PAGE_SIZE = 500;

export interface SendFollowUpsOptions {
  now?: Date;
  /** Ends the run early, checked at the same places as `shouldContinue`. */
  abortSignal?: AbortSignal;
  /**
   * Asked before every read, before every row, and again after the reader's
   * preferences come back. With neither this nor `abortSignal`, a run reads
   * every eligible row.
   */
  shouldContinue?: () => boolean;
}

export interface SendFollowUpsResult {
  /**
   * Notifications this run considered writing a follow-up for. Not the number
   * of rows read: each page reads one extra row.
   */
  examined: number;
  /**
   * Follow-ups this run wrote and left standing. One taken back because its
   * message was deleted is not counted once its row is gone.
   *
   * Normally lower than `examined`: rows sharing a reference and day share one
   * reminder, and silenced or unreadable rows are skipped. Failed writes are in
   * Sentry.
   */
  sent: number;
  /**
   * Reminder emails Resend accepted (not necessarily delivered). A refused
   * chunk is reported to Sentry and not counted.
   */
  emailed: number;
  /**
   * False when the deadline or an abort ended the run first, even before the
   * first read, so it does not imply rows were lost. True does not imply none
   * were: a row whose write throws is skipped.
   */
  reachedEnd: boolean;
}

/** The columns a follow-up is built from: both the `select` and the type. */
const FOLLOW_UP_SOURCE_COLUMNS = {
  id: true,
  // Pages continue after (createdAt, id), and the day scopes the follow-up's
  // event id so one reminder does not mute a room for good.
  createdAt: true,
  userId: true,
  kind: true,
  referenceId: true,
  messageKey: true,
  messageParams: true,
  metadata: true,
} as const;

type FollowUpSource = Prisma.NotificationGetPayload<{
  select: typeof FOLLOW_UP_SOURCE_COLUMNS;
}>;

/**
 * Unread rows like this one in its room or task, for the email to count them.
 * Same message key only, and counted as of now: what the reader will find.
 *
 * Never throws: the reminder is already written, so a failed count costs the
 * number, not the email. null reads as one.
 */
async function unreadRowsLike(source: FollowUpSource): Promise<null | number> {
  try {
    return await prisma.notification.count({
      where: {
        userId: source.userId,
        kind: source.kind,
        referenceId: source.referenceId,
        messageKey: source.messageKey,
        isRead: false,
      },
    });
  } catch (error) {
    Sentry.captureException(error, {
      extra: {
        notificationId: source.id,
        notificationType: "notification-follow-up-count",
      },
    });

    return null;
  }
}

interface FollowUpReader {
  email: string;
  name: null | string;
}

/**
 * Reads the reader an email is addressed to, cached for the run, misses
 * included. A separate read because `Notification` has no `user` relation.
 *
 * Never throws: a failed read must cost the email alone.
 */
function createReaderCache() {
  const readers = new Map<string, FollowUpReader | null>();

  return async function readerFor(
    userId: string,
  ): Promise<FollowUpReader | null> {
    const cached = readers.get(userId);

    if (cached !== undefined) {
      return cached;
    }

    try {
      const reader = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, name: true },
      });

      readers.set(userId, reader);

      return reader;
    } catch (error) {
      Sentry.captureException(error, {
        extra: { userId, notificationType: "notification-follow-up-reader" },
      });
      readers.set(userId, null);

      return null;
    }
  };
}

/** The follow-up this notification would be, or null when it is not one to send. */
function toFollowUpInput(
  source: FollowUpSource,
): CreateNotificationInput | null {
  const messageKey = followUpMessageKeyFor(source.messageKey);

  if (!messageKey) {
    return null;
  }

  // The reminder carries the original's parameters and metadata.
  //
  // Unreadable parameters skip the row: reminders share one event id per room
  // and day, so a wordless one would take the key from healthy rows behind it.
  // `readNotificationRowJson` reports the damage.
  const messageParams = readNotificationRowJson(
    source.messageParams,
    source.id,
    "messageParams",
  );

  if (!messageParams) {
    return null;
  }
  // Metadata only decides where the reminder opens, and a row may have none, so
  // it is not required.
  const metadata = source.metadata
    ? readNotificationRowJson(source.metadata, source.id, "metadata")
    : null;

  return {
    userId: source.userId,
    kind: source.kind,
    referenceId: source.referenceId,
    eventId: followUpEventId(source.referenceId, source.createdAt),
    messageKey,
    messageParams,
    metadata,
  };
}

interface PendingFollowUpEmail {
  notificationId: string;
  email: SendEmailInput;
  chatMessage?: { id: string; roomId: string };
}

/**
 * A reminder whose email has left is no longer revocable. The publish path
 * gives an unsent reminder's shared event id back when the source it points at
 * is gone; an emailed one has to keep it, or the reader is told twice.
 */
async function recordFollowUpEmails(
  chunk: readonly PendingFollowUpEmail[],
  ids: readonly { id: string }[],
): Promise<void> {
  await Promise.all(
    chunk.map((pending, index) => {
      const emailId = ids[index]?.id;

      if (!emailId) {
        return undefined;
      }

      return prisma.notification.updateMany({
        where: { id: pending.notificationId, emailId: null },
        data: { emailId },
      });
    }),
  );
}

/**
 * Hands the pending reminder emails to Resend and empties the list. Returns how
 * many were accepted, and how many reminders were taken back because their
 * source was gone.
 *
 * Chunked here although `sendEmails` chunks too: it throws on the first refused
 * chunk, and the written rows are refused as duplicates next run, so the
 * readers behind it would never be mailed.
 *
 * Never throws: a refused chunk goes to Sentry and the run carries on.
 */
async function flushFollowUpEmails(
  pending: PendingFollowUpEmail[],
): Promise<{ accepted: number; dropped: number }> {
  if (pending.length === 0) {
    return { accepted: 0, dropped: 0 };
  }

  const batch = pending.splice(0, pending.length);
  let accepted = 0;
  let dropped = 0;

  for (let offset = 0; offset < batch.length; offset += RESEND_BATCH_MAX_SIZE) {
    let chunk = batch.slice(offset, offset + RESEND_BATCH_MAX_SIZE);
    let droppedIds: string[] = [];

    try {
      const chatMessages = chunk.flatMap((item) =>
        item.chatMessage ? [item.chatMessage] : [],
      );
      if (chatMessages.length > 0) {
        // A source can disappear while this page is being prepared.
        const liveMessages = await prisma.chatRoomMessage.findMany({
          where: { deletedAt: null, OR: chatMessages },
          select: { id: true, roomId: true },
        });
        const liveRooms = new Map(
          liveMessages.map((message) => [message.id, message.roomId]),
        );
        const droppedItems = chunk.filter(
          (item) =>
            item.chatMessage &&
            liveRooms.get(item.chatMessage.id) !== item.chatMessage.roomId,
        );
        if (droppedItems.length > 0) {
          droppedIds = droppedItems.map((item) => item.notificationId);
          const droppedSet = new Set(droppedIds);
          chunk = chunk.filter((item) => !droppedSet.has(item.notificationId));
        }
      }
      if (chunk.length === 0) continue;
      const ids = await sendEmails(chunk.map((item) => item.email));

      await recordFollowUpEmails(chunk, ids);

      accepted += chunk.length;
    } catch (error) {
      Sentry.captureException(error, {
        extra: {
          batchSize: chunk.length,
          notificationType: "notification-follow-up-email",
        },
      });
    } finally {
      if (droppedIds.length > 0) {
        // Published to every tab that may hold the reminder before the row
        // goes; a failed publish is reported and the delete still runs.
        try {
          // Read first: the publish sends the row as it stands, and an
          // unread row would reach the tabs as one more reminder.
          await prisma.notification.updateMany({
            where: { id: { in: droppedIds }, emailId: null },
            data: { isRead: true, readAt: new Date() },
          });
          await publishClearedNotifications(droppedIds);
          await prisma.notification.deleteMany({
            where: { id: { in: droppedIds }, emailId: null },
          });
          // Counted once the row is gone: a release that fails leaves the
          // reminder standing, and a standing reminder was sent.
          dropped += droppedIds.length;
        } catch (error) {
          Sentry.captureException(error, {
            extra: {
              batchSize: droppedIds.length,
              notificationType: "notification-follow-up-email-release",
            },
          });
        }
      }
    }
  }

  return { accepted, dropped };
}

/**
 * Say once more what nobody opened (SOK-916).
 *
 * A notification still unread a day later gets one follow-up. Only rows
 * delivered in the app are eligible, so silenced categories stay silent.
 *
 * One follow-up per thing per day: the event id derives from the reference and
 * the day, so the notification table's uniqueness stops the second.
 *
 * A row whose write throws costs that reminder only. It is read again only if
 * it sits in the newer half of the window.
 */
export async function sendFollowUps(
  options: SendFollowUpsOptions = {},
): Promise<SendFollowUpsResult> {
  const now = options.now ?? new Date();
  const waitedUntil = new Date(now.getTime() - NOTIFICATION_FOLLOW_UP_DELAY_MS);
  const windowOpened = new Date(
    waitedUntil.getTime() - NOTIFICATION_FOLLOW_UP_WINDOW_MS,
  );

  const outOfTime = () =>
    options.abortSignal?.aborted === true ||
    options.shouldContinue?.() === false;

  let examined = 0;
  let sent = 0;
  let emailed = 0;
  /** Reminder emails written this page, handed over when the page ends. */
  const pendingEmails: PendingFollowUpEmail[] = [];
  const readerFor = createReaderCache();
  let after: { createdAt: Date; id: string } | undefined;
  let stopped = false;

  while (true) {
    if (outOfTime()) {
      stopped = true;
      break;
    }

    const sources = await prisma.notification.findMany({
      select: FOLLOW_UP_SOURCE_COLUMNS,
      where: {
        isRead: false,
        inApp: true,
        AND: [NON_PREPROD_NOTIFICATION_WHERE],
        messageKey: { in: [...FOLLOW_UP_SOURCE_MESSAGE_KEYS] },
        createdAt: {
          // Later pages start at the last page's instant; the OR below does the
          // actual paging.
          ...(after === undefined
            ? { gt: windowOpened }
            : { gte: after.createdAt }),
          lte: waitedUntil,
        },
        // A plain filter rather than Prisma's `cursor`: the position is held in
        // memory, so a row removed between pages cannot lose the place. Source
        // rows stay unread, so "whatever still matches" would not advance.
        ...(after === undefined
          ? {}
          : {
              OR: [
                { createdAt: { gt: after.createdAt } },
                { createdAt: after.createdAt, id: { gt: after.id } },
              ],
            }),
      },
      // `createdAt` alone leaves the order of two rows in the same instant to
      // chance, and the filter above would then skip or repeat them.
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      // One extra row tells whether another page exists, so a deadline cannot
      // report a finished run as cut short.
      take: NOTIFICATION_FOLLOW_UP_PAGE_SIZE + 1,
    });

    const hasMore = sources.length > NOTIFICATION_FOLLOW_UP_PAGE_SIZE;
    const page = sources.slice(0, NOTIFICATION_FOLLOW_UP_PAGE_SIZE);

    for (const source of page) {
      if (outOfTime()) {
        stopped = true;
        break;
      }

      examined += 1;

      const input = toFollowUpInput(source);

      if (!input) {
        continue;
      }

      try {
        // Check source eligibility before reserving the shared daily room key.
        const messageId = input.metadata?.messageId;
        if (
          input.kind === NotificationKind.CHAT &&
          typeof messageId === "string"
        ) {
          const message = await prisma.chatRoomMessage.findFirst({
            where: {
              id: messageId,
              roomId: input.referenceId,
              deletedAt: null,
            },
            select: { id: true, parentMessageId: true },
          });
          if (!message) {
            continue;
          }
          if (message.parentMessageId) {
            const thread = await prisma.chatRoomThreadReadState.findUnique({
              where: {
                userId_parentMessageId: {
                  userId: input.userId,
                  parentMessageId: message.parentMessageId,
                },
              },
              select: { mutedAt: true },
            });
            if (thread?.mutedAt) continue;
          }
        }

        // Asked before the write rather than left to the create path, which
        // stores a hidden row for readers who silenced the category. A hidden
        // reminder reaches nobody and would still be there to explain later.
        // The one exception is a reader who kept the email: that row is what
        // makes the email the only one, so it is worth storing unseen.
        const resolvedDelivery = await resolveDelivery(input);
        // An unverifiable email must not claim an email-only daily reminder.
        const delivery =
          input.kind === NotificationKind.CHAT &&
          typeof messageId !== "string" &&
          resolvedDelivery.email
            ? { ...resolvedDelivery, email: false }
            : resolvedDelivery;

        // Asked again: the read above can cross the deadline.
        if (outOfTime()) {
          stopped = true;
          break;
        }

        // A guess is not an answer here. Everywhere else this read only
        // decides the banner on a row that was going to be written; here it
        // decides whether to write, and its fallback says yes for a reader
        // who may have switched the reminder off. The row stays unread, so
        // the next run reads it again while the window still holds it.
        if (delivery.fellBack) {
          continue;
        }

        // Nowhere to put it and nobody to mail it. Email counts here, or the
        // reminder row's email cell would be a switch that controls nothing
        // for a reader who turned the two cells beside it off (SOK-916).
        if (!delivery.inApp && !delivery.osBanner && !delivery.email) {
          continue;
        }

        // The answer above, not a second read: a preference changed in between
        // would store a hidden row and count it as sent.
        const { notification, created } = await createNotification(
          input,
          prisma,
          delivery,
        );

        if (!created) {
          continue;
        }

        sent += 1;

        // Only for a row this run wrote, so the table's uniqueness also means one
        // email per reminder.
        if (!delivery.email) {
          continue;
        }

        const reader = await readerFor(input.userId);

        if (!reader) {
          continue;
        }

        const email = await buildFollowUpEmail({
          cusoRoom:
            input.kind === NotificationKind.CHAT
              ? await cusoRoomOf(
                  input.referenceId,
                  typeof messageId === "string" ? messageId : null,
                )
              : null,
          kind: input.kind,
          unreadCount: await unreadRowsLike(source),
          messageKey: input.messageKey,
          messageParams: input.messageParams,
          metadata: input.metadata,
          recipientEmail: reader.email,
          recipientName: reader.name,
          referenceId: input.referenceId,
          // The key of the row being reminded about, not the reminder's own.
          // The reminder collapses a family to one key on purpose; the email
          // says what that family's row actually asked for.
          sourceMessageKey: source.messageKey,
        });

        if (email) {
          pendingEmails.push({
            notificationId: notification.id,
            email,
            ...(input.kind === NotificationKind.CHAT &&
            typeof messageId === "string"
              ? { chatMessage: { id: messageId, roomId: input.referenceId } }
              : {}),
          });
        }
      } catch (error) {
        Sentry.captureException(error, {
          extra: {
            notificationId: source.id,
            notificationType: "notification-follow-up",
          },
        });
      }
    }

    // Per page rather than once at the end, so a run the deadline cuts short
    // still sends what it has already written reminders for. The rows in the
    // page are done with either way: the notifications are committed.
    const flushed = await flushFollowUpEmails(pendingEmails);
    emailed += flushed.accepted;
    // Written and then taken back: not reminders this run sent.
    sent -= flushed.dropped;

    const last = page.at(-1);

    if (stopped || !hasMore || !last) {
      break;
    }

    after = { createdAt: last.createdAt, id: last.id };
  }

  return { examined, sent, emailed, reachedEnd: !stopped };
}

export const notificationFollowUpSyncService = {
  sendFollowUps,
};
