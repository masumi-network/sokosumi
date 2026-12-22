import {
  downloadMailboxReceivedEmailRaw,
  getMailboxReceivedEmail,
  type ReceivedEmail,
} from "@/clients/email.client";
import { verifyAlignedDkim } from "@/lib/cuso-email/dkim";
import { loopGuardReason } from "@/lib/cuso-email/guards";
import {
  claimDelivery,
  finishDelivery,
  releaseDelivery,
} from "@/lib/cuso-email/redis";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, tryUseLogger } from "@/lib/evlog";
import { parseSingleSender, verifiedSenderHash } from "@/lib/mailbox/address";
import { invalidateMailboxThreadCaches } from "@/lib/mailbox/cache";
import {
  LIVE_MAILBOX_WHERE,
  MAILBOX_STATE,
  type MailboxSenderCheck,
} from "@/lib/mailbox/config";
import {
  mailboxInboundCap,
  mailboxSenderLimit,
  takeMailboxResendSlot,
  withRawDownloadSlot,
} from "@/lib/mailbox/limits";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";

export interface MailboxInboundEvent {
  inboxId: string;
  threadId: string;
  emailId: string;
  /** The event's `data.email.from`, when Resend sent it. */
  from: string | null;
  svixId: string;
  createdAt: Date;
}

/** What happened to an event, for the request's log; never content. */
export type MailboxInboundOutcome =
  | "not_mailbox"
  | "closed"
  | "duplicate"
  | "capped"
  | "recorded"
  /**
   * Another attempt of the same delivery still runs and settles it; this one
   * is acknowledged (spec T15). If that attempt died, nothing recovers the
   * email: Resend does not retry after this 200. It has no row and shows as
   * not checked. Only a manual replay after the lease checks it.
   */
  | "running";

interface RoutedMailbox {
  id: string;
  address: string;
  live: boolean;
}

const ROUTE_CACHE_MS = 60_000;
const routeCache = new Map<
  string,
  { mailbox: RoutedMailbox | null; until: number }
>();

/** The inbox id's Mailbox, cached a minute; the write re-reads the row. */
async function routeInbox(inboxId: string): Promise<RoutedMailbox | null> {
  const cached = routeCache.get(inboxId);
  if (cached && cached.until > Date.now()) return cached.mailbox;
  const row = await prisma.mailbox.findUnique({
    where: { resendInboxId: inboxId },
    select: { id: true, address: true, state: true, workspaceId: true },
  });
  const mailbox = row
    ? {
        id: row.id,
        address: row.address,
        live: row.state === MAILBOX_STATE.ACTIVE && row.workspaceId !== null,
      }
    : null;
  // shortcut: one entry per inbox id seen, bounded by Resend's inbox count; evict if that grows.
  routeCache.set(inboxId, { mailbox, until: Date.now() + ROUTE_CACHE_MS });
  return mailbox;
}

/** For tests: forget routed inbox ids. */
export function resetMailboxRouteCache() {
  routeCache.clear();
}

function logOutcome(fields: Record<string, unknown>) {
  tryUseLogger()?.set({ mailboxInbound: fields });
}

function warn(
  mailboxId: string,
  emailId: string,
  message: string,
  why: string,
  fields: Record<string, unknown> = {},
) {
  recordCoreWarning(
    { operation: "mailbox_inbound", mailboxId, emailId },
    {
      message,
      why,
      fix: "None needed: the email stays in Resend and shows as not checked.",
    },
    fields,
  );
}

/**
 * Hands an inbound email to the Mailbox that owns its Resend inbox
 * (ADR 0098, spec "Webhook routing"). Never throws for a limit, Resend or
 * Redis: the email is recorded `unchecked`, or not at all. Only a Postgres
 * failure throws, which the route answers 503 so Resend retries.
 */
export async function dispatchMailboxInboundEmail(
  event: MailboxInboundEvent,
): Promise<MailboxInboundOutcome> {
  const mailbox = await routeInbox(event.inboxId);
  if (!mailbox) {
    logOutcome({ outcome: "not_mailbox" });
    return "not_mailbox";
  }
  if (!mailbox.live) {
    logOutcome({ mailboxId: mailbox.id, outcome: "closed" });
    return "closed";
  }

  const ids = { mailboxId: mailbox.id, emailId: event.emailId };
  // Before the claim, so a capped event leaves no delivery key behind.
  try {
    const cap = await mailboxInboundCap(ids);
    if (cap) {
      warn(
        mailbox.id,
        event.emailId,
        "A Mailbox email was over its cap",
        "The hourly Mailbox cap is full",
        { limit: cap },
      );
      logOutcome({ ...ids, outcome: "capped", limit: cap });
      return "capped";
    }
  } catch (error) {
    warn(
      mailbox.id,
      event.emailId,
      "A Mailbox email was not recorded",
      "Redis did not answer, so the caps could not count it",
      { failure: messageSafeErrorFields(error) },
    );
    logOutcome({ ...ids, outcome: "capped", limit: "redis" });
    return "capped";
  }

  // Writes are idempotent, so without Redis the event goes on unclaimed.
  const claim = await claimDelivery(event.svixId).catch(
    () => "unclaimed" as const,
  );
  if (claim === "done") {
    logOutcome({ ...ids, outcome: "duplicate" });
    return "duplicate";
  }
  if (claim === "running") {
    // One attempt at a time spends the Resend budget; the running one settles it.
    logOutcome({ ...ids, outcome: "running" });
    return "running";
  }

  let outcome: MailboxInboundOutcome;
  try {
    outcome = await handle(mailbox, event);
  } catch (error) {
    // A Postgres failure: Resend's retry must find the delivery unclaimed.
    if (claim === "claimed")
      await releaseDelivery(event.svixId).catch(() => {});
    throw error;
  }
  if (claim === "claimed") await finishDelivery(event.svixId).catch(() => {});
  return outcome;
}

