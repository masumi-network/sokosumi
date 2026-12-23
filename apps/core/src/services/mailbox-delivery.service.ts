import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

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
  problem: MailboxDeliveryProblem;
  createdAt: Date;
}

/** What happened to an event, for the request's log; never content. */
export type MailboxDeliveryOutcome =
  | "not_mailbox"
  | "recorded"
  /** The email already has this problem or a graver one. */
  | "duplicate"
  /** Core may not have saved the email's id yet: Resend should ask again. */
  | "early"
  /** Not an email Core sent from that Mailbox. */
  | "unknown";

/** Longer than one send takes, short enough that no failing event disables the webhook (spec T15). */
const EARLY_EVENT_MS = 2 * 60_000;

/**
 * Notes on an email sent from a Mailbox that it failed. Events come for the
 * whole Resend account, so only one that names an email Core sent from that
 * Mailbox counts (spec T21). They can come twice and in any order.
 */
export async function recordMailboxDeliveryProblem({
  emailId,
  from,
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
  // The address alone: a Mailbox's name may hold what the parser refuses.
  const sender = parseSingleSender(
    from.slice(from.lastIndexOf("<") + 1).replace(/>\s*$/, ""),
  );
  const mailbox =
    sender &&
    (await prisma.mailbox.findFirst({
      where: { address: sender.address, ...LIVE_MAILBOX_WHERE },
      select: { id: true },
    }));
  if (!mailbox) return settle("not_mailbox");
  const sent = {
    mailboxId: mailbox.id,
    resendEmailId: emailId,
    direction: "outbound",
  };
  const { count } = await prisma.mailboxEmail.updateMany({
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
    data: { deliveryProblem: problem, deliveryProblemAt: createdAt },
  });
  if (count > 0) return settle("recorded", mailbox.id);
  const known = await prisma.mailboxEmail.findFirst({
    where: sent,
    select: { id: true },
  });
  if (known) return settle("duplicate", mailbox.id);
  return settle(
    Date.now() - createdAt.getTime() < EARLY_EVENT_MS ? "early" : "unknown",
    mailbox.id,
  );
}

export interface MailboxComposePause {
  reason: MailboxComposePauseReason;
  /** When it ends by itself, unless another email fails first. */
  until: Date;
}

/**
 * The Mailboxes that send no new email now, and why. Nothing stores a pause:
 * it is a count of recent problems, so it ends as they age out. Replies count
 * too, since they go out under the same address, but are never paused.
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
    select: { mailboxId: true, deliveryProblem: true, deliveryProblemAt: true },
    orderBy: { deliveryProblemAt: "desc" },
  });
  const pauses = new Map<string, MailboxComposePause>();
  for (const mailboxId of mailboxIds)
    for (const reason of reasons) {
      // Once this one is too old, fewer than the limit are left.
      const deciding = rows.filter(
        (row) => row.mailboxId === mailboxId && row.deliveryProblem === reason,
      )[limits[reason] - 1]?.deliveryProblemAt;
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
