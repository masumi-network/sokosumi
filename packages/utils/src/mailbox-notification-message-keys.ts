/** A teammate handed the reader a Mailbox conversation. */
export const MAILBOX_ASSIGNED_MESSAGE_KEY = "Notifications.Mailbox.assigned";

/** Somebody wrote an internal note on a conversation the reader takes part in. */
export const MAILBOX_NOTE_ADDED_MESSAGE_KEY = "Notifications.Mailbox.noteAdded";

/** New mail in a Mailbox whose new-mail alerts the reader switched on. */
export const MAILBOX_NEW_MAIL_MESSAGE_KEY = "Notifications.Mailbox.newMail";

/** New mail in a conversation assigned to the reader. */
export const MAILBOX_ASSIGNED_NEW_MAIL_MESSAGE_KEY =
  "Notifications.Mailbox.assignedNewMail";

/** The conversation a Mailbox Notification points at: the Mailbox and its thread. */
export function mailboxNotificationReference(
  mailboxId: string,
  threadId: string,
): string {
  return `${mailboxId}:${threadId}`;
}

/** Where a Mailbox Notification leads, or null when its reference names no thread. */
export function mailboxNotificationPath(referenceId: string): string | null {
  const [mailboxId, threadId, ...rest] = referenceId.split(":");
  return mailboxId && threadId && rest.length === 0
    ? `/mailboxes/${encodeURIComponent(mailboxId)}/threads/${encodeURIComponent(threadId)}`
    : null;
}
