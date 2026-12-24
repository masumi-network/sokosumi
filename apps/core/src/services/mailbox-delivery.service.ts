import { createHmac } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { getEnv } from "@/config/env";
import { conflict } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { tryUseLogger } from "@/lib/evlog";
import { parseSingleSender } from "@/lib/mailbox/address";
import {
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
  /** Who it was for, in the same form. */
  to: string;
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
 * Notes on an email sent from a Mailbox that it was delivered or failed. The
 * two are kept apart, so their order does not matter. Events come for the
 * whole Resend account, so only one that names an email Core sent from that
 * Mailbox counts (spec T21). They can come twice and in any order.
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
  const update: Prisma.MailboxEmailUpdateManyArgs =
    problem === "delivered"
      ? {
          // Only the app's own sends: one sent elsewhere is recorded by its
          // sent event, and its failure may have been given up on before that.
          where: { ...sent, sentByUserId: { not: null }, deliveredAt: null },
          data: { deliveredAt: createdAt },
        }
      : {
          where: {
            ...sent,
            OR: [
              { deliveryProblem: null },
              {
                deliveryProblem: {
                  in: MAILBOX_DELIVERY_PROBLEMS.slice(
                    0,
                    MAILBOX_DELIVERY_PROBLEMS.indexOf(problem),
                  ),
                },
              },
            ],
          },
          data: {
            deliveryProblem: problem,
            deliveryProblemAt: createdAt,
            deliveryProblemRecipient: recipientKey(mailbox.id, to),
          },
        };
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
    const { count } = await tx.mailboxEmail.updateMany(update);
    if (count > 0) return "recorded";
    const known = await tx.mailboxEmail.findFirst({
      where: sent,
      select: { id: true },
    });
    if (known) return "duplicate";
    return Date.now() - createdAt.getTime() < EARLY_EVENT_MS
      ? "early"
      : "unknown";
  }, RECORD_TRANSACTION);
  return settle(outcome, mailbox.id);
}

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
  db: Pick<typeof prisma, "mailboxEmail">,
  mailboxIds: string[],
): Promise<Map<string, MailboxComposePause>> {
  const { windowMs, limits } = MAILBOX_COMPOSE_PAUSE;
  const reasons = Object.keys(limits) as MailboxComposePauseReason[];
  const rows = await db.mailboxEmail.findMany({
    where: {
      mailboxId: { in: mailboxIds },
      // `not: null` lets it use the partial index.
      deliveryProblem: { in: reasons, not: null },
      deliveryProblemAt: { gt: new Date(Date.now() - windowMs) },
    },
    select: {
      mailboxId: true,
      deliveryProblem: true,
      deliveryProblemAt: true,
      deliveryProblemRecipient: true,
    },
    orderBy: { deliveryProblemAt: "desc" },
  });
  const pauses = new Map<string, MailboxComposePause>();
  for (const mailboxId of mailboxIds)
    for (const reason of reasons) {
      // Each recipient once, by their latest problem: the newest come first.
      const latest = new Map<string | null, Date | null>();
      for (const row of rows)
        if (
          row.mailboxId === mailboxId &&
          row.deliveryProblem === reason &&
          !latest.has(row.deliveryProblemRecipient)
        )
          latest.set(row.deliveryProblemRecipient, row.deliveryProblemAt);
      // Once this one is too old, fewer than the limit are left.
      const deciding = [...latest.values()][limits[reason] - 1];
      if (!deciding) continue;
      const until = new Date(deciding.getTime() + windowMs);
      const longest = pauses.get(mailboxId);
      if (!longest || until > longest.until)
        pauses.set(mailboxId, { reason, until });
    }
  return pauses;
}

/** Refuses a new email while its Mailbox is paused. */
export async function requireComposeNotPaused(
  db: Pick<typeof prisma, "mailboxEmail">,
  mailboxId: string,
): Promise<void> {
  const pauses = await mailboxComposePauses(db, [mailboxId]);
  if (pauses.size > 0)
    throw conflict("New emails from this Mailbox are paused", {
      kind: CORE_API_ERROR_KINDS.MAILBOX_COMPOSE_PAUSED,
    });
}
