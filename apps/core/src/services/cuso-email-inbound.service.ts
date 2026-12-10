import type { Prisma } from "@sokosumi/database";

import {
  downloadReceivedEmailRaw,
  getReceivedEmail,
  type ReceivedEmail,
} from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { parseAddress } from "@/lib/contacts/capture-provider";
import { newEmailText } from "@/lib/cuso-email/body";
import { businessChoices, pickBusiness } from "@/lib/cuso-email/choice";
import { type CusoEmailConfig, cusoEmailConfig } from "@/lib/cuso-email/config";
import {
  type AlignedDkimResult,
  verifyAlignedDkim,
} from "@/lib/cuso-email/dkim";
import { type LoopGuardReason, loopGuardReason } from "@/lib/cuso-email/guards";
import {
  type CusoFixedReplyKind,
  claimFixedReply,
  type InboundRateLimitScope,
  inboundRateLimitScope,
} from "@/lib/cuso-email/limits";
import { threadIdFromReplyAddress } from "@/lib/cuso-email/reply-token";
import prisma from "@/lib/db/prisma";
import { createCoreLogger, emitCoreError, emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  type CusoListItem,
  listCusosForUser,
} from "@/services/cmo-cuso.service";
import { postCusoInboundEmail } from "@/services/cuso-email-chat.service";
import {
  type CusoFixedReply,
  type CusoFixedReplyInbound,
  sendCusoFixedReply,
} from "@/services/cuso-email-fixed-reply.service";

/** A drop that earns a fixed reply when today's slot is free. */
type RepliedDropReason =
  | "unknown_sender"
  | "unverified_sender"
  | "dkim_fail"
  | "not_member";

export type CusoInboundDropReason =
  | LoopGuardReason
  | RepliedDropReason
  /**
   * It earned a fixed reply, but the daily cap had already spent today's
   * slot for that kind and address: Core chose not to answer. Kept apart
   * from a drop that never earned one (no DKIM pass), which ops can't trust.
   */
  | `${RepliedDropReason}_reply_capped`
  | `rate_limited_${Exclude<InboundRateLimitScope, "unavailable">}`
  | "empty"
  | "rate_limit_unavailable"
  | "retry_exhausted"
  /** The member's answer to "which business?": it routed the thread. */
  | "business_chosen";

export type CusoInboundOutcome =
  | { outcome: "skipped" }
  | { outcome: "retry" }
  | {
      outcome: "dropped";
      reason: CusoInboundDropReason;
      /** The fixed reply this email earned and claimed; Core tried to send it. */
      fixedReply: CusoFixedReplyKind | null;
    }
  | {
      /** Held in a thread that asks which business (ADR 0093 decision 4). */
      outcome: "awaiting_choice";
      threadId: string;
      fixedReply: null;
    }
  | {
      /** The sender's member message in Cuso's room, which runs his turn. */
      outcome: "posted";
      threadId: string;
      chatMessageId: string;
      fixedReply: null;
    };

/** An email no attempt has decided yet. */
const UNDECIDED = { status: "RECEIVED", threadId: null } as const;
/**
 * An email still to settle: undecided, or routed to a Cuso (thread set) and
 * not yet posted to his room.
 */
const UNSETTLED = { status: "RECEIVED" } as const;

/** Another attempt decided the email first; this one writes nothing. */
class AlreadyDecidedError extends Error {
  override name = "AlreadyDecidedError";
}

/** The limiter cannot count; a later attempt checks again. */
class RateLimitUnavailableError extends Error {
  override name = "RateLimitUnavailableError";
}

/** Resend has the email but no raw MIME yet; a later attempt asks again. */
class RawEmailUnavailableError extends Error {
  override name = "RawEmailUnavailableError";
}

const MESSAGE_ID = /<[^<>\s]+>/g;

function messageIds(value: string | undefined): string[] {
  return value?.match(MESSAGE_ID) ?? [];
}

function lowercaseKeys(
  headers: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
}

