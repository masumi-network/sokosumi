/** Mailboxes a Workspace may have, closing and provisioning ones included (spec Q3). */
export const MAILBOXES_PER_WORKSPACE = 3;

export const MAILBOX_STATE = {
  PROVISIONING: "PROVISIONING",
  ACTIVE: "ACTIVE",
  CLOSING: "CLOSING",
  CLOSED: "CLOSED",
} as const;

export const MAILBOX_ACCESS = ["read", "reply"] as const;
export type MailboxAccess = (typeof MAILBOX_ACCESS)[number];

/** Where a thread can be besides the inbox, as `mailbox_thread_folder_check` lists it. */
export const MAILBOX_THREAD_FOLDERS = ["archive", "spam", "trash"] as const;
export type MailboxThreadFolder = (typeof MAILBOX_THREAD_FOLDERS)[number];

/** Stored verdicts. They only feed the thread caution; no response shows one. */
export const MAILBOX_SENDER_CHECKS = [
  "verified",
  "unverified",
  "mismatch",
  "unchecked",
] as const;
export type MailboxSenderCheck = (typeof MAILBOX_SENDER_CHECKS)[number];

/** People one email may go to, across To, Cc and Bcc. */
export const MAILBOX_MAX_RECIPIENTS = 10;

/**
 * What Resend reported about an email we sent, the graver later: a later event
 * only replaces a lighter one. `suppressed`: the account blocks the address
 * after an earlier bounce or complaint, so nothing went out.
 */
export const MAILBOX_DELIVERY_PROBLEMS = [
  "failed",
  "suppressed",
  "bounced",
  "complained",
] as const;
export type MailboxDeliveryProblem = (typeof MAILBOX_DELIVERY_PROBLEMS)[number];

/** Orders problems; 0 for none. */
export const deliveryProblemGravity = (problem: string | null | undefined) =>
  MAILBOX_DELIVERY_PROBLEMS.findIndex((known) => known === problem) + 1;

export const MAILBOX_COMPOSE_PAUSE_REASONS = ["complained", "bounced"] as const;
export type MailboxComposePauseReason =
  (typeof MAILBOX_COMPOSE_PAUSE_REASONS)[number];

/** So many of one problem within the window stop a Mailbox's new emails (spec, New emails). */
export const MAILBOX_COMPOSE_PAUSE: {
  windowMs: number;
  limits: Record<MailboxComposePauseReason, number>;
} = {
  windowMs: 7 * 24 * 3_600_000,
  limits: { complained: 1, bounced: 3 },
};

/**
 * Addresses no Mailbox may take (spec T5). Only an operator registration (the
 * script or `/v1/admin/mailboxes`) may pass one, with a stated reason, and
 * never Cuso's (spec T6a).
 */
export const RESERVED_MAILBOX_LOCAL_PARTS: ReadonlySet<string> = new Set([
  "cuso",
  "noreply",
  "patrick",
  "postmaster",
  "abuse",
  "admin",
  "support",
  "billing",
  "security",
  "hostmaster",
  "webmaster",
  "dmarc",
  "mailer-daemon",
  "info",
  "hello",
  "team",
  "cmo",
  "sokosumi",
]);

/** A Mailbox serves and receives only while this holds (spec T13). */
export const LIVE_MAILBOX_WHERE = {
  state: MAILBOX_STATE.ACTIVE,
  workspaceId: { not: null },
} as const;
