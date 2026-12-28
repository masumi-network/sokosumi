import * as Sentry from "@sentry/node";
import {
  type Notification,
  NotificationKind,
  type Prisma,
} from "@sokosumi/database";
import {
  CHAT_ROOM_MESSAGE_MESSAGE_KEY,
  isFollowUpMessageKey,
  type NotificationCategory,
} from "@sokosumi/utils";

import { cancelEmail, sendEmail } from "@/clients/email.client";
import {
  hasCalendarWorkspaceAccess,
  lockCalendarWorkspaceMembership,
} from "@/helpers/calendar-membership-fence";
import { cusoRoomOf } from "@/helpers/cuso-room-chat-email";
import {
  lockNotificationEmailSource,
  type NotificationEmailSource,
  notificationEmailContentRevision,
  notificationEmailSource,
  withoutLostMessage,
} from "@/helpers/notification-chat-email-source";
import { toNotificationCategory } from "@/helpers/notification-delivery";
import {
  buildNotificationEmail,
  notificationEmailDelayMs,
  roomUnreadCountOf,
} from "@/helpers/notification-email";
import { readString } from "@/helpers/notification-email-link";
import { readNotificationRowJson } from "@/helpers/notification-row-json";
import { hasAppInFront } from "@/lib/ably/channel-occupancy";
import prisma from "@/lib/db/prisma";
import {
  isEvalOrganizationNow,
  isEvalWorkspaceNow,
} from "@/lib/evals/eval-guard";
import {
  evalWorldWorkspace,
  runInEvalWorld,
} from "@/lib/evals/eval-world-context";

/**
 * Email the reader who is not looking (SOK-1090).
 *
 * Decided once, when the notification is written, rather than by a job that
 * wakes up to check. Nothing in front of the reader: the email goes now. The
 * app in front, as the tab they are on or the app in the foreground: Resend
 * is handed the email with a send time a few minutes out, and told to drop
 * it if the reader gets to the notification first. That is the whole mechanism;
 * there is no scheduler in this app.
 *
 * Meant for `waitUntil`. The reader's request has been answered by the time
 * this runs, and a caller inside a transaction has not committed yet, so it
 * waits for the row to become visible before it does anything.
 */

/**
 * Resend allows two requests a second. Every send and cancel one instance of
 * this app makes for notifications goes through one queue with this much
 * room between them, so a room mention with thirty readers is thirty
 * requests over fifteen seconds rather than thirty refusals.
 *
 * One instance, not the deployment: the queue is module state, and Vercel
 * runs concurrent invocations on separate instances. Two instances sending
 * at once can still be refused, and a refusal is reported and the email is
 * not retried.
 *
 * The queue is served inside `waitUntil`, which Vercel ends with the
 * invocation at `maxDuration` (300 seconds, in `apps/core/vercel.json`). So
 * roughly six hundred requests fit on one instance, and a room larger than
 * that loses the tail of its emails with nothing reported. Raising the
 * ceiling means asking Resend for more than two requests a second, not a
 * longer function.
 */
const RESEND_REQUEST_GAP_MS = 500;

/**
 * How long to wait for the row to commit, and how often to look.
 *
 * The vendor-grant and coworker-access requests write their notifications
 * inside the transaction that records the request. A transaction that takes
 * longer than this has been rolled back, or is slower than anything those
 * paths do, and the email is skipped rather than sent for a row that may not
 * exist.
 */
const COMMIT_WAIT_ATTEMPTS = 5;
const COMMIT_WAIT_MS = 1_000;
const EMAIL_CONTENT_REFRESH_ATTEMPTS = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let resendQueue: Promise<unknown> = Promise.resolve();

/** Run one Resend request after the one before it, with the gap between. */
function withResendGap<T>(request: () => Promise<T>): Promise<T> {
  const next = resendQueue.then(request);

  resendQueue = next.then(
    () => sleep(RESEND_REQUEST_GAP_MS),
    () => sleep(RESEND_REQUEST_GAP_MS),
  );

  return next;
}

/**
 * The row as committed, or null when it never appeared.
 *
 * A row that never appears is a rolled-back transaction, which is nothing to
 * report, or one slower than the wait, which is: that email is dropped, and
 * the wait is the number to raise.
 */
