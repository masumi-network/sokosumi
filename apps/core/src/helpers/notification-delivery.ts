import type { NotificationKind } from "@sokosumi/database";
import {
  BILLING_CUSO_LOW_CREDITS_MESSAGE_KEY,
  BILLING_LOW_BALANCE_MESSAGE_KEY,
  BILLING_PAYMENT_FAILED_MESSAGE_KEY,
  CHAT_DIRECT_MESSAGE_MESSAGE_KEY,
  CHAT_MENTION_MESSAGE_KEY,
  CHAT_ROOM_MESSAGE_MESSAGE_KEY,
  isFollowUpMessageKey,
  MAILBOX_NEW_MAIL_MESSAGE_KEY,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EMAIL_CATEGORIES,
  NOTIFICATION_MAILBOX_CATEGORIES,
  type NotificationCategory,
  type NotificationChannel,
  notificationDefault,
  TASK_INPUT_REQUIRED_MESSAGE_KEY,
} from "@sokosumi/utils";

/**
 * The chat notifications a room's badge counts.
 *
 * The badge is the number beside a room in the sidebar, and it has always meant
 * "something here was addressed to you": an @mention, or a message in a direct
 * room, where every message is. It is listed here rather than inferred from the
 * kind, because every chat notification is written as `NotificationKind.CHAT`
 * with the room as its `referenceId`, so the kind cannot tell them apart.
 *
 * Every message in a room is deliberately absent. A reader who asks for those
 * is asking to hear about them, not to be told each one was addressed to them,
 * and counting them turned the badge into an unread-message count for anyone
 * who switched the row on.
 */
export const CHAT_ROOM_BADGE_MESSAGE_KEYS: readonly string[] = [
  CHAT_MENTION_MESSAGE_KEY,
  CHAT_DIRECT_MESSAGE_MESSAGE_KEY,
];

/**
 * The task keys that wait on the reader.
 *
 * A task that needs input, approval, authentication or credits stops until the
 * reader acts. Everything else a task emits is an outcome they can read later,
 * so each is a row of its own and the loud one can stay on while the quiet ones
 * go off. A key added later is an update until it is listed here, which is the
 * safe way round: an unknown key is never louder than the reader asked for.
 */
export const TASK_PARTICIPANT_ADDED_MESSAGE_KEY =
  "Notifications.Task.participantAdded";

export const TASK_ATTENTION_MESSAGE_KEYS: readonly string[] = [
  "Notifications.Task.assigned",
  TASK_PARTICIPANT_ADDED_MESSAGE_KEY,
  TASK_INPUT_REQUIRED_MESSAGE_KEY,
  "Notifications.Task.approvalRequired",
  "Notifications.Task.authenticationRequired",
  "Notifications.Task.outOfCredits",
];

/**
 * The key a finished task carries.
 *
 * Its own row rather than an update, because finishing is what the reader
 * started the task for. Grouped with the cancellations, it could only be kept
 * by keeping them too.
 */
export const TASK_COMPLETED_MESSAGE_KEY = "Notifications.Task.completed";

/**
 * The task keys that mean the task has stopped waiting on anybody (SOK-916).
 *
 * A task that completed, failed or was canceled is settled, however it got
 * there and whoever got it there. The reader may have done none of it: a
 * teammate cancels, a run fails on its own. So the attention row the task left
 * behind is now about a question nobody is asking, and user stories 14 and 15
 * say they should not be reminded of it.
 *
 * Kept next to the attention list rather than at the seam that reads it, so
 * the two halves of one taxonomy sit together and a key added to one is seen
 * next to the other.
 */
export const TASK_TERMINAL_MESSAGE_KEYS: readonly string[] = [
  TASK_COMPLETED_MESSAGE_KEY,
  "Notifications.Task.failed",
  "Notifications.Task.canceled",
];

/**
 * The billing keys that wait on the reader (SOK-932).
 *
 * A wallet that ran low stops work once it runs out, and a failed payment
 * ends the subscription once Stripe gives up retrying. Both are questions
 * only the reader can answer, so they share the loud row. A receipt for a
 * top-up and the notice that a subscription ends at period end are read
 * later or never, and they take the quiet one. As with tasks, a key added
 * later is an update until it is listed here.
 */
