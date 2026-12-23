import type { ReceivedEmail } from "@/clients/email.client";
import {
  getInboxThread,
  getMailboxReceivedEmail,
  isMailboxResendFailure,
  MailboxResendError,
  type Patience,
  readMailboxRawEmail,
} from "@/clients/mailbox-resend.client";
import { verifyAlignedDkim } from "@/lib/cuso-email/dkim";
import { loopGuardReason } from "@/lib/cuso-email/guards";
import {
  claimDelivery,
  finishDelivery,
  releaseDelivery,
} from "@/lib/cuso-email/redis";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning, tryUseLogger } from "@/lib/evlog";
import { parseSingleSender } from "@/lib/mailbox/address";
import {
  deleteMailboxCaches,
  invalidateMailboxThreadCaches,
} from "@/lib/mailbox/cache";
import {
  HIDDEN_THREAD_GUARD,
  LIVE_MAILBOX_WHERE,
  MAILBOX_STATE,
  type MailboxSenderCheck,
} from "@/lib/mailbox/config";
import { mailboxInboundCap, mailboxSenderLimit } from "@/lib/mailbox/limits";
import { NEW_EMAIL_THREAD } from "@/lib/mailbox/reply-draft";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";

import { LOCK_TIMEOUT, RECORD_TRANSACTION } from "./mailbox-delivery.service";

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
   * email's row: Resend does not retry after this 200. The email still shows
   * in its thread, and only a manual replay after the lease checks it.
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
      fix: "None needed: the email stays in Resend and shows in its thread.",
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

/** An email is recorded `unchecked` rather than kept waiting for the window. */
const NO_WAIT: Patience = { waitSeconds: 0 };

async function handle(
  mailbox: RoutedMailbox,
  event: MailboxInboundEvent,
): Promise<MailboxInboundOutcome> {
  const ids = { mailboxId: mailbox.id, emailId: event.emailId };
  const record = async (
    senderCheck: MailboxSenderCheck,
    guard: string | null,
    reason: string,
  ): Promise<MailboxInboundOutcome> => {
    const written = await recordMailboxEmail({
      mailboxId: mailbox.id,
      resendEmailId: event.emailId,
      resendThreadId: event.threadId,
      senderCheck,
      guard,
      receivedAt: event.createdAt,
    });
    logOutcome({
      ...ids,
      outcome: written ? "recorded" : "closed",
      senderCheck,
      reason,
    });
    if (!written) return "closed";
    // A thread can move before its email is recorded, or arrive as spam.
    if (guard === null)
      await syncThreadFolder(event).catch((error: unknown) => {
        if (!(error instanceof MailboxResendError)) throw error;
        // The email counts as unread, as if its thread were in the inbox.
        tryUseLogger()?.set({ mailboxThreadFolder: error.failure });
      });
    await invalidateMailboxThreadCaches(mailbox.id, event.threadId).catch(
      () => {},
    );
    return "recorded";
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

  let email: ReceivedEmail;
  try {
    email = await getMailboxReceivedEmail(event.emailId, NO_WAIT);
  } catch (error) {
    if (isMailboxResendFailure(error, "busy"))
      return record("unchecked", null, "resend_window");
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
  let verdict: MailboxSenderCheck;
  try {
    const dkim = await readMailboxRawEmail(
      email.rawDownloadUrl,
      NO_WAIT,
      verifyAlignedDkim,
    );
    if (dkim.verdict === "FAIL" || !dkim.from) verdict = "unverified";
    else verdict = dkim.from === sender.address ? "verified" : "mismatch";
  } catch (error) {
    if (isMailboxResendFailure(error, "busy"))
      return record("unchecked", guard, "resend_window");
    if (isMailboxResendFailure(error, "downloads-busy"))
      return record("unchecked", guard, "raw_busy");
    warn(
      mailbox.id,
      event.emailId,
      "Could not check a Mailbox email's sender",
      "The raw email download or DKIM check failed",
      { failure: messageSafeErrorFields(error) },
    );
    return record("unchecked", guard, "raw_failed");
  }
  return record(verdict, guard, "checked");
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
  /** Why no person wrote it, or null. */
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
          // Null must not undo `HIDDEN_THREAD_GUARD`.
          ...(input.guard && { guard: input.guard }),
        },
      });
    return true;
  });
}

/**
 * Records an email that left a Mailbox's inbox. Resend sends this event for
 * the app's own emails too and never says who sent one, so the row names
 * nobody; `recordSentReply` names the person, whichever comes first. It takes
 * no cap and no Resend call: only people with the inbox can cause it.
 */
