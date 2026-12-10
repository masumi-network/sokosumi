import type { Prisma } from "@sokosumi/database";

import {
  downloadReceivedEmailRaw,
  getReceivedEmail,
  type ReceivedEmail,
} from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { newEmailText } from "@/lib/cuso-email/body";
import { type CusoEmailConfig, cusoEmailConfig } from "@/lib/cuso-email/config";
import {
  type AlignedDkimResult,
  verifyAlignedDkim,
} from "@/lib/cuso-email/dkim";
import { loopGuardReason } from "@/lib/cuso-email/guards";
import {
  type CusoFixedReplyKind,
  claimFixedReply,
  inboundRateLimitScope,
} from "@/lib/cuso-email/limits";
import {
  bareAddress,
  threadIdFromReplyAddress,
} from "@/lib/cuso-email/reply-token";
import prisma from "@/lib/db/prisma";
import { createCoreLogger, emitCoreError, emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { listCusosForUser } from "@/services/cmo-cuso.service";

export type CusoInboundOutcome =
  | { outcome: "skipped" }
  | { outcome: "retry" }
  | {
      outcome: "dropped";
      reason: string;
      /** The fixed reply this email earned and claimed (SOKD-704 sends it). */
      fixedReply: CusoFixedReplyKind | null;
    }
  | {
      outcome: "accepted";
      threadId: string;
      fixedReply: null;
    };

/**
 * An email no attempt has decided yet. A verified email routed to a Cuso
 * keeps RECEIVED with its thread set until SOKD-702 posts it (POSTED).
 */
const UNDECIDED = { status: "RECEIVED", threadId: null } as const;

/** Another attempt decided the email first; this one writes nothing. */
class AlreadyDecidedError extends Error {
  override name = "AlreadyDecidedError";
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
  if (!email.rawDownloadUrl) {
    // ADR 0093: no raw MIME after the retries means the mail is unverified.
    if (lastAttempt) return { verdict: "FAIL", from: null, signingDomains: [] };
    throw new RawEmailUnavailableError("Resend returned no raw MIME");
  }
  return verifyAlignedDkim(
    await downloadReceivedEmailRaw(email.rawDownloadUrl),
  );
}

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
      select: { id: true, userId: true, sokoBotId: true, state: true },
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
    orderBy: { createdAt: "desc" },
  });
  if (!earlier?.threadId) return null;
  return prisma.cusoEmailThread.findUnique({
    where: { id: earlier.threadId },
    select: { id: true, userId: true, sokoBotId: true, state: true },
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
  reason: string;
  fixedReply?: CusoFixedReplyKind | null;
}

/**
 * Checks an inbound email stored by the Resend webhook and records the
 * outcome on its `CusoEmailMessage` (ADR 0093): DROPPED or REFUSED with a
 * reason, AWAITING_CHOICE in a thread that asks which business, or routed
 * into its Email thread. Never throws: an attempt that fails leaves the row
 * undecided for the next attempt, and the last attempt drops it.
 */
export async function processCusoInboundEmail(
  providerEmailId: string,
  options: { lastAttempt?: boolean } = {},
): Promise<CusoInboundOutcome> {
  const config = cusoEmailConfig(getEnv());
  if (!config) return { outcome: "skipped" };
  const row = await prisma.cusoEmailMessage.findUnique({
    where: { providerEmailId },
    select: { id: true, status: true, threadId: true },
  });
  if (row?.status !== UNDECIDED.status || row.threadId !== UNDECIDED.threadId)
    return { outcome: "skipped" };

  const context = {
    operation: "cuso_email_inbound",
    cusoEmail: { id: row.id, providerEmailId },
  };
  const lastAttempt = options.lastAttempt ?? false;
  try {
    const result = await decide(row.id, providerEmailId, config, lastAttempt);
    const log = createCoreLogger(context);
    log.set({ cusoEmail: { id: row.id, providerEmailId, ...result.log } });
    log.emit();
    return result.outcome;
  } catch (error) {
    const fields = { failure: messageSafeErrorFields(error) };
    if (!lastAttempt) {
      emitCoreWarning(
        context,
        {
          message: "Could not process an inbound Cuso email",
          why: "Reading the email from Resend or recording its outcome failed",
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
    await recordDrop(row.id, { reason: "retry_exhausted" }, {});
    return { outcome: "dropped", reason: "retry_exhausted", fixedReply: null };
  }
}

async function decide(
  messageId: string,
  providerEmailId: string,
  config: CusoEmailConfig,
  lastAttempt: boolean,
): Promise<{ outcome: CusoInboundOutcome; log: Record<string, unknown> }> {
  const email = await getReceivedEmail(providerEmailId);
  let sender = bareAddress(email.from);
  let dkimLog: Record<string, unknown> | undefined;
  const headers = lowercaseKeys(email.headers);
  const threading = {
    inReplyTo: messageIds(headers["in-reply-to"])[0] ?? null,
    references: messageIds(headers.references),
  };
  const resendVerdict = email.authentication;

  const dropped = async (
    drop: Drop,
    fields: Prisma.CusoEmailMessageUpdateManyMutationInput,
  ) => {
    const claimed = await recordDrop(messageId, drop, {
      ...threading,
      ...fields,
    });
    if (!claimed) return { outcome: { outcome: "skipped" } as const, log: {} };
    // Claimed only after the drop is recorded, so a second attempt at the
    // same email cannot take today's reply.
    const fixedReply =
      drop.fixedReply && (await claimFixedReply(drop.fixedReply, sender))
        ? drop.fixedReply
        : null;
    if (fixedReply) {
      await prisma.cusoEmailMessage.update({
        where: { id: messageId },
        data: { status: "REFUSED" },
      });
    }
    return {
      outcome: { outcome: "dropped", reason: drop.reason, fixedReply } as const,
      log: {
        outcome: fixedReply ? "refused" : "dropped",
        reason: drop.reason,
        fixedReply,
        dkim: dkimLog,
        resendVerdict,
      },
    };
  };

  const guard = loopGuardReason({
    from: sender,
    subject: email.subject,
    headers,
    ownAddresses: new Set([config.fromAddress, `cuso@${config.replyDomain}`]),
  });
  if (guard) return dropped({ reason: guard }, {});

  const dkim = await verifySender(email, lastAttempt);
  sender = dkim.from ?? sender;
  const verified = {
    authVerdict: dkim.verdict,
    fromAddress: sender,
  } as const;
  dkimLog = { verdict: dkim.verdict, signingDomains: dkim.signingDomains };

  const user = await prisma.user.findUnique({
    where: { email: sender },
    select: { id: true, emailVerified: true },
  });
  if (!user?.emailVerified) {
    return dropped(
      {
        reason: user ? "unverified_sender" : "unknown_sender",
        fixedReply: dkim.verdict === "PASS" ? "unknown_sender" : null,
      },
      verified,
    );
  }
  const cusoIds = (await listCusosForUser(user.id)).map(
    (cuso) => cuso.sokoBotId,
  );
  if (dkim.verdict === "FAIL") {
    return dropped(
      {
        reason: "dkim_fail",
        fixedReply: cusoIds.length > 0 ? "unverified_mail" : null,
      },
      verified,
    );
  }
  if (cusoIds.length === 0) {
    return dropped(
      { reason: "not_member", fixedReply: "unknown_sender" },
      verified,
    );
  }

  const route = routeThread(
    await findThread(user.id, email, headers, config),
    cusoIds,
  );
  const limited = await inboundRateLimitScope({
    sender,
    sokoBotId: route.sokoBotId,
  });
  if (limited) return dropped({ reason: `rate_limited_${limited}` }, verified);
  if (!newEmailText(email.text)) return dropped({ reason: "empty" }, verified);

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
  return {
    outcome: { outcome: "accepted", threadId, fixedReply: null },
    log: {
      outcome: "accepted",
      threadId,
      threadState: route.state,
      newThread: route.existingThreadId === null,
      dkim: dkimLog,
      resendVerdict,
    },
  };
}

/** Records a drop unless another attempt already recorded this email. */
async function recordDrop(
  messageId: string,
  drop: Drop,
  fields: Prisma.CusoEmailMessageUpdateManyMutationInput,
): Promise<boolean> {
  const { count } = await prisma.cusoEmailMessage.updateMany({
    where: { id: messageId, ...UNDECIDED },
    data: { ...fields, status: "DROPPED", reason: drop.reason },
  });
  return count === 1;
}

/** Leaves the webhook's own background run time to finish first. */
const RETRY_AFTER_MS = 2 * 60_000;
/** ADR 0093's raw MIME retries end here; the last attempt decides. */
const GIVE_UP_AFTER_MS = 24 * 60 * 60_000;
const RETRY_BATCH = 25;

/**
 * Runs inbound emails still undecided after the webhook's attempt again,
 * oldest first; one older than a day gets its last attempt.
 */
export async function retryCusoInboundEmails(input: {
  shouldContinue: () => boolean;
  now?: Date;
}): Promise<Record<CusoInboundOutcome["outcome"], number>> {
  const counts = { skipped: 0, retry: 0, dropped: 0, accepted: 0 };
  if (!cusoEmailConfig(getEnv())) return counts;
  const now = input.now ?? new Date();
  const rows = await prisma.cusoEmailMessage.findMany({
    where: {
      direction: "IN",
      ...UNDECIDED,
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