async function handle(
  mailbox: RoutedMailbox,
  event: MailboxInboundEvent,
): Promise<MailboxInboundOutcome> {
  const ids = { mailboxId: mailbox.id, emailId: event.emailId };
  const record = async (
    senderCheck: MailboxSenderCheck,
    guard: string | null,
    reason: string,
    verifiedFrom?: string,
  ): Promise<MailboxInboundOutcome> => {
    const written = await recordMailboxEmail({
      mailboxId: mailbox.id,
      resendEmailId: event.emailId,
      resendThreadId: event.threadId,
      senderCheck,
      verifiedFromHash: verifiedFrom
        ? verifiedSenderHash(event.emailId, verifiedFrom)
        : null,
      guard,
      receivedAt: event.createdAt,
    });
    logOutcome({
      ...ids,
      outcome: written ? "recorded" : "closed",
      senderCheck,
      reason,
    });
    if (written)
      await invalidateMailboxThreadCaches(mailbox.id, event.threadId).catch(
        () => {},
      );
    return written ? "recorded" : "closed";
  };

  const senderOver = async (from: string | null | undefined) => {
    try {
      const { over, validSender } = await mailboxSenderLimit({ ...ids, from });
      return { over, validSender };
    } catch {
      return { over: "redis" as const, validSender: false };
    }
  };

  let validSender = false;
  if (event.from !== null) {
    const limit = await senderOver(event.from);
    if (limit.over)
      return record("unchecked", null, `sender_limit:${limit.over}`);
    validSender = limit.validSender;
  }

  if (!(await takeMailboxResendSlot()))
    return record("unchecked", null, "resend_window");
  let email: ReceivedEmail;
  try {
    email = await getMailboxReceivedEmail(event.emailId);
  } catch (error) {
    warn(
      mailbox.id,
      event.emailId,
      "Could not read a Mailbox email from Resend",
      "Resend failed or timed out",
      { failure: messageSafeErrorFields(error) },
    );
    return record("unchecked", null, "resend_read");
  }

  if (event.from === null) {
    const limit = await senderOver(email.from);
    if (limit.over)
      return record("unchecked", null, `sender_limit:${limit.over}`);
    validSender = limit.validSender;
  }

  const sender = parseSingleSender(email.from);
  const guard = sender
    ? loopGuardReason({
        from: sender.address,
        subject: email.subject,
        headers: email.headers,
        ownAddress: mailbox.address,
      })
    : null;

  // A malformed or multi-address From is never verified.
  if (!validSender || !sender)
    return record("unverified", guard, "invalid_sender");
  if (!email.rawDownloadUrl) return record("unchecked", guard, "no_raw");
  if (!(await takeMailboxResendSlot()))
    return record("unchecked", guard, "resend_window");
  const rawUrl = email.rawDownloadUrl;
  let verdict: MailboxSenderCheck | null;
  try {
    verdict = await withRawDownloadSlot(async () => {
      const dkim = await verifyAlignedDkim(
        await downloadMailboxReceivedEmailRaw(rawUrl),
      );
      if (dkim.verdict === "FAIL" || !dkim.from) return "unverified";
      return dkim.from === sender.address ? "verified" : "mismatch";
    });
  } catch (error) {
    warn(
      mailbox.id,
      event.emailId,
      "Could not check a Mailbox email's sender",
      "The raw email download or DKIM check failed",
      { failure: messageSafeErrorFields(error) },
    );
    return record("unchecked", guard, "raw_failed");
  }
  if (!verdict) return record("unchecked", guard, "raw_busy");
  return record(
    verdict,
    guard,
    "checked",
    verdict === "verified" ? sender.address : undefined,
  );
}

/**
 * Inserts or upgrades the email's row while its Mailbox is live, in one
 * transaction that locks the Mailbox row. A checked verdict is never
 * replaced by `unchecked`, and a row never moves to another Mailbox. False
 * when the Mailbox is no longer live: nothing is written.
 */
export async function recordMailboxEmail(input: {
  mailboxId: string;
  resendEmailId: string;
  resendThreadId: string;
  senderCheck: MailboxSenderCheck;
  verifiedFromHash: string | null;
  guard: string | null;
  receivedAt: Date;
}): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // A no-op update locks the row, so a close cannot commit in between.
    const { count } = await tx.mailbox.updateMany({
      where: { id: input.mailboxId, ...LIVE_MAILBOX_WHERE },
      data: { state: MAILBOX_STATE.ACTIVE },
    });
    if (count === 0) return false;
    await tx.mailboxEmail.createMany({
      data: [{ ...input, direction: "inbound" }],
      skipDuplicates: true,
    });
    if (input.senderCheck !== "unchecked")
      await tx.mailboxEmail.updateMany({
        where: {
          mailboxId: input.mailboxId,
          resendEmailId: input.resendEmailId,
          senderCheck: "unchecked",
        },
        data: {
          senderCheck: input.senderCheck,
          verifiedFromHash: input.verifiedFromHash,
          guard: input.guard,
        },
      });
    return true;
  });
}