export async function recordMailboxSentEmail(
  event: Pick<
    MailboxInboundEvent,
    "inboxId" | "threadId" | "emailId" | "createdAt"
  >,
): Promise<"not_mailbox" | "recorded"> {
  const { emailId, threadId } = event;
  const mailbox = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
    // Not from the route cache: an inbox can move to another Mailbox. The
    // no-op update waits for a send on its way and holds off a close.
    const where = { resendInboxId: event.inboxId, ...LIVE_MAILBOX_WHERE };
    const { count } = await tx.mailbox.updateMany({
      where,
      data: { state: MAILBOX_STATE.ACTIVE },
    });
    if (count === 0) return null;
    const live = await tx.mailbox.findFirst({ where, select: { id: true } });
    if (!live) return null;
    const email = { mailboxId: live.id, resendEmailId: emailId };
    await tx.mailboxEmail.createMany({
      data: [
        {
          ...email,
          resendThreadId: threadId,
          direction: "outbound",
          senderCheck: "unchecked",
          receivedAt: event.createdAt,
        },
      ],
      skipDuplicates: true,
    });
    // The app did not know the thread of its new email.
    await tx.mailboxEmail.updateMany({
      where: { ...email, resendThreadId: NEW_EMAIL_THREAD },
      data: { resendThreadId: threadId },
    });
    return live;
  }, RECORD_TRANSACTION);
  const outcome = mailbox ? "recorded" : "not_mailbox";
  tryUseLogger()?.set({
    mailboxSent: {
      outcome,
      ...(mailbox && { mailboxId: mailbox.id, emailId }),
    },
  });
  if (mailbox)
    await invalidateMailboxThreadCaches(mailbox.id, threadId).catch(() => {});
  return outcome;
}

/**
 * Marks a thread's received emails while Resend has it in spam or trash, so
 * they stop counting as unread (no list shows them), and unmarks them in any
 * other folder. What each person had read stays, and so does a loop guard's
 * reason. Null without a live Mailbox for the inbox.
 *
 * Events come late, twice and in any order, so none is believed: the folder is
 * read from Resend while the Mailbox is locked. Whoever writes last also read
 * last, and any later move sends another event.
 */
async function syncThreadFolder({
  inboxId,
  threadId,
}: {
  inboxId: string;
  threadId: string;
}): Promise<{ id: string } | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
    // Not from the route cache: an inbox can move to another Mailbox.
    const where = { resendInboxId: inboxId, ...LIVE_MAILBOX_WHERE };
    const { count } = await tx.mailbox.updateMany({
      where,
      data: { state: MAILBOX_STATE.ACTIVE },
    });
    if (count === 0) return null;
    const live = await tx.mailbox.findFirst({ where, select: { id: true } });
    if (!live) return null;
    const { folder } = await getInboxThread({ inboxId, threadId }, NO_WAIT);
    const hidden = folder === "spam" || folder === "trash";
    await tx.mailboxEmail.updateMany({
      where: {
        mailboxId: live.id,
        resendThreadId: threadId,
        direction: "inbound",
        guard: hidden ? null : HIDDEN_THREAD_GUARD,
      },
      data: { guard: hidden ? HIDDEN_THREAD_GUARD : null },
    });
    return live;
  }, RECORD_TRANSACTION);
}

/**
 * Follows a thread that moved in Resend. Throws while Resend or Postgres does
 * not answer, so the event comes again.
 */
export async function recordMailboxThreadMove(event: {
  inboxId: string;
  threadId: string;
}): Promise<"not_mailbox" | "recorded" | "gone"> {
  let mailbox: { id: string } | null;
  try {
    mailbox = await syncThreadFolder(event);
  } catch (error) {
    // Deleted for good since: nothing to follow.
    if (isMailboxResendFailure(error, "gone")) return "gone";
    throw error;
  }
  if (!mailbox) return "not_mailbox";
  tryUseLogger()?.set({
    mailboxThreadMove: { mailboxId: mailbox.id, threadId: event.threadId },
  });
  await invalidateMailboxThreadCaches(mailbox.id, event.threadId).catch(
    () => {},
  );
  return "recorded";
}

/**
 * Tells the platform admins that a live Mailbox's inbox was deleted in Resend,
 * and drops the cached mail, so its page says so on the next load. The Mailbox
 * stays: closing it would block its address for good, which only an admin
 * decides. A close deletes its inbox after the Mailbox stopped being live, so
 * its own event reports nothing.
 */
export async function reportDeletedMailboxInbox(
  inboxId: string,
): Promise<"not_mailbox" | "reported"> {
  const mailbox = await prisma.mailbox.findFirst({
    where: { resendInboxId: inboxId, ...LIVE_MAILBOX_WHERE },
    select: { id: true, workspaceId: true },
  });
  if (!mailbox) return "not_mailbox";
  // Without Redis the copies expire within ten minutes.
  await deleteMailboxCaches(mailbox.id).catch(() => {});
  recordCoreWarning(
    {
      operation: "mailbox_inbox_deleted",
      mailboxId: mailbox.id,
      workspaceId: mailbox.workspaceId,
    },
    {
      message: "A Mailbox's inbox was deleted in Resend",
      why: "Someone deleted it in Resend, not by closing the Mailbox in Sokosumi",
      fix: "At /admin/mailboxes, disconnect it to use the address again with a new inbox, or close it to retire the address for good.",
    },
  );
  return "reported";
}
