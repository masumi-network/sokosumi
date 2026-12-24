import { createHmac } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { getEnv } from "@/config/env";
import { conflict } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { tryUseLogger } from "@/lib/evlog";
import { parseSingleSender } from "@/lib/mailbox/address";
import {
  deliveryProblemGravity as gravity,
  LIVE_MAILBOX_WHERE,
  MAILBOX_COMPOSE_PAUSE,
  MAILBOX_DELIVERY_PROBLEMS,
  type MailboxComposePauseReason,
  type MailboxDeliveryProblem,
} from "@/lib/mailbox/config";

export interface MailboxDeliveryEvent {
  emailId: string;
  /** The sender as Resend sent it, perhaps with a display name. */
  from: string;
  /** Who the event is about, in the same form: one address, as Resend documents it. */
  to: string[];
  /** A problem, or that the recipient's mail server accepted it. */
  problem: MailboxDeliveryProblem | "delivered";
  createdAt: Date;
}

/** What happened to an event, for the request's log; never content. */
export type MailboxDeliveryOutcome =
  | "not_mailbox"
  | "recorded"
  /** Nothing to change: it is noted already, or not one to mark delivered. */
  | "duplicate"
  /** Core may not have saved the email's id yet: Resend should ask again. */
  | "early"
  /** It names several addresses, so it does not say whose delivery it is about. */
  | "ambiguous"
  /** Not an email Core sent from that Mailbox. */
  | "unknown";

/** Longer than one send takes, short enough that no failing event disables the webhook (spec T15). */
const EARLY_EVENT_MS = 2 * 60_000;

/** A send holds the Mailbox for up to 45 s: past this wait, Resend asks again. */
export const LOCK_TIMEOUT = "5s";
export const RECORD_TRANSACTION = { maxWait: 5_000, timeout: 10_000 };

/** The address alone: a Mailbox's name may hold what the parser refuses. */
const addressOf = (value: string) =>
  parseSingleSender(
    value.slice(value.lastIndexOf("<") + 1).replace(/>\s*$/, ""),
  )?.address;

/** Tells one Mailbox's recipients apart; Core stores no outside address. */
const recipientKey = (mailboxId: string, to: string) =>
  createHmac("sha256", getEnv().BETTER_AUTH_SECRET)
    .update(
      `mailbox-recipient:${mailboxId}:${addressOf(to) ?? to.trim().toLowerCase()}`,
    )
    .digest("base64url");

/**
 * Notes for one recipient of an email sent from a Mailbox that it was
 * delivered or failed. An event that names several is noted for none: one bad
 * address would mark all of them as failed and could pause the Mailbox. The two are kept apart, so their order does not matter.
 * Events come for the whole Resend account, so only one that names an email
 * Core sent from that Mailbox counts (spec T21). They can come twice and in any
 * order.
 */
export async function recordMailboxDeliveryProblem({
  emailId,
  from,
  to,
  problem,
  createdAt,
}: MailboxDeliveryEvent): Promise<MailboxDeliveryOutcome> {
  const settle = (outcome: MailboxDeliveryOutcome, mailboxId?: string) => {
    tryUseLogger()?.set({
      mailboxDelivery: {
        outcome,
        ...(mailboxId && { mailboxId, emailId, problem }),
      },
    });
    return outcome;
  };
  const sender = addressOf(from);
  const mailbox =
    sender &&
    (await prisma.mailbox.findFirst({
      where: { address: sender, ...LIVE_MAILBOX_WHERE },
      select: { id: true },
    }));
  if (!mailbox) return settle("not_mailbox");
  const sent = {
    mailboxId: mailbox.id,
    resendEmailId: emailId,
    direction: "outbound",
  };
  const [recipient, ...others] = new Set(
    to.map((address) => recipientKey(mailbox.id, address)),
  );
  if (!recipient || others.length > 0) return settle("ambiguous", mailbox.id);
  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
    // Every send holds this row FOR SHARE from its pause check until it has
    // saved the email's id. So a send sees this problem, or comes first and
    // this finds its email.
    await tx.$executeRaw`SELECT "id" FROM ${sharedTable("mailbox")} WHERE "id" = ${mailbox.id}::uuid FOR NO KEY UPDATE`;
    // A disconnect or close may have committed while this waited.
    const live = await tx.mailbox.findFirst({
      where: { id: mailbox.id, ...LIVE_MAILBOX_WHERE },
      select: { id: true },
    });
    if (!live) return "not_mailbox";
    const email = await tx.mailboxEmail.findFirst({
      where: sent,
      select: {
        id: true,
        sentByUserId: true,
        recipients: { where: { recipient } },
      },
    });
    if (!email)
      return Date.now() - createdAt.getTime() < EARLY_EVENT_MS
        ? "early"
        : "unknown";
    // Only the app's own sends: one sent elsewhere is recorded by its sent
    // event, and its failure may have been given up on before that.
    if (problem === "delivered" && !email.sentByUserId) return "duplicate";
    const [known] = email.recipients;
    const isNews =
      problem === "delivered"
        ? !known?.deliveredAt
        : gravity(problem) > gravity(known?.problem);
    if (!isNews) return "duplicate";
    const data =
      problem === "delivered"
        ? { deliveredAt: createdAt }
        : { problem, problemAt: createdAt };
    // The Mailbox lock keeps any other event of this email out meanwhile.
    await tx.mailboxEmailRecipient.upsert({
      where: { emailId_recipient: { emailId: email.id, recipient } },
      create: { emailId: email.id, recipient, ...data },
      update: data,
      select: { id: true },
    });
    return "recorded";
  }, RECORD_TRANSACTION);
  return settle(outcome, mailbox.id);
}