async function committedRow(id: string): Promise<Notification | null> {
  for (let attempt = 0; attempt < COMMIT_WAIT_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await sleep(COMMIT_WAIT_MS);
    }

    const row = await prisma.notification.findUnique({
      where: { id },
    });

    if (row) {
      return row;
    }
  }

  Sentry.captureMessage("Notification row never committed; email skipped", {
    level: "warning",
    extra: { notificationId: id, notificationType: "notification-email" },
  });

  return null;
}

/**
 * The categories one email speaks for, besides itself.
 *
 * Everything a room can say is one email: a mention, a direct message and
 * the room's other messages are read as a whole when the reader opens it, so
 * whichever arrives first mails for all of them and the rest hold back
 * (SOK-1142). A task is the opposite case. The question it asked and the
 * finish it reports are cleared by different things, and a reader who turned
 * the finished-task email on expects it whether or not they answered the
 * question, so an unread question row never holds a finish out of the inbox.
 */
const SHARED_EMAIL_CATEGORIES: readonly NotificationCategory[] = [
  "CHAT_ROOM_MESSAGE",
  "CHAT_MENTION",
  "CHAT_DIRECT_MESSAGE",
];

function sameEmailScope(
  left: NotificationCategory,
  right: NotificationCategory | null,
): boolean {
  return (
    left === right ||
    (right !== null &&
      SHARED_EMAIL_CATEGORIES.includes(left) &&
      SHARED_EMAIL_CATEGORIES.includes(right))
  );
}

/**
 * Whether the reader was already emailed about this thing.
 *
 * One email per reader, reference and email scope while the earlier row is
 * unread: a task that asks for input and then for approval is one email.
 * Read is where that ends, because the reader has seen the first one by then.
 *
 * Only rows the reader can read count. Opening a room reads every row of the
 * room, hidden or not, so a hidden chat row that was emailed still speaks for
 * the room. A task or system row written with In app off is in no list the
 * reader can open (`notificationFeedWhere` keeps it out of every read there).
 * A banner click reaches it, and so does the write that clears a task's
 * attention rows when the run settles or its credits come back, and the one
 * that clears a request that was resolved, and archiving a task clears every
 * attention row it has. A finished task's row is reached by the click alone:
 * a reader who never clicks would otherwise have every later email about that
 * task held back for good. The cost: a reader with In app off and Email on is
 * mailed per event rather than per unread thing.
 *
 * The keys of a category are not listed anywhere on their own, so the rows
 * are read and sorted the way the delivery sorts them.
 */
async function alreadyEmailed(
  notification: Notification,
  category: NotificationCategory,
): Promise<boolean> {
  const earlier = await prisma.notification.findMany({
    where: {
      userId: notification.userId,
      kind: notification.kind,
      referenceId: notification.referenceId,
      network: notification.network,
      ...(notification.kind === NotificationKind.CHAT ? {} : { inApp: true }),
      isRead: false,
      emailId: { not: null },
      id: { not: notification.id },
    },
    select: { messageKey: true },
  });

  return earlier.some(
    (row) =>
      (notification.kind !== NotificationKind.PROJECT ||
        row.messageKey === notification.messageKey) &&
      sameEmailScope(
        category,
        toNotificationCategory(notification.kind, row.messageKey),
      ),
  );
}

/**
 * Whether the reader has the app in front, with an unknown counted as no.
 *
 * No is the answer that still reaches the reader: the email goes now, and a
 * reader who was looking gets one email they could have done without. Yes
 * would hold the email back on an answer nobody gave.
 */
async function appInFront(notification: Notification): Promise<boolean> {
  try {
    return await hasAppInFront(notification.userId);
  } catch (error) {
    Sentry.captureException(error, {
      extra: {
        notificationId: notification.id,
        userId: notification.userId,
        notificationType: "notification-email-occupancy",
      },
    });

    return false;
  }
}

/**
 * When this notification's email leaves, or null to send it now.
 *
 * A room message always waits out its delay, whether or not the reader is
 * looking. The wait is what lets the messages that follow join the row the
 * email stands for, so the inbox gets one email that counts them rather than
 * one about the first of them (SOK-1142). Everything else asks the reader:
 * nothing in front of them means the email is wanted now.
 */
