import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";

import {
  downloadMailboxReceivedEmailRaw,
  getInboxThreadMessage,
  getMailboxReceivedEmail,
  replyFromMailbox,
} from "@/clients/email.client";
import {
  conflict,
  notFound,
  serviceUnavailable,
  tooManyRequests,
  unprocessableEntity,
} from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { createCoreLogger, recordCoreWarning } from "@/lib/evlog";
import {
  findReadableMailbox,
  type MailboxCaller,
  resolveMailboxCaller,
} from "@/lib/mailbox/access";
import {
  invalidateMailboxThreadCaches,
  readCachedValue,
  replyTargetCacheKey,
  writeCachedValue,
} from "@/lib/mailbox/cache";
import { MAILBOX_STATE } from "@/lib/mailbox/config";
import {
  mailboxReplyCap,
  waitForMailboxResendSlot,
  withRawDownloadSlot,
} from "@/lib/mailbox/limits";
import {
  abandonedReply,
  parseReplyDraft,
  pendingReplies,
  pendingReply,
  type ReplyDraft,
  recordSentReply,
  replyDraftHash,
  replyDraftKey,
  replyDraftRowId,
  withReplyLock,
} from "@/lib/mailbox/reply-draft";
import { type ReplyTarget, replyTarget } from "@/lib/mailbox/reply-target";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import type { AuthenticationContext } from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";
import { coldRead, isNotFound } from "@/services/mailbox-read.service";

function busy(message: string, retryAfterSeconds = 1) {
  return tooManyRequests(message, { retryAfterSeconds, reportToSentry: false });
}

/** A cold reply needs four calls and a second allows three, so it waits for the next one. */
async function takeReplySlot() {
  if (!(await waitForMailboxResendSlot(2)))
    throw busy("Mailbox replies are busy; try again shortly");
}

const NO_REPLY: ReplyTarget = { recipient: null, from: null };