/**
 * How an email sent from the Mailbox went, from its rows and the addresses
 * Resend lists: only their keyed hashes are stored.
 */
export function mailboxEmailDelivery(
  mailboxId: string,
  email: { to: string[]; cc: string[]; bcc: string[] },
  row:
    | {
        deliveryProblem: string | null;
        deliveredAt: Date | null;
        recipients: {
          recipient: string;
          problem: string | null;
          deliveredAt: Date | null;
        }[];
      }
    | undefined,
): {
  deliveryProblem: MailboxDeliveryProblem | null;
  failedRecipients: { address: string; problem: MailboxDeliveryProblem }[];
  delivered: boolean;
} {
  const listed = new Map(
    row && (row.recipients.length > 0 || row.deliveredAt)
      ? [...email.to, ...email.cc, ...email.bcc].map((value) => [
          recipientKey(mailboxId, value),
          addressOf(value) ?? value,
        ])
      : [],
  );
  const rows = new Map(
    row?.recipients.map((known) => [known.recipient, known]),
  );
  const failedRecipients = [...listed].flatMap(([key, address]) => {
    const problem = knownProblem(rows.get(key)?.problem);
    return problem ? [{ address, problem }] : [];
  });
  const deliveryProblem = [
    row?.deliveryProblem,
    ...[...rows.values()].map(({ problem }) => problem),
  ]
    .map(knownProblem)
    .reduce((a, b) => (gravity(b) > gravity(a) ? b : a), null);
  return {
    deliveryProblem,
    failedRecipients,
    delivered:
      !deliveryProblem &&
      listed.size > 0 &&
      // The column is from before the rows, when an email had one recipient.
      ((listed.size === 1 && Boolean(row?.deliveredAt)) ||
        [...listed.keys()].every((key) => rows.get(key)?.deliveredAt)),
  };
}

const knownProblem = (value: string | null | undefined) =>
  MAILBOX_DELIVERY_PROBLEMS.find((problem) => problem === value) ?? null;

type MailboxDeliveryRows = Pick<
  typeof prisma,
  "mailboxEmail" | "mailboxEmailRecipient"
>;

export interface MailboxComposePause {
  reason: MailboxComposePauseReason;
  /** When it ends by itself, unless another email fails first. */
  until: Date;
}

/**
 * The Mailboxes that send no new email now, and why. Nothing stores a pause:
 * it is a count of the recipients whose emails failed lately, so it ends as
 * they age out. Replies count too, since they go out under the same address,
 * but are never paused.
 */
export async function mailboxComposePauses(
  db: MailboxDeliveryRows,
  mailboxIds: string[],
): Promise<Map<string, MailboxComposePause>> {
  const { windowMs, limits } = MAILBOX_COMPOSE_PAUSE;
  const reasons = Object.keys(limits) as MailboxComposePauseReason[];
  const since = { gt: new Date(Date.now() - windowMs) };
  // `not: null` lets both use their partial index.
  const failed = { in: reasons, not: null };
  const [recipients, earlier] = await Promise.all([
    db.mailboxEmailRecipient.findMany({
      where: {
        problem: failed,
        problemAt: since,
        email: { mailboxId: { in: mailboxIds } },
      },
      select: {
        problem: true,
        problemAt: true,
        recipient: true,
        email: { select: { mailboxId: true } },
      },
    }),
    // Emails from before failures were kept per recipient.
    db.mailboxEmail.findMany({
      where: {
        mailboxId: { in: mailboxIds },
        deliveryProblem: failed,
        deliveryProblemAt: since,
      },
      select: {
        mailboxId: true,
        deliveryProblem: true,
        deliveryProblemAt: true,
        deliveryProblemRecipient: true,
      },
    }),
  ]);
  const rows = [
    ...recipients.map(({ email, problem, problemAt, recipient }) => ({
      mailboxId: email.mailboxId,
      problem,
      at: problemAt?.getTime() ?? 0,
      recipient,
    })),
    ...earlier.map((email) => ({
      mailboxId: email.mailboxId,
      problem: email.deliveryProblem,
      at: email.deliveryProblemAt?.getTime() ?? 0,
      recipient: email.deliveryProblemRecipient,
    })),
  ].sort((a, b) => b.at - a.at);
  const pauses = new Map<string, MailboxComposePause>();
  for (const mailboxId of mailboxIds)
    for (const reason of reasons) {
      // Each recipient once, by their latest problem: the newest come first.
      const latest = new Map<string | null, number>();
      for (const row of rows)
        if (
          row.mailboxId === mailboxId &&
          row.problem === reason &&
          !latest.has(row.recipient)
        )
          latest.set(row.recipient, row.at);
      // Once this one is too old, fewer than the limit are left.
      const deciding = [...latest.values()][limits[reason] - 1];
      if (!deciding) continue;
      const until = new Date(deciding + windowMs);
      const longest = pauses.get(mailboxId);
      if (!longest || until > longest.until)
        pauses.set(mailboxId, { reason, until });
    }
  return pauses;
}

/** Refuses a new email, or a reply to these added people, while its Mailbox is paused. */
export async function requireComposeNotPaused(
  db: MailboxDeliveryRows,
  mailboxId: string,
  recipients?: string[],
): Promise<void> {
  const pauses = await mailboxComposePauses(db, [mailboxId]);
  if (pauses.size > 0)
    throw conflict("New emails from this Mailbox are paused", {
      kind: CORE_API_ERROR_KINDS.MAILBOX_COMPOSE_PAUSED,
      ...(recipients && { extensions: { recipients } }),
    });
}