export const BILLING_ATTENTION_MESSAGE_KEYS: readonly string[] = [
  BILLING_LOW_BALANCE_MESSAGE_KEY,
  BILLING_PAYMENT_FAILED_MESSAGE_KEY,
  // A Cuso about to pause waits on the person who hired him (SOKD-246).
  BILLING_CUSO_LOW_CREDITS_MESSAGE_KEY,
];

/**
 * One stored choice, as the database holds it: strings rather than the unions,
 * because a row written by an older build can name a category or a channel this
 * build no longer knows.
 */
export interface StoredNotificationPreference {
  category: string;
  channel: string;
  enabled: boolean;
}

export interface NotificationDeliveryInput {
  category: NotificationCategory | null;
  preferences: readonly StoredNotificationPreference[];
  /** The account-wide push consent. Off means no banner, whatever the row says. */
  pushOptIn: boolean;
  /**
   * Push when the reader stored no push row for this category, instead of the
   * category default. A stored row still wins. Task interest messages only:
   * someone who follows a Task asked to hear about it.
   */
  osBannerDefaultOn?: boolean;
}

/** Where one Notification goes. */
export interface NotificationDelivery {
  /** The Notification Center for a feed kind, the in-app toast for a chat one. */
  inApp: boolean;
  osBanner: boolean;
  /**
   * The reader's inbox (SOK-916, SOK-1090).
   *
   * Only ever true for a category that sends email at all
   * (`NOTIFICATION_EMAIL_CATEGORIES`). Every other category has no email to
   * send, so the answer here is no rather than unasked. Billing news stays
   * off this list because Stripe already mails those receipts and
   * cancellations.
   *
   * Unlike the banner there is no account-wide consent gating this. The
   * address is already the one the account signs in with, and the row in the
   * matrix is the reader's say over it.
   */
  email: boolean;
  /**
   * Set only when the reader's preferences would not read and this is a guess.
   *
   * The guess suits a caller that was going to write either way and only
   * wants to know about the banner. It does not suit a caller for whom this
   * answer decides whether to write at all: there it says yes on behalf of a
   * reader who may have said no. Such a caller reads this and skips instead.
   */
  fellBack?: true;
}

/**
 * The matrix row a Notification belongs to, or null when it belongs to none.
 *
 * Every kind splits by message key, because a reader chooses between an
 * @mention and a direct message, or between a task that waits on them, a task
 * that finished and a task that was canceled, rather than between the kinds a
 * producer happens to emit.
 *
 * Null means the defaults apply and nothing is stored against it: a chat key
 * added later that nobody mapped, and JOB, which no producer emits any more
 * (SOK-930). A row would be a switch that controls nothing, so there is none.
 *
 * Follow-ups are the one exception to the split-by-key rule, and they break it
 * in the other direction: every follow-up key, whatever its kind, answers to
 * the single `FOLLOW_UP` row. Which keys those are is
 * `isFollowUpMessageKey` in `@sokosumi/utils`.
 */
export function toNotificationCategory(
  kind: NotificationKind,
  messageKey: string,
): NotificationCategory | null {
  // Asked before the kind, because a follow-up exists for three of them and
  // the reader decides about reminders once rather than once per kind.
  if (isFollowUpMessageKey(messageKey)) {
    return "FOLLOW_UP";
  }

  switch (kind) {
    case "TASK":
      if (TASK_ATTENTION_MESSAGE_KEYS.includes(messageKey)) {
        return "TASK_ATTENTION";
      }
      return messageKey === TASK_COMPLETED_MESSAGE_KEY
        ? "TASK_COMPLETED"
        : "TASK_UPDATE";
    case "BILLING":
      return BILLING_ATTENTION_MESSAGE_KEYS.includes(messageKey)
        ? "BILLING_ATTENTION"
        : "BILLING_UPDATE";
    case "PROJECT":
      return "PROJECT_UPDATE";
    case "SYSTEM":
      return "SYSTEM";
    // Every Mailbox key, so one nobody mapped cannot push by default.
    case "MAILBOX":
      return messageKey === MAILBOX_NEW_MAIL_MESSAGE_KEY
        ? "MAILBOX_NEW_MAIL"
        : "MAILBOX_ATTENTION";
    case "CHAT":
      if (messageKey === CHAT_MENTION_MESSAGE_KEY) {
        return "CHAT_MENTION";
      }
      if (messageKey === CHAT_DIRECT_MESSAGE_MESSAGE_KEY) {
        return "CHAT_DIRECT_MESSAGE";
      }
      if (messageKey === CHAT_ROOM_MESSAGE_MESSAGE_KEY) {
        return "CHAT_ROOM_MESSAGE";
      }
      return null;
    default:
      return null;
  }
}