/** The webhook found that no person wrote this email. */
async function isGuarded(
  db: Pick<typeof prisma, "mailboxEmail">,
  mailboxId: string,
  resendEmailId: string,
): Promise<boolean> {
  const row = await db.mailboxEmail.findFirst({
    where: { mailboxId, resendEmailId, guard: { not: null } },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Who a reply to this email reaches (spec T11), or null when this inbox's
 * thread does not have it. An email we sent, and mail that no person wrote,
 * has no recipient.
 */
export async function readMailboxReplyTarget(
  mailbox: { id: string; address: string; resendInboxId: string },
  threadId: string,
  emailId: string,
): Promise<ReplyTarget | null> {
  // The webhook's verdict, never cached: it can come after the first look.
  if (await isGuarded(prisma, mailbox.id, emailId)) return NO_REPLY;
  const key = replyTargetCacheKey(mailbox.id, threadId, emailId);
  const cached = await readCachedValue<ReplyTarget>(key).catch(() => null);
  if (cached) return cached.value;
  try {
    return await coldRead(mailbox.id, async () => {
      await takeReplySlot();
      // First, so no email outside this inbox and thread is ever read.
      const message = await getInboxThreadMessage({
        inboxId: mailbox.resendInboxId,
        threadId,
        emailId,
      });
      if (message.direction !== "inbound") return NO_REPLY;
      await takeReplySlot();
      const email = await getMailboxReceivedEmail(emailId);
      const rawUrl = email.rawDownloadUrl;
      if (!rawUrl) return NO_REPLY;
      await takeReplySlot();
      const raw = await withRawDownloadSlot(() =>
        downloadMailboxReceivedEmailRaw(rawUrl),
      );
      if (!raw) throw busy("Mailbox replies are busy; try again shortly");
      const target = replyTarget({
        raw,
        provider: {
          from: message.from,
          replyTo: message.reply_to,
          subject: email.subject,
          headers: email.headers,
        },
        ownAddress: mailbox.address,
      });
      await writeCachedValue(key, target).catch(() => {});
      return target;
    });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * The locks are held for this long at most. An unclear answer is asked again
 * under the same key meanwhile, which names the reply if it is out. After it, a
 * request Resend already has may still complete, even once access has ended.
 */
const SEND_BUDGET_MS = 15_000;
const SEND_ATTEMPT_MS = 8_000;
const SEND_PAUSE_MS = 1_000;
/** Three lock waits, the send budget and the writes. */
const LOCK_TIMEOUT = "5s";
const SEND_TRANSACTION = { maxWait: 5_000, timeout: 45_000 };
/** An hour less than Resend remembers a key: later, a repeat would be a second email. */
const REPEAT_MS = 23 * 3_600_000;

/** Resend took nothing: any other failure may hide a sent reply. */
const REFUSED = new Set([400, 401, 403, 404, 422, 429]);

function failureStatus(error: unknown): number | null {
  return typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
    ? error.statusCode
    : null;
}

/** Sends until the outcome is clear or the budget is spent. `unclear`: the reply may be out. */
async function sendUntilClear(
  send: (signal: AbortSignal) => Promise<{ id: string }>,
): Promise<{ id: string } | { refused: unknown } | { unclear: unknown }> {
  const deadline = Date.now() + SEND_BUDGET_MS;
  let unclear: unknown;
  for (;;) {
    try {
      const left = Math.min(SEND_ATTEMPT_MS, deadline - Date.now());
      return await send(AbortSignal.timeout(left));
    } catch (error) {
      // After an unclear attempt, a refusal says nothing about that one.
      if (!unclear && REFUSED.has(failureStatus(error) ?? 0))
        return { refused: error };
      unclear = error;
    }
    await new Promise((resolve) => setTimeout(resolve, SEND_PAUSE_MS));
    const slot = await waitForMailboxResendSlot(2).catch(() => false);
    if (!slot || deadline - Date.now() < SEND_PAUSE_MS) return { unclear };
  }
}

export interface MailboxReplyInput {
  caller: MailboxCaller;
  mailbox: { id: string; resendInboxId: string };
  /** The request's own contexts: the caller is decided again before the send. */
  auth: AuthenticationContext;
  workspace: WorkspaceContext | null;
  threadId: string;
  emailId: string;
  /** From `readMailboxReplyTarget`, and what the sender saw. */
  recipient: string;
  text: string;
  draftId: string;
  /** The unconfirmed reply the person chose to send past. */
  unresolvedReplyId?: string;
}

/**
 * Sends one reply, once per draft. Redis must answer: the lock and the caps
 * fail closed. A draft whose outcome is unknown stops that person's next reply
 * in the thread until a repeat settles it or another one they chose to send
 * past it is out.
 */
export async function sendMailboxReply(
  input: MailboxReplyInput,
): Promise<{ emailId: string }> {
  const draft: ReplyDraft = {
    mailboxId: input.mailbox.id,
    userId: input.caller.userId,
    draftId: input.draftId,
  };
  try {
    const run = await withReplyLock(draft, () => sendLocked(input, draft));
    if (!run) throw busy("Another reply of yours is still being sent");
    return run.result;
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    const status = failureStatus(error);
    // Ids and the error class only (spec T16).
    recordCoreWarning(
      { operation: "mailbox_reply", mailboxId: draft.mailboxId },
      {
        message: "A Mailbox reply was not confirmed",
        why: "Resend, Redis or Postgres failed or timed out",
        fix: "None needed: repeating the same draft is safe. For status 401 or 403, check the Resend key's permissions.",
      },
      { failure: messageSafeErrorFields(error), status },
    );
    if (status === 429) throw busy("Resend is busy; try again shortly");
    if (status === 404) throw notFound("Not Found");
    throw serviceUnavailable("The reply was not confirmed; try again", {
      retryAfterSeconds: 5,
      reportToSentry: false,
    });
  }
}

function unresolved(replyId: string) {
  return conflict("An earlier reply may already be out", {
    kind: CORE_API_ERROR_KINDS.MAILBOX_REPLY_UNRESOLVED,
    extensions: { unresolvedReplyId: replyId },
  });
}

function isForeignKeyFailure(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "P2003";
}

async function sendLocked(
  input: MailboxReplyInput,
  draft: ReplyDraft,
): Promise<{ emailId: string }> {
  const { mailbox, caller, threadId, emailId, text } = input;
  const id = replyDraftRowId(draft);
  const hash = replyDraftHash(id, input);
  const bound = await prisma.mailboxEmail.findUnique({
    where: { id },
    select: { resendEmailId: true, receivedAt: true },
  });
  if (bound) {
    const known = parseReplyDraft(bound.resendEmailId);
    if (known.hash !== hash || known.state === "abandoned")
      throw conflict("This draft may already be out with another text", {
        kind: CORE_API_ERROR_KINDS.MAILBOX_DRAFT_CHANGED,
      });
    if (known.sentEmailId) return { emailId: known.sentEmailId };
    if (Date.now() - bound.receivedAt.getTime() > REPEAT_MS)
      throw unresolved(id);
  }
  const others = (
    await pendingReplies(prisma, {
      mailboxId: mailbox.id,
      resendThreadId: threadId,
      sentByUserId: caller.userId,
    })
  ).filter((reply) => reply.id !== id);
  const [newest] = others;
  // A repeat may follow older unknown replies, which it was sent past, but no newer one.
  if (
    newest &&
    newest.id !== input.unresolvedReplyId &&
    (!bound || newest.receivedAt > bound.receivedAt)
  )
    throw unresolved(newest.id);
  const chosen = others.findIndex(
    (reply) => reply.id === input.unresolvedReplyId,
  );
  const sentPast = chosen < 0 ? [] : others.slice(chosen);

  const cap = await mailboxReplyCap(draft);
  if (cap) {
    recordCoreWarning(
      { operation: "mailbox_reply", mailboxId: mailbox.id },
      {
        message: "A Mailbox reply was over its cap",
        why: "The hourly reply cap is full",
        fix: "None needed: the cap frees up within the hour.",
      },
      { limit: cap },
    );
    throw busy("Too many replies this hour; try again later", 3_600);
  }
  await takeReplySlot();

  const row = {
    id,
    mailboxId: mailbox.id,
    resendThreadId: threadId,
    resendEmailId: pendingReply(hash),
    sentByUserId: caller.userId,
  };
  if (!bound)
    try {
      // Committed before the send, so nothing after it can lose the draft.
      await prisma.mailboxEmail.create({
        data: {
          ...row,
          direction: "outbound",
          senderCheck: "unchecked",
          receivedAt: new Date(),
        },
        select: { id: true },
      });
    } catch (error) {
      // The person's account is gone.
      if (isForeignKeyFailure(error)) throw notFound("Not Found");
      throw error;
    }

  /** Only a reply that is out ends the warning about those before it. */
  const settle = async (tx: Prisma.TransactionClient, emailId: string) => {
    await recordSentReply(tx, row, { id: emailId, receivedAt: new Date() });
    for (const reply of sentPast)
      await tx.mailboxEmail.updateMany({
        where: { id: reply.id, resendEmailId: reply.resendEmailId },
        data: { resendEmailId: abandonedReply(reply.resendEmailId) },
      });
  };

  let mayBeOut = false;
  let sentId: string | null = null;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
      // Held until Resend answers or the budget ends: a disconnect, a removal,
      // a level change and an exit wait that long, or come first and are seen
      // below. The order is that of every roster write.
      await tx.$executeRaw`SELECT "id" FROM ${sharedTable("user")} WHERE "id" = ${caller.userId} FOR KEY SHARE`;
      await tx.$executeRaw`
        SELECT "id" FROM ${sharedTable("member")}
        WHERE "userId" = ${caller.userId} AND "organizationId" = ${caller.organizationId}
        FOR SHARE`;
      await tx.$executeRaw`SELECT "id" FROM ${sharedTable("mailbox")} WHERE "id" = ${mailbox.id}::uuid FOR SHARE`;
      const now = await resolveMailboxCaller(input.auth, input.workspace, tx);
      const current = now && findReadableMailbox(now, mailbox.id);
      if (
        current?.access !== "reply" ||
        current.resendInboxId !== mailbox.resendInboxId
      )
        throw notFound("Not Found");
      if (await isGuarded(tx, mailbox.id, emailId))
        throw unprocessableEntity("This email cannot be replied to from here");
      mayBeOut = true;
      const outcome = await sendUntilClear((signal) =>
        replyFromMailbox({
          inboxId: mailbox.resendInboxId,
          threadId,
          emailId,
          text,
          idempotencyKey: replyDraftKey(draft),
          signal,
        }),
      );
      if ("refused" in outcome) {
        mayBeOut = false;
        throw outcome.refused;
      }
      if ("unclear" in outcome) throw outcome.unclear;
      sentId = outcome.id;
      await settle(tx, sentId);
    }, SEND_TRANSACTION);
  } catch (error) {
    if (sentId) {
      // Resend took it and only our transaction failed: record it on its own,
      // unless a close has deleted the Mailbox's rows since the lock was lost.
      await prisma.$transaction(async (tx) => {
        const live = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM ${sharedTable("mailbox")}
          WHERE "id" = ${mailbox.id}::uuid AND "state" = ${MAILBOX_STATE.ACTIVE}
          FOR SHARE`;
        if (live.length > 0) await settle(tx, sentId as string);
      });
    } else {
      // An earlier attempt may be out: only this one's own row may go.
      if (!bound && !mayBeOut)
        await prisma.mailboxEmail
          .deleteMany({ where: { id, resendEmailId: row.resendEmailId } })
          .catch(() => {});
      throw error;
    }
  }
  if (!sentId) throw new Error("A sent reply has an id");

  await invalidateMailboxThreadCaches(mailbox.id, threadId).catch(() => {});
  createCoreLogger({
    operation: "mailbox_reply",
    mailboxId: mailbox.id,
    workspaceId: caller.workspaceId,
    actorUserId: caller.userId,
    emailId: sentId,
  }).emit();
  return { emailId: sentId };
}