async function sendTimeFor(
  notification: Notification,
  delayMs: number,
): Promise<Date | null> {
  if (notification.messageKey === CHAT_ROOM_MESSAGE_MESSAGE_KEY) {
    // A row that still holds a scheduled email has promised its time, and a
    // send that replaces that email keeps it, as a resend does: the two can
    // meet under one idempotency key, and Resend refuses the second of two
    // sends under one key that name different times (409).
    const held = notification.emailScheduledAt?.getTime();
    if (held !== undefined && held > Date.now()) return new Date(held);
    // Counted from the row rather than from now. The first send and a
    // recovery send that a counted arrival starts while the first is still
    // in flight share one idempotency key when both read the same row, and
    // Resend refuses the second of two sends under one key that name
    // different times (409). Both name the time the row promised. When the
    // arrival moved the row first the keys differ, and the refresh takes
    // the older email back. A row whose promised time has passed, because
    // its first send never left, waits the delay out again.
    const promised = notification.createdAt.getTime() + delayMs;
    return new Date(promised > Date.now() ? promised : Date.now() + delayMs);
  }

  return (await appInFront(notification))
    ? new Date(Date.now() + delayMs)
    : null;
}

export interface DispatchNotificationEmailOptions {
  /**
   * The send time to keep, rather than deciding one.
   *
   * Passed when a room's email is sent again because another message joined
   * the row: the reader was promised the inbox in ten minutes, and deciding
   * a fresh delay on every message would push a busy room's email away for
   * as long as anyone kept writing.
   */
  scheduledAt?: Date | null;
}

/**
 * Send, or schedule, the email for a notification that was just written.
 *
 * Never throws, and does nothing for a row that is not emailed at the event:
 * a category outside the delay table, a follow-up (its sync mails it), a key
 * inside an emailing category with no template. The caller has already asked
 * the reader's preferences; this asks everything else.
 */
export async function dispatchNotificationEmail(
  notification: Notification,
  options: DispatchNotificationEmailOptions = {},
): Promise<void> {
  return dispatchNotificationEmailRevision(
    notification,
    options,
    EMAIL_CONTENT_REFRESH_ATTEMPTS,
  );
}

/**
 * Whether a notification belongs to a registered eval lane, checked against
 * the lane table right before its email would be sent (never by address):
 * inside a lane turn's eval-world mark, by its workspace or organization,
 * or, for a chat row that has neither (a room guest's), by its room's
 * organization. Any other notification is unchanged.
 */
async function isEvalLaneNotification(
  notification: Notification,
): Promise<boolean> {
  if (evalWorldWorkspace()) return true;
  if (notification.workspaceId)
    return isEvalWorkspaceNow(prisma, notification.workspaceId);
  if (notification.organizationId)
    return isEvalOrganizationNow(notification.organizationId);
  if (notification.kind !== NotificationKind.CHAT || !notification.referenceId)
    return false;
  const room = await prisma.chatRoom.findUnique({
    where: { id: notification.referenceId },
    select: { organizationId: true },
  });
  return room?.organizationId
    ? isEvalOrganizationNow(room.organizationId)
    : false;
}

/** Runs a Resend call in the eval world for a lane notification. */
function inEvalLane<T>(simulated: boolean, run: () => Promise<T>): Promise<T> {
  return simulated && !evalWorldWorkspace()
    ? runInEvalWorld(EVAL_NOTIFICATION_LANE, run)
    : run();
}

/** The mark's label for a lane notification's email outside a turn. */
const EVAL_NOTIFICATION_LANE = "eval-lane-notification";

