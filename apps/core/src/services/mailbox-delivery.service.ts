import { createHmac } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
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
  MAILBOX_STATE,
  type MailboxComposePauseReason,
  type MailboxDeliveryProblem,
} from "@/lib/mailbox/config";

export interface MailboxDeliveryEvent {
  emailId: string;
  /** The sender as Resend sent it, perhaps with a display name. */
  from: string;
  /** Who it failed for, in the same form. */
  to: string[];
  problem: MailboxDeliveryProblem;
  createdAt: Date;
}

/** What happened to an event, for the request's log; never content. */
export type MailboxDeliveryOutcome =
  | "not_mailbox"
  | "recorded"
  /** Kept, but counted only once Core records that the Mailbox sent the email. */
  | "early";

/** A send holds the Mailbox for up to 45 s: past this wait, Resend asks again. */
const LOCK_TIMEOUT = "5s";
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
 * The live Mailbox, locked by a no-op update until `tx` ends: it waits for a
 * send on its way and holds off a close. Looked up here and never from a
 * cache, since an address or inbox can move to another Mailbox.
 */
export async function lockLiveMailbox(
  tx: Prisma.TransactionClient,
  owner: { address: string } | { resendInboxId: string },
): Promise<{ id: string } | null> {
  await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
  const where = { ...owner, ...LIVE_MAILBOX_WHERE };
  const { count } = await tx.mailbox.updateMany({
    where,
    data: { state: MAILBOX_STATE.ACTIVE },
  });
  if (count === 0) return null;
  return tx.mailbox.findFirst({ where, select: { id: true } });
}

/**
 * One row per recipient an email failed for, beside the email's own row. Its
 * `resendEmailId` is `failure:<email id>:<recipient hash>` and these are its
 * `resendThreadId`, before and after Core knows the email. No Resend id has a
 * colon, so nothing takes the row for an email or a thread.
 * shortcut: a failure of mail that never went through the inbox stays, uncounted, until a close; sweep them if they pile up.
 */
const EARLY_FAILURE = "failure:early:";
const earlyFailure = (emailId: string) => `${EARLY_FAILURE}${emailId}`;
const knownFailure = (emailId: string) => `failure:known:${emailId}`;

/** An email keeps its gravest problem, whatever the order events come in. */
const lessGraveThan = (problem: MailboxDeliveryProblem) => ({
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
});

/**
 * Puts the failures kept for an email on its own row and lets them count.
 * Call it whenever either side is written, under the Mailbox lock. False
 * while Core does not know the email.
 */
export async function settleDeliveryProblems(
  tx: Pick<Prisma.TransactionClient, "mailboxEmail">,
  mailboxId: string,
  emailId: string,
): Promise<boolean> {
  const sent = { mailboxId, resendEmailId: emailId, direction: "outbound" };
  const known = await tx.mailboxEmail.findFirst({
    where: sent,
    select: { id: true },
  });
  if (!known) return false;
  const kept = await tx.mailboxEmail.findMany({
    where: {
      mailboxId,
      resendThreadId: { in: [earlyFailure(emailId), knownFailure(emailId)] },
    },
    select: {
      deliveryProblem: true,
      deliveryProblemAt: true,
      deliveryProblemRecipient: true,
    },
  });
  for (const failure of kept)
    await tx.mailboxEmail.updateMany({
      where: {
        ...sent,
        // The SQL CHECK holds it to these values.
        ...lessGraveThan(failure.deliveryProblem as MailboxDeliveryProblem),
      },
      data: failure,
    });
  if (kept.length > 0)
    await tx.mailboxEmail.updateMany({
      where: { mailboxId, resendThreadId: earlyFailure(emailId) },
      data: { resendThreadId: knownFailure(emailId) },
    });
  return true;
}

/**
 * Keeps that an email from a Mailbox failed for these recipients. Events come
 * for the whole Resend account, so one counts only once Core knows the email
 * as sent from that Mailbox (spec T21). They can come twice, in any order and
 * before the email's own event.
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
  const address = addressOf(from);
  if (!address) return settle("not_mailbox");
  return prisma.$transaction(async (tx) => {
    const mailbox = await lockLiveMailbox(tx, { address });
    if (!mailbox) return settle("not_mailbox");
    const failure = { deliveryProblem: problem, deliveryProblemAt: createdAt };
    const rows = [
      ...new Set(to.map((recipient) => recipientKey(mailbox.id, recipient))),
    ].map((recipient) => ({
      ...failure,
      mailboxId: mailbox.id,
      resendEmailId: `failure:${emailId}:${recipient}`,
      resendThreadId: earlyFailure(emailId),
      direction: "outbound",
      senderCheck: "unchecked",
      receivedAt: createdAt,
      deliveryProblemRecipient: recipient,
    }));
    await tx.mailboxEmail.createMany({ data: rows, skipDuplicates: true });
    await tx.mailboxEmail.updateMany({
      where: {
        mailboxId: mailbox.id,
        resendEmailId: { in: rows.map((row) => row.resendEmailId) },
        ...lessGraveThan(problem),
      },
      data: failure,
    });
    const known = await settleDeliveryProblems(tx, mailbox.id, emailId);
    return settle(known ? "recorded" : "early", mailbox.id);
  }, RECORD_TRANSACTION);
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
      NOT: { resendThreadId: { startsWith: EARLY_FAILURE } },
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