function isEnabled(
  category: NotificationCategory | null,
  channel: NotificationChannel,
  preferences: readonly StoredNotificationPreference[],
  fallback = notificationDefault(category, channel),
): boolean {
  const stored = preferences.find(
    (preference) =>
      preference.category === category && preference.channel === channel,
  );

  return stored?.enabled ?? fallback;
}

/**
 * The one place that decides where a Notification is delivered.
 *
 * Both answers are returned together rather than asked separately, so a caller
 * cannot read one gate and forget the other. Neither answer stops the
 * Notification being written: `inApp` false hides it from the feed and the
 * toast, and leaves the row that keeps a duplicate emit idempotent.
 */
export function resolveNotificationDelivery({
  category,
  preferences,
  pushOptIn,
  osBannerDefaultOn,
}: NotificationDeliveryInput): NotificationDelivery {
  return {
    inApp: isEnabled(category, "IN_APP", preferences),
    osBanner:
      pushOptIn &&
      (osBannerDefaultOn
        ? isEnabled(category, "OS_BANNER", preferences, true)
        : isEnabled(category, "OS_BANNER", preferences)),
    // Gated on the category the way the banner is gated on the account-wide
    // consent: a category that sends no email has none to send however the
    // stored row reads. The preferences route does not refuse such a row, and
    // a reader could hold one from a build where the category did email, so
    // the gate is here rather than trusted to the absence of the row.
    email:
      category !== null &&
      NOTIFICATION_EMAIL_CATEGORIES.includes(category) &&
      isEnabled(category, "EMAIL", preferences),
  };
}

/**
 * The channels of `delivery` that `mention` does not already reach.
 *
 * A mentioned reader's Direct or room row is delivered only where their
 * mention row is not, so one message never reaches them twice on one channel.
 * Asked here by the write that decides the row's delivery and by the filter
 * that picks the room's recipients, so the two cannot drift apart.
 */
export function deliveryOutsideMention(
  delivery: NotificationDelivery,
  mention: NotificationDelivery,
): NotificationDelivery {
  return {
    inApp: delivery.inApp && !mention.inApp,
    osBanner: delivery.osBanner && !mention.osBanner,
    email: delivery.email && !mention.email,
  };
}

/** One cell of the matrix the reader sees, with its answer already resolved. */
export interface NotificationMatrixCell {
  category: NotificationCategory;
  channel: NotificationChannel;
  enabled: boolean;
}

/**
 * The whole matrix, one cell per category and channel the reader can decide.
 *
 * Complete rather than sparse, so the reader's settings page renders what it
 * is given and the defaults stay in one place. A stored row that names a
 * category or a channel this build does not know belongs to no cell and is
 * dropped.
 *
 * With one hole in it, and on purpose: a category that sends no email has no
 * email cell (SOK-916). The settings page draws the cells it is handed, so
 * this is what stops it drawing eight switches that control nothing. A stored
 * `EMAIL` row for such a category, which the preferences route does not refuse,
 * is dropped here along with the cell, because nothing would read it.
 *
 * The Mailbox rows are there only for a client that asks for them
 * (`NOTIFICATION_MAILBOX_CATEGORIES`).
 */
export function resolveNotificationMatrix(
  preferences: readonly StoredNotificationPreference[],
  { includeMailbox = false }: { includeMailbox?: boolean } = {},
): NotificationMatrixCell[] {
  return NOTIFICATION_CATEGORIES.filter(
    (category) =>
      includeMailbox || !NOTIFICATION_MAILBOX_CATEGORIES.includes(category),
  ).flatMap((category) =>
    NOTIFICATION_CHANNELS.filter(
      (channel) =>
        channel !== "EMAIL" || NOTIFICATION_EMAIL_CATEGORIES.includes(category),
    ).map((channel) => ({
      category,
      channel,
      enabled: isEnabled(category, channel, preferences),
    })),
  );
}