async function verifySender(
  email: ReceivedEmail,
  lastAttempt: boolean,
): Promise<AlignedDkimResult> {
  // ADR 0093: no raw MIME after the retries means the mail is unverified.
  const unverified: AlignedDkimResult = {
    verdict: "FAIL",
    from: null,
    signingDomains: [],
  };
  if (!email.rawDownloadUrl) {
    if (lastAttempt) return unverified;
    throw new RawEmailUnavailableError("Resend returned no raw MIME");
  }
  let raw: Buffer;
  try {
    raw = await downloadReceivedEmailRaw(email.rawDownloadUrl);
  } catch (error) {
    if (lastAttempt) return unverified;
    throw error;
  }
  return verifyAlignedDkim(raw);
}

const THREAD_SELECT = {
  id: true,
  userId: true,
  sokoBotId: true,
  state: true,
} as const;

interface ThreadRoute {
  existingThreadId: string | null;
  sokoBotId: string | null;
  state: "ROUTED" | "NEEDS_CHOICE";
}

/**
 * The member's thread this email continues, found by the signed Reply-To
 * token, then by `In-Reply-To`/`References`; null for a new thread. A thread
 * only matches its own user: the token routes, it never identifies.
 */
async function findThread(
  userId: string,
  email: ReceivedEmail,
  headers: Record<string, string>,
  config: CusoEmailConfig,
) {
  for (const address of [...email.receivedFor, ...email.to]) {
    const threadId = threadIdFromReplyAddress(address, {
      domain: config.replyDomain,
      secret: config.replySecret,
    });
    if (!threadId) continue;
    const thread = await prisma.cusoEmailThread.findUnique({
      where: { id: threadId },
      select: THREAD_SELECT,
    });
    if (thread?.userId === userId) return thread;
  }
  const ids = [
    ...messageIds(headers["in-reply-to"]),
    ...messageIds(headers.references),
  ];
  if (ids.length === 0) return null;
  const earlier = await prisma.cusoEmailMessage.findFirst({
    where: {
      messageIdHeader: { in: ids },
      threadId: { not: null },
      thread: { userId },
    },
    select: { threadId: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (!earlier?.threadId) return null;
  return prisma.cusoEmailThread.findUnique({
    where: { id: earlier.threadId },
    select: THREAD_SELECT,
  });
}

/**
 * Where the email goes: its thread while that thread still has a Cuso the
 * member works with (or still waits for their choice), else a new thread for
 * their one Cuso, or one that asks which business (ADR 0093 decision 4).
 */
function routeThread(
  thread: Awaited<ReturnType<typeof findThread>>,
  cusoIds: string[],
): ThreadRoute {
  if (thread?.state === "NEEDS_CHOICE")
    return {
      existingThreadId: thread.id,
      sokoBotId: null,
      state: "NEEDS_CHOICE",
    };
  if (
    thread?.state === "ROUTED" &&
    thread.sokoBotId &&
    cusoIds.includes(thread.sokoBotId)
  )
    return {
      existingThreadId: thread.id,
      sokoBotId: thread.sokoBotId,
      state: "ROUTED",
    };
  const [only, ...others] = cusoIds;
  return only && others.length === 0
    ? { existingThreadId: null, sokoBotId: only, state: "ROUTED" }
    : { existingThreadId: null, sokoBotId: null, state: "NEEDS_CHOICE" };
}

interface Drop {
  reason: CusoInboundDropReason;
  fixedReply?: CusoFixedReplyKind | null;
}

/**
 * Checks an inbound email stored by the Resend webhook and records the
 * outcome on its `CusoEmailMessage` (ADR 0093): DROPPED or REFUSED with a
 * reason, AWAITING_CHOICE in a thread that asks which business, or routed
 * into its Email thread and POSTED to its Cuso's room. Never throws: an
 * attempt that fails leaves the row unsettled for the next attempt, and the
 * last attempt drops it.
 */
export async function processCusoInboundEmail(
  providerEmailId: string,
  options: { lastAttempt?: boolean } = {},
): Promise<CusoInboundOutcome> {
  const config = cusoEmailConfig(getEnv());
  if (!config) return { outcome: "skipped" };
  const row = await prisma.cusoEmailMessage.findUnique({
    where: { providerEmailId },
    select: { id: true, status: true, threadId: true, messageIdHeader: true },
  });
  if (row?.status !== UNSETTLED.status) return { outcome: "skipped" };

  const context = {
    operation: "cuso_email_inbound",
    cusoEmail: { id: row.id, providerEmailId },
  };
  const lastAttempt = options.lastAttempt ?? false;
  try {
    const result =
      row.threadId === null
        ? await decide(row, providerEmailId, config, lastAttempt)
        : await postRoutedEmail(
            row.id,
            await getReceivedEmail(providerEmailId),
            {},
          );
    const log = createCoreLogger(context);
    log.set({ cusoEmail: { id: row.id, providerEmailId, ...result.log } });
    log.emit();
    return result.outcome;
  } catch (error) {
    const fields = { failure: messageSafeErrorFields(error) };
    // ADR 0093: the limiter fails closed. Say so on the row and in the log
    // so a Redis outage shows instead of a silent day of retries.
    const waitsForLimiter = error instanceof RateLimitUnavailableError;
    if (waitsForLimiter && !lastAttempt) {
      await prisma.cusoEmailMessage.updateMany({
        where: { id: row.id, ...UNDECIDED },
        data: { reason: "rate_limit_unavailable" },
      });
      emitCoreWarning(
        {
          ...context,
          cusoEmail: { ...context.cusoEmail, reason: "rate_limit_unavailable" },
        },
        {
          message: "An inbound Cuso email waits for the rate limiter",
          why: "Redis did not answer, and inbound email fails closed without a count (ADR 0093)",
          fix: "Check REDIS_URL and Redis health; the cuso-email-inbound cron retries it for a day.",
        },
        fields,
      );
      return { outcome: "retry" };
    }
    if (!lastAttempt) {
      emitCoreWarning(
        context,
        {
          message: "Could not process an inbound Cuso email",
          why: "Reading the email from Resend, recording its outcome or posting it to Cuso's room failed",
          fix: "The cuso-email-inbound cron retries it for a day.",
        },
        fields,
      );
      return { outcome: "retry" };
    }
    emitCoreError(
      context,
      {
        message: "Gave up on an inbound Cuso email",
        why: "Every attempt for a day failed to read or record the email",
        fix: "Look up the email in Resend by providerEmailId; the sender got no answer.",
      },
      fields,
    );
    return recordDrop(
      row.id,
      {
        reason: waitsForLimiter ? "rate_limit_unavailable" : "retry_exhausted",
      },
      {},
      null,
      UNSETTLED,
    );
  }
}

async function decide(
  stored: { id: string; messageIdHeader: string | null },
  providerEmailId: string,
  config: CusoEmailConfig,
  lastAttempt: boolean,
): Promise<{ outcome: CusoInboundOutcome; log: Record<string, unknown> }> {
  const messageId = stored.id;
  const email = await getReceivedEmail(providerEmailId);
  const headers = lowercaseKeys(email.headers);
  const threading = {
    inReplyTo: messageIds(headers["in-reply-to"])[0] ?? null,
    references: messageIds(headers.references),
    // Cuso's reply threads on this; the webhook payload may lack it.
    ...(stored.messageIdHeader
      ? {}
      : {
          messageIdHeader:
            email.messageId ?? messageIds(headers["message-id"])[0] ?? null,
        }),
  };
  const ownAddresses = new Set([
    config.fromAddress,
    `cuso@${config.replyDomain}`,
  ]);
  const guard = (from: string) =>
    loopGuardReason({ from, subject: email.subject, headers, ownAddresses });
  const log: Record<string, unknown> = {
    resendVerdict: email.authentication,
  };
  const answering = (sender: string): CusoFixedReplyInbound => ({
    id: messageId,
    fromAddress: sender,
    subject: email.subject,
    messageIdHeader: email.messageId,
    references: threading.references,
  });
  const dropped = async (
    sender: string,
    drop: Drop,
    fields: Prisma.CusoEmailMessageUpdateManyMutationInput,
  ) => {
    const recorded = await recordDrop(
      messageId,
      drop,
      { ...threading, ...fields },
      sender,
    );
    if (recorded.outcome === "dropped" && recorded.fixedReply)
      await sendFixedReply({ kind: recorded.fixedReply }, answering(sender));
    return {
      outcome: recorded,
      log: {
        ...log,
        outcome:
          recorded.outcome === "dropped" && recorded.fixedReply
            ? "refused"
            : recorded.outcome,
        reason: drop.reason,
      },
    };
  };

  const headerFrom = addressOf(email.from);
  const unverifiedGuard = guard(headerFrom);
  if (unverifiedGuard)
    return dropped(headerFrom, { reason: unverifiedGuard }, {});

  const dkim = await verifySender(email, lastAttempt);
  const sender = dkim.from ?? headerFrom;
  log.dkim = { verdict: dkim.verdict, signingDomains: dkim.signingDomains };
  const verified = { authVerdict: dkim.verdict, fromAddress: sender } as const;
  // Resend's `from` and the signed From header can differ.
  const verifiedGuard = sender === headerFrom ? null : guard(sender);
  if (verifiedGuard)
    return dropped(sender, { reason: verifiedGuard }, verified);

  // Better Auth stores emails lowercased; `sender` is lowercased too.
  const user = await prisma.user.findUnique({
    where: { email: sender },
    select: { id: true, emailVerified: true },
  });
  if (!user?.emailVerified) {
    return dropped(
      sender,
      {
        reason: user ? "unverified_sender" : "unknown_sender",
        fixedReply: dkim.verdict === "PASS" ? "unknown_sender" : null,
      },
      verified,
    );
  }
  const cusos = await listCusosForUser(user.id);
  const cusoIds = cusos.map((cuso) => cuso.sokoBotId);
  if (dkim.verdict === "FAIL") {
    return dropped(
      sender,
      {
        reason: "dkim_fail",
        fixedReply: cusoIds.length > 0 ? "unverified_mail" : null,
      },
      verified,
    );
  }
  if (cusoIds.length === 0) {
    return dropped(
      sender,
      { reason: "not_member", fixedReply: "no_cuso" },
      verified,
    );
  }
  if (!newEmailText(email.text, email.html))
    return dropped(sender, { reason: "empty" }, verified);

  const route = routeThread(
    await findThread(user.id, email, headers, config),
    cusoIds,
  );
  const limited = await inboundRateLimitScope({
    sender,
    sokoBotId: route.sokoBotId,
  });
  if (limited === "unavailable")
    throw new RateLimitUnavailableError("Redis cannot count inbound email");
  if (limited)
    return dropped(sender, { reason: `rate_limited_${limited}` }, verified);
  if (route.existingThreadId && route.state === "NEEDS_CHOICE")
    return chooseBusiness({
      messageId,
      threadId: route.existingThreadId,
      email,
      cusos,
      fields: { ...threading, ...verified },
      inbound: answering(sender),
      log,
    });

  let threadId: string;
  try {
    threadId = await prisma.$transaction(async (tx) => {
      const id =
        route.existingThreadId ??
        (
          await tx.cusoEmailThread.create({
            data: {
              userId: user.id,
              sokoBotId: route.sokoBotId,
              subject: email.subject,
              state: route.state,
            },
            select: { id: true },
          })
        ).id;
      const { count } = await tx.cusoEmailMessage.updateMany({
        where: { id: messageId, ...UNDECIDED },
        data: {
          ...threading,
          ...verified,
          threadId: id,
          status:
            route.state === "NEEDS_CHOICE" ? "AWAITING_CHOICE" : "RECEIVED",
          reason: null,
        },
      });
      // Rolls back the new thread too.
      if (count === 0) throw new AlreadyDecidedError();
      return id;
    });
  } catch (error) {
    if (error instanceof AlreadyDecidedError)
      return { outcome: { outcome: "skipped" }, log: {} };
    throw error;
  }
  const routed = {
    ...log,
    threadId,
    threadState: route.state,
    newThread: route.existingThreadId === null,
  };
  if (route.state === "ROUTED")
    return postRoutedEmail(messageId, email, routed);
  if (route.existingThreadId === null)
    await sendFixedReply(
      { kind: "choose_business", threadId },
      answering(sender),
    );
  return {
    outcome: { outcome: "awaiting_choice", threadId, fixedReply: null },
    log: { ...routed, outcome: "awaiting_choice" },
  };
}

/**
 * An email in a thread that asks which business (ADR 0093 decision 4). One
 * that names a business routes the thread to that Cuso and posts the emails
 * it held, oldest first; it is never posted itself: it only chose. Any other
 * is held too, as it may be a real message, and the question goes again.
 */
async function chooseBusiness(input: {
  messageId: string;
  threadId: string;
  email: ReceivedEmail;
  cusos: CusoListItem[];
  fields: Prisma.CusoEmailMessageUpdateManyMutationInput;
  inbound: CusoFixedReplyInbound;
  log: Record<string, unknown>;
}): Promise<{ outcome: CusoInboundOutcome; log: Record<string, unknown> }> {
  const { messageId, threadId } = input;
  const log = { ...input.log, threadId, threadState: "NEEDS_CHOICE" };
  const picked = pickBusiness(
    newEmailText(input.email.text, input.email.html),
    businessChoices(input.cusos),
  );
  if (!picked) {
    const { count } = await prisma.cusoEmailMessage.updateMany({
      where: { id: messageId, ...UNDECIDED },
      data: {
        ...input.fields,
        threadId,
        status: "AWAITING_CHOICE",
        reason: "choice_unclear",
      },
    });
    if (count === 0) return { outcome: { outcome: "skipped" }, log: {} };
    await sendFixedReply({ kind: "choose_business", threadId }, input.inbound);
    return {
      outcome: { outcome: "awaiting_choice", threadId, fixedReply: null },
      log: { ...log, outcome: "awaiting_choice", reason: "choice_unclear" },
    };
  }

  try {
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.cusoEmailMessage.updateMany({
        where: { id: messageId, ...UNDECIDED },
        data: {
          ...input.fields,
          threadId,
          status: "DROPPED",
          reason: "business_chosen",
        },
      });
      if (count === 0) throw new AlreadyDecidedError();
      // A thread another answer routed first keeps its Cuso.
      await tx.cusoEmailThread.updateMany({
        where: { id: threadId, state: "NEEDS_CHOICE" },
        data: { state: "ROUTED", sokoBotId: picked.sokoBotId },
      });
      await tx.cusoEmailMessage.updateMany({
        where: { threadId, direction: "IN", status: "AWAITING_CHOICE" },
        data: { status: "RECEIVED", reason: null },
      });
    });
  } catch (error) {
    if (error instanceof AlreadyDecidedError)
      return { outcome: { outcome: "skipped" }, log: {} };
    throw error;
  }

  // Posted here, or by the retry cron if this attempt stops: they are
  // RECEIVED in a routed thread now.
  const held = await prisma.cusoEmailMessage.findMany({
    where: { threadId, direction: "IN", status: "RECEIVED" },
    select: { id: true, providerEmailId: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const chosen = { ...log, sokoBotId: picked.sokoBotId };
  let result: { outcome: CusoInboundOutcome; log: Record<string, unknown> } = {
    outcome: {
      outcome: "dropped",
      reason: "business_chosen",
      fixedReply: null,
    },
    log: { ...chosen, outcome: "business_chosen" },
  };
  for (const row of held) {
    result = await postRoutedEmail(
      row.id,
      await getReceivedEmail(row.providerEmailId),
      chosen,
    );
  }
  return result;
}

/**
 * Sends a fixed reply the email earned. A failure is logged, not thrown: the
 * email's outcome is already recorded, a refusal is a courtesy that silence
 * may replace, and the retry cron asks a question that never went out.
 */
async function sendFixedReply(
  reply: CusoFixedReply,
  inbound: CusoFixedReplyInbound,
): Promise<void> {
  try {
    await sendCusoFixedReply(reply, inbound);
  } catch (error) {
    emitCoreWarning(
      {
        operation: "cuso_email_fixed_reply",
        cusoEmail: { id: inbound.id, fixedReply: reply.kind },
      },
      {
        message: "Could not send a fixed reply to an email to Cuso",
        why: "Resend refused it or Core could not record it",
        fix:
          reply.kind === "choose_business"
            ? "The cuso-email-inbound cron asks a thread's first question again for a day."
            : "None needed: the sender gets no reply this time, and silence is the safe side.",
      },
      { failure: messageSafeErrorFields(error) },
    );
  }
}

async function postRoutedEmail(
  messageId: string,
  email: ReceivedEmail,
  log: Record<string, unknown>,
): Promise<{ outcome: CusoInboundOutcome; log: Record<string, unknown> }> {
  const posted = await postCusoInboundEmail(messageId, email);
  if (!posted) return { outcome: { outcome: "skipped" }, log: {} };
  return {
    outcome: { outcome: "posted", ...posted, fixedReply: null },
    log: { ...log, ...posted, outcome: "posted" },
  };
}

/**
 * Records a drop unless another attempt already settled this email (where
 * `pending` says what still counts as unsettled). An
 * email that earned a fixed reply and got today's slot is REFUSED (its
 * caller sends the reply); one whose slot was taken is DROPPED with its
 * reason marked `_reply_capped`.
 */
async function recordDrop(
  messageId: string,
  drop: Drop,
  fields: Prisma.CusoEmailMessageUncheckedUpdateManyInput,
  sender: string | null,
  pending: typeof UNDECIDED | typeof UNSETTLED = UNDECIDED,
): Promise<Extract<CusoInboundOutcome, { outcome: "dropped" | "skipped" }>> {
  const claimed =
    drop.fixedReply && sender
      ? await claimFixedReply(drop.fixedReply, sender)
      : null;
  const fixedReply = claimed ? (drop.fixedReply ?? null) : null;
  const reason = claimed === false ? cappedReason(drop.reason) : drop.reason;
  const { count } = await prisma.cusoEmailMessage.updateMany({
    where: { id: messageId, ...pending },
    data: {
      ...fields,
      status: fixedReply ? "REFUSED" : "DROPPED",
      reason,
    },
  });
  if (count === 0) return { outcome: "skipped" };
  return { outcome: "dropped", reason, fixedReply };
}

/** The reason for a drop whose fixed reply the daily cap held back. */
function cappedReason(reason: CusoInboundDropReason): CusoInboundDropReason {
  switch (reason) {
    case "unknown_sender":
    case "unverified_sender":
    case "dkim_fail":
    case "not_member":
      return `${reason}_reply_capped`;
    default:
      return reason;
  }
}

/** The bare, lowercased address of a header value such as `Name <a@b.c>`. */
function addressOf(value: string): string {
  return parseAddress(value, "invitation")?.email ?? value.trim().toLowerCase();
}

/** Leaves the webhook's own background run time to finish first. */
const RETRY_AFTER_MS = 2 * 60_000;
/** ADR 0093's raw MIME retries end here; the last attempt decides. */
const GIVE_UP_AFTER_MS = 24 * 60 * 60_000;
const RETRY_BATCH = 25;

/**
 * Runs inbound emails still unsettled after the webhook's attempt again,
 * oldest first; one older than a day gets its last attempt.
 */
export async function retryCusoInboundEmails(input: {
  shouldContinue: () => boolean;
  now?: Date;
}): Promise<Record<CusoInboundOutcome["outcome"], number>> {
  const counts = {
    skipped: 0,
    retry: 0,
    dropped: 0,
    awaiting_choice: 0,
    posted: 0,
  };
  if (!cusoEmailConfig(getEnv())) return counts;
  const now = input.now ?? new Date();
  const rows = await prisma.cusoEmailMessage.findMany({
    where: {
      direction: "IN",
      ...UNSETTLED,
      createdAt: { lt: new Date(now.getTime() - RETRY_AFTER_MS) },
    },
    select: { providerEmailId: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: RETRY_BATCH,
  });
  for (const row of rows) {
    if (!input.shouldContinue()) break;
    const lastAttempt =
      now.getTime() - row.createdAt.getTime() >= GIVE_UP_AFTER_MS;
    const { outcome } = await processCusoInboundEmail(row.providerEmailId, {
      lastAttempt,
    });
    counts[outcome] += 1;
  }
  return counts;
}