async function dispatchNotificationEmailRevision(
  notification: Notification,
  options: DispatchNotificationEmailOptions,
  remainingRefreshes: number,
): Promise<void> {
  let unpersistedScheduledEmailId: string | null = null;
  // Decided right before the send: a registered eval lane's email is
  // simulated, and leaves no provider schedule behind for anything to cancel.
  let simulated = false;
  let refresh: Notification | null = null;
  try {
    if (
      notification.network === "preprod" ||
      isFollowUpMessageKey(notification.messageKey)
    ) {
      return;
    }

    const category = toNotificationCategory(
      notification.kind,
      notification.messageKey,
    );
    const delayMs = notificationEmailDelayMs(category);

    if (category === null || delayMs === null) {
      return;
    }

    const row = await committedRow(notification.id);

    if (!row || row.isRead) {
      return;
    }
    let source: NotificationEmailSource = "message";
    if (notification.kind === NotificationKind.CHAT) {
      notification = row;
      source = await notificationEmailSource(notification);
      if (source === "none") return;
    }

    const reader = await prisma.user.findUnique({
      where: { id: notification.userId },
      select: { email: true, name: true },
    });

    if (!reader) {
      return;
    }

    const messageParams = readNotificationRowJson(
      notification.messageParams,
      notification.id,
      "messageParams",
    );
    const metadata =
      notification.metadata === null
        ? null
        : readNotificationRowJson(
            notification.metadata,
            notification.id,
            "metadata",
          );

    // A column that will not read has been named by the reader above. No
    // email is built from half a row.
    if (
      messageParams === null ||
      (notification.metadata !== null && metadata === null)
    ) {
      return;
    }

    // A row kept for its earlier arrivals says nothing of the message it
    // lost: the email names the room and its tally, and links to the room.
    const spoken =
      source === "room"
        ? withoutLostMessage(messageParams, metadata)
        : { messageParams, metadata };
    const email = await buildNotificationEmail({
      // A Cuso's room sends CMO's email, about the message the row speaks for.
      cusoRoom:
        notification.kind === NotificationKind.CHAT
          ? await cusoRoomOf(
              notification.referenceId,
              readString(spoken.metadata, "messageId"),
            )
          : null,
      kind: notification.kind,
      referenceId: notification.referenceId,
      messageKey: notification.messageKey,
      messageParams: spoken.messageParams,
      metadata: spoken.metadata,
      network: row.network,
      recipientEmail: reader.email,
      recipientName: reader.name,
    });

    if (!email) {
      return;
    }

    const scheduledAt =
      options.scheduledAt !== undefined
        ? options.scheduledAt
        : await sendTimeFor(notification, delayMs);

    // The row's state, the earlier-email check, the send and the write are
    // one turn of the queue, so two notifications for one reader that arrive
    // together on one instance are asked one after the other: the second
    // sees the first's email on its row rather than both passing the check
    // before either has sent. Two instances can still both send; the row's
    // idempotency key does not cover that, since the rows differ.
    const liveUnreadRecipient = async (
      client: Prisma.TransactionClient | typeof prisma,
    ): Promise<boolean> => {
      // Read again at this row's turn rather than before it. A room of
      // thirty waits half a second a row, and in that time the reader can
      // read the notification, or the request it is about can be resolved,
      // which takes the row away. Either way the email would ask for
      // something nobody is asking any more.
      const live = await client.notification.findUnique({
        where: { id: notification.id },
      });

      if (!live || live.isRead) {
        return false;
      }
      if (
        notification.kind === NotificationKind.CHAT &&
        (live.messageParams !== notification.messageParams ||
          live.metadata !== notification.metadata)
      ) {
        refresh = live;
        return false;
      }

      if (
        notification.workspaceId &&
        !(await hasCalendarWorkspaceAccess(
          client,
          notification.workspaceId,
          notification.userId,
        ))
      ) {
        return false;
      }

      return true;
    };

    // An email that already left cannot be replaced or taken back, so its id
    // is written whatever the row says by now. Left off the row, the next
    // message in the room would find no earlier email and send a second one
    // about the same unread room (SOK-1142). Only a scheduled email answers
    // to a source that changed or vanished while it was being handed over.
    const replaceable = scheduledAt !== null;

    const persistSentEmail = async (
      client: Prisma.TransactionClient | typeof prisma,
      emailId: string,
    ): Promise<{ emailId: string; count: number; replaced: string | null }> => {
      await lockNotificationEmailSource(notification, client);
      // The scheduled email this write takes off the row, if it is another
      // one. A resend puts a new email where the old one was, and a refresh
      // can land on a row that a counted arrival's own send has written in
      // the meantime; left on Resend's queue, that one would still leave.
      let replaced: string | null = null;
      if (replaceable && notification.kind === NotificationKind.CHAT) {
        const live = await client.notification.findUnique({
          where: { id: notification.id },
        });
        if (!live || live.isRead) return { emailId, count: 0, replaced };
        if (
          live.messageParams !== notification.messageParams ||
          live.metadata !== notification.metadata
        ) {
          refresh = live;
          return { emailId, count: 0, replaced };
        }
        if (
          live.emailId &&
          live.emailId !== emailId &&
          live.emailScheduledAt &&
          live.emailScheduledAt.getTime() > Date.now()
        )
          replaced = live.emailId;
      }
      if (replaceable) {
        const liveSource = await notificationEmailSource(notification, client);
        if (liveSource === "none") return { emailId, count: 0, replaced: null };
        // The row's bytes can stay while its message goes: a counted row
        // without a preview is left as it is by a deletion. The email was
        // built for the message, and the row now speaks for the room alone.
        if (liveSource !== source) {
          refresh = notification;
          return { emailId, count: 0, replaced: null };
        }
      }
      if (
        notification.workspaceId &&
        !(await hasCalendarWorkspaceAccess(
          client,
          notification.workspaceId,
          notification.userId,
        ))
      ) {
        return { emailId, count: 0, replaced: null };
      }

      // Written only onto a row that is still unread. A row read while the
      // email was being handed over has nothing to cancel it by, so it is
      // cancelled below instead; an email already on its way is left alone.
      const { count } = await client.notification.updateMany({
        where: {
          id: notification.id,
          isRead: false,
          ...(replaceable && notification.kind === NotificationKind.CHAT
            ? {
                messageParams: notification.messageParams,
                metadata: notification.metadata,
              }
            : {}),
        },
        // A simulated email keeps its id (the row counts as emailed) but no
        // schedule: no later read, replacement or cancel can reach Resend.
        data: { emailId, emailScheduledAt: simulated ? null : scheduledAt },
      });

      if (
        count === 0 &&
        replaceable &&
        notification.kind === NotificationKind.CHAT
      ) {
        const latest = await client.notification.findUnique({
          where: { id: notification.id },
        });
        if (
          latest &&
          !latest.isRead &&
          (latest.messageParams !== notification.messageParams ||
            latest.metadata !== notification.metadata)
        )
          refresh = latest;
      }

      return { emailId, count, replaced: count > 0 ? replaced : null };
    };

    const withWorkspaceMembershipFence = async <T>(
      workspaceId: string,
      work: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> =>
      prisma.$transaction(async (tx) => {
        await lockCalendarWorkspaceMembership(tx, workspaceId);
        return work(tx);
      });

    const sent = await withResendGap(async () => {
      if (await alreadyEmailed(notification, category)) return null;
      const workspaceId = notification.workspaceId;
      const allowed = workspaceId
        ? await withWorkspaceMembershipFence(workspaceId, liveUnreadRecipient)
        : await liveUnreadRecipient(prisma);

      if (!allowed) return null;
      const liveSource = await notificationEmailSource(notification);
      if (liveSource === "none") return null;
      // Same as in `persistSentEmail`: a message that went while this send
      // waited for its turn is sent again, for what the row speaks for now.
      if (liveSource !== source) {
        refresh = notification;
        return null;
      }

      // Resend is HTTP with no short timeout. Holding the membership fence
      // across that call expires Prisma's default 5s interactive transaction
      // (SOKOSUMI-CORE-4C). The fence still serializes the access check and
      // the email-id write with membership removal.
      simulated = await isEvalLaneNotification(notification);
      const { id: emailId } = await inEvalLane(simulated, () =>
        sendEmail({
          ...email,
          ...(scheduledAt !== null
            ? { scheduledAt: scheduledAt.toISOString() }
            : {}),
          // One key per row and per tally, so a second run for one row never
          // sends a second email. A reader who is away repeats the same
          // payload, which Resend answers with the first send's id for a day.
          // A reader in front carries a later `scheduledAt`, which Resend
          // refuses with a 409 that is reported rather than sent.
          //
          // The tally is in the key because a room's email is sent again when
          // another message joins the row it stands for: that send is a
          // different email about a different number of messages, and the
          // first send's key would have Resend replay the old one (SOK-1142).
          //
          // The source is in the key because a row that carries no preview
          // keeps its bytes when its message is deleted: the revision would
          // match the first send's, and the room's email is a different
          // payload under it, which Resend refuses rather than replaces.
          idempotencyKey: `notification-email/${notification.id}/${roomUnreadCountOf(messageParams) ?? 1}${notification.kind === NotificationKind.CHAT ? `/${notificationEmailContentRevision(notification)}` : ""}${source === "room" ? "/room" : ""}`,
        }),
      );

      if (scheduledAt !== null && !simulated)
        unpersistedScheduledEmailId = emailId;

      // Persist re-takes the fence so the email-id write serializes with
      // membership removal. The lock was released for Resend, so removal
      // can delete the row while emailId is still null. Persist then sees
      // no access and returns count 0; scheduled mail is cancelled below.
      return workspaceId
        ? withWorkspaceMembershipFence(workspaceId, (tx) =>
            persistSentEmail(tx, emailId),
          )
        : notification.kind === NotificationKind.CHAT
          ? prisma.$transaction((tx) => persistSentEmail(tx, emailId))
          : persistSentEmail(prisma, emailId);
    });

    // Taken back before the refresh below sends again, so a row that moved
    // under this send is never left with two emails. The refresh can send
    // nothing, when its budget is spent or the row cannot send any more:
    // then the row is left quiet rather than with an email about a message
    // that is gone or a count that is wrong, until its next arrival.
    if (
      sent !== null &&
      sent.count === 0 &&
      scheduledAt !== null &&
      !simulated
    ) {
      await withResendGap(() => cancelEmail(sent.emailId));
    }
    unpersistedScheduledEmailId = null;
    if (sent?.replaced) {
      const replaced = sent.replaced;
      await withResendGap(() =>
        inEvalLane(simulated, () => cancelEmail(replaced)),
      );
    }
    if (
      refresh &&
      remainingRefreshes > 0 &&
      (sent === null || scheduledAt !== null)
    ) {
      // Pinned only when the caller pinned it. A time this send decided
      // came from a row that has since moved, and the arrival that moved it
      // has a send of its own that reads the time from the moved row: both
      // share one idempotency key, so both must name one time.
      await dispatchNotificationEmailRevision(
        refresh,
        options.scheduledAt !== undefined
          ? { scheduledAt: options.scheduledAt }
          : {},
        remainingRefreshes - 1,
      );
    }
  } catch (error) {
    if (unpersistedScheduledEmailId) {
      const emailId = unpersistedScheduledEmailId;
      try {
        await withResendGap(() => cancelEmail(emailId));
      } catch (cancelError) {
        Sentry.captureException(cancelError, {
          extra: {
            emailId,
            notificationType: "notification-email-rollback-cancel",
          },
        });
      }
    }
    Sentry.captureException(error, {
      extra: {
        notificationId: notification.id,
        userId: notification.userId,
        kind: notification.kind,
        messageKey: notification.messageKey,
        notificationType: "notification-email",
      },
    });
  }
}

/** The columns a read site hands over: what the row's email is, and when it leaves. */
export interface EmailedNotificationRow {
  id: string;
  emailId: null | string;
  emailScheduledAt: Date | null;
}

/**
 * Take back the emails scheduled for rows the reader has dealt with.
 *
 * Called from every place a row goes read or away: the Notification Center,
 * a room being opened, a task settling, a request being resolved, credits
 * being topped up. A row whose email already left is left alone, and one
 * that never had an email costs nothing.
 *
 * Never throws, and meant for `waitUntil`. A cancel that fails costs the
 * reader one email about something they have already seen, which is what
 * they would have got before this existed.
 *
 * The row is cleared with an `updateMany`, because a request that was
 * resolved deletes its rows in the same transaction and there is nothing
 * left to update by then.
 */
export async function cancelNotificationEmails(
  rows: readonly EmailedNotificationRow[],
  options: { retryOnFailure?: boolean } = {},
): Promise<void> {
  for (const row of rows) {
    const emailId = row.emailId;
    const scheduledAt = row.emailScheduledAt;

    if (!emailId || !scheduledAt) {
      continue;
    }

    try {
      // Whether the email is still waiting is asked at this row's turn in
      // the queue, not before it: an email due during the wait has left by
      // then, and cancelling it would be a refusal to report for nothing.
      const cancelled = await withResendGap(async () => {
        if (scheduledAt.getTime() <= Date.now()) {
          return false;
        }

        await cancelEmail(emailId);

        return true;
      });

      if (cancelled) {
        await prisma.notification.updateMany({
          where: { id: row.id, emailId },
          data: { emailId: null, emailScheduledAt: null },
        });
      }
    } catch (error) {
      Sentry.captureException(error, {
        extra: {
          notificationId: row.id,
          emailId,
          notificationType: "notification-email-cancel",
        },
      });
      if (options.retryOnFailure) throw error;
    }
  }
}

/** Every column `cancelNotificationEmails` needs, for a read site's `select`. */
export const EMAILED_NOTIFICATION_COLUMNS = {
  id: true,
  emailId: true,
  emailScheduledAt: true,
} as const;
