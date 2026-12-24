import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";

import {
  getInboxThreadMessage,
  getMailboxReceivedEmail,
  isEmailRefusal,
  isMailboxResendFailure,
  type MailboxReplyOutcome,
  MailboxResendError,
  type Patience,
  readMailboxRawEmail,
  reserveMailboxReply,
} from "@/clients/mailbox-resend.client";
import { getEnv } from "@/config/env";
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
import { filesRefused, type MailboxFile } from "@/lib/mailbox/attachments";
import {
  invalidateMailboxThreadCaches,
  readCachedValue,
  replyTargetCacheKey,
  writeCachedValue,
} from "@/lib/mailbox/cache";
import { MAILBOX_STATE } from "@/lib/mailbox/config";
import { mailboxComposeCap, mailboxReplyCap } from "@/lib/mailbox/limits";
import {
  recipientInvalid,
  requireDomainsTakeMail,
  requireRecipients,
} from "@/lib/mailbox/recipients";
import {
  abandonedReply,
  answersByOthers,
  answersKeyOf,
  type MailboxEmailKind,
  parseReplyDraft,
  pendingReplies,
  pendingReply,
  type ReplyDraft,
  recordSentReply,
  replyDraftFiles,
  replyDraftHash,
  replyDraftKey,
  replyDraftRowId,
  withReplyLock,
} from "@/lib/mailbox/reply-draft";
import {
  NO_REPLY,
  type ReplyTarget,
  replyTarget,
} from "@/lib/mailbox/reply-target";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { type AuthenticationContext, isPersonSession } from "@/middleware/auth";
import { isActiveUser } from "@/middleware/auth-active-user";
import type { WorkspaceContext } from "@/middleware/workspace";
import { requireComposeNotPaused } from "@/services/mailbox-delivery.service";
import { coldReadOrNull } from "@/services/mailbox-read.service";

function busy(message: string, retryAfterSeconds = 1) {
  return tooManyRequests(message, { retryAfterSeconds, reportToSentry: false });
}

/** A cold reply needs four calls and a second allows three, so it waits for the next one. */
export const REPLY: Patience = { waitSeconds: 2 };
const REPLIES_BUSY = "Mailbox replies are busy; try again shortly";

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
  return coldReadOrNull(
    mailbox.id,
    async () => {
      // First, so no email outside this inbox and thread is ever read.
      const message = await getInboxThreadMessage(
        { inboxId: mailbox.resendInboxId, threadId, emailId },
        REPLY,
      );
      if (message.direction !== "inbound") return NO_REPLY;
      const email = await getMailboxReceivedEmail(emailId, REPLY);
      if (!email.rawDownloadUrl) return NO_REPLY;
      const target = await readMailboxRawEmail(
        email.rawDownloadUrl,
        REPLY,
        (raw) =>
          replyTarget({
            raw,
            provider: {
              from: message.from,
              replyTo: message.reply_to,
              subject: email.subject,
              headers: email.headers,
            },
            ownAddress: mailbox.address,
            cusoAddress: getEnv().CUSO_EMAIL_FROM,
          }),
      );
      await writeCachedValue(key, target).catch(() => {});
      return target;
    },
    REPLIES_BUSY,
  );
}

/**
 * The locks are held for this long at most. An unclear answer is asked again
 * under the same key meanwhile, which names the reply if it is out. After it, a
 * request Resend already has may still complete, even once access has ended.
 */
const SEND_BUDGET_MS = 15_000;
/** Three lock waits, the send budget and the writes. */
const LOCK_TIMEOUT = "5s";
const SEND_TRANSACTION = { maxWait: 5_000, timeout: 45_000 };
/** An hour less than Resend remembers a key: later, a repeat would be a second email. */
export const REPEAT_MS = 23 * 3_600_000;

export interface MailboxSendInput {
  caller: MailboxCaller;
  mailbox: { id: string; address: string; resendInboxId: string };
  /** The request's own contexts: the caller is decided again before the send. */
  auth: AuthenticationContext;
  workspace: WorkspaceContext | null;
  text: string;
  files?: MailboxFile[];
  draftId: string;
  /** The unconfirmed reply or new email the person chose to send past. */
  unresolvedReplyId?: string;
}

export interface MailboxReplyInput extends MailboxSendInput {
  threadId: string;
  emailId: string;
  /** Everyone the person saw the reply would reach. */
  expectedRecipients: string[];
  /** Everyone else it goes to: from "Reply all", or added by the person. */
  cc?: string[];
  bcc?: string[];
  /** The emails and unlisted replies the person was shown; unset by an older page. */
  shownIds?: string[];
  /** The answers the person was warned about and sends past. */
  answersKey?: string;
}

function takesNoReply() {
  return unprocessableEntity("This email cannot be replied to from here", {
    kind: CORE_API_ERROR_KINDS.MAILBOX_EMAIL_TAKES_NO_REPLY,
  });
}

/**
 * Decides again, uncached, that the caller replies from this Mailbox and inbox.
 * The request's own session may come from a cookie minutes after it was
 * revoked (ADR 0069), so its row must still be there.
 */
export async function requireReplyAccess(
  { auth, workspace, mailbox }: Omit<MailboxSendInput, "text">,
  db: Pick<Prisma.TransactionClient, "$queryRaw" | "session">,
): Promise<void> {
  const session =
    isPersonSession(auth) && auth.sessionId
      ? await db.session.findFirst({
          where: {
            id: auth.sessionId,
            userId: auth.userId,
            impersonatedBy: null,
            expiresAt: { gt: new Date() },
          },
          select: { user: { select: { banned: true, banExpires: true } } },
        })
      : null;
  if (!isActiveUser(session?.user)) throw notFound("Not Found");
  const now = await resolveMailboxCaller(auth, workspace, db);
  const current = now && findReadableMailbox(now, mailbox.id);
  if (
    current?.access !== "reply" ||
    current.resendInboxId !== mailbox.resendInboxId
  )
    throw notFound("Not Found");
}

/** Who the reply answers, if it is exactly who the person saw (spec T11). */
async function requireSeenRecipient(
  input: MailboxReplyInput,
): Promise<ReplyTarget & { recipient: string }> {
  const target = await readMailboxReplyTarget(
    input.mailbox,
    input.threadId,
    input.emailId,
  );
  // The read can wait on Resend: whoever lost access meanwhile learns nothing.
  await requireReplyAccess(input, prisma);
  if (!target) throw notFound("Not Found");
  const { recipient } = target;
  if (!recipient) throw takesNoReply();
  if (
    input.expectedRecipients.length !== 1 ||
    input.expectedRecipients[0] !== recipient
  )
    throw conflict("The reply would reach someone else than shown", {
      kind: CORE_API_ERROR_KINDS.MAILBOX_RECIPIENTS_CHANGED,
      extensions: { recipients: [recipient] },
    });
  return { ...target, recipient };
}

/** Stops a second answer to the thread, unless the person was shown the first (spec, Replies). */
async function requireNoUnseenAnswer(
  tx: Prisma.TransactionClient,
  input: MailboxReplyInput,
): Promise<void> {
  const { mailbox, caller, threadId, emailId, shownIds } = input;
  if (!shownIds) return;
  const answers = await answersByOthers(
    tx,
    { mailboxId: mailbox.id, resendThreadId: threadId },
    { emailId, userId: caller.userId },
  );
  const shown = new Set(shownIds);
  const unseen = answers.filter(
    ({ id, resendEmailId }) => !shown.has(id) && !shown.has(resendEmailId),
  );
  if (unseen.length === 0) return;
  const answersKey = answersKeyOf(unseen);
  if (answersKey !== input.answersKey)
    throw conflict("Someone else answered this thread", {
      kind: CORE_API_ERROR_KINDS.MAILBOX_THREAD_ANSWERED,
      extensions: { answersKey },
    });
}

/** Those who are not on the email the reply answers: they count and pause like a new email's. */
function addedTo(target: ReplyTarget, addresses: string[]): string[] {
  const known = new Set(
    [target.recipient, target.from, ...target.replyAll, ...target.leftOff].map(
      (address) => address?.toLowerCase(),
    ),
  );
  return addresses.filter((address) => !known.has(address.toLowerCase()));
}

/** Sends one reply, and only to who the person saw. */
export async function sendMailboxReply(
  input: MailboxReplyInput,
): Promise<{ emailId: string }> {
  const { threadId, emailId, text, mailbox, files = [] } = input;
  const target = await requireSeenRecipient(input);
  const { recipient } = target;
  const { cc, bcc } = requireRecipients({
    to: [recipient],
    cc: input.cc,
    bcc: input.bcc,
  });
  const copies = [...cc, ...bcc];
  const added = addedTo(target, copies);
  const requireAddedAllowed = async (
    db: Parameters<typeof requireComposeNotPaused>[0],
  ) => {
    if (added.length > 0) await requireComposeNotPaused(db, mailbox.id, added);
  };
  return sendOnce(input, {
    operation: "mailbox_reply",
    noun: "reply",
    threadId,
    content: [
      threadId,
      emailId,
      recipient,
      text,
      // Only when there are any: a draft from before them still repeats.
      ...(copies.length > 0 ? [JSON.stringify([cc, bcc])] : []),
      ...replyDraftFiles(files),
    ],
    repeatMs: REPEAT_MS,
    cap: async (draft) => {
      const name = await mailboxReplyCap(draft);
      if (name) return { name, retryAfterSeconds: 3_600 };
      return added.length > 0
        ? mailboxComposeCap({ ...draft, recipients: added.length })
        : null;
    },
    prepare: async (idempotencyKey) => {
      await requireAddedAllowed(prisma);
      await requireDomainsTakeMail(added);
      const send = await reserveMailboxReply(REPLY);
      return {
        send: async (budgetMs) => {
          const outcome = await send(
            {
              inboxId: mailbox.resendInboxId,
              threadId,
              emailId,
              ...(cc.length > 0 && { cc }),
              ...(bcc.length > 0 && { bcc }),
              text,
              ...(files.length > 0 && { attachments: files }),
              idempotencyKey,
            },
            budgetMs,
          );
          if (!("refused" in outcome) || !isEmailRefusal(outcome.refused))
            return outcome;
          if (files.length > 0) return { refused: filesRefused() };
          // Core checked everything else, so it is one of the addresses.
          return copies.length > 0 ? { refused: recipientInvalid() } : outcome;
        },
      };
    },
    recheck: async (tx) => {
      if (await isGuarded(tx, mailbox.id, emailId)) throw takesNoReply();
      await requireNoUnseenAnswer(tx, input);
      await requireAddedAllowed(tx);
    },
  });
}

/** What a reply, a new email and a forward do differently. */
export interface MailboxSend {
  operation: string;
  noun: string;
  /** Set on its rows; unset, it counts as an answer to the thread. */
  kind?: MailboxEmailKind;
  /** The `resendThreadId` of its rows; an unknown one stops the next one there. */
  threadId: string;
  /** What the draft says and to whom: a repeat must say the same. */
  content: string[];
  /** How long a repeat is safe; unset, always. */
  repeatMs?: number;
  cap: (
    draft: ReplyDraft,
  ) => Promise<{ name: string; retryAfterSeconds: number } | null>;
  /**
   * Everything that waits for the Resend window, before the row and the locks.
   * `resendDraftId` is the one an earlier attempt of the same draft kept.
   */
  prepare: (
    idempotencyKey: string,
    resendDraftId?: string,
  ) => Promise<{
    resendDraftId?: string;
    send: (
      budgetMs: number,
    ) => Promise<MailboxReplyOutcome | { refused: Error }>;
    /** Nothing went out and nothing will: cleans up. */
    discard?: () => Promise<void>;
  }>;
  /** A last look under the locks; throws to send nothing. */
  recheck?: (tx: Prisma.TransactionClient) => Promise<void>;
}

/**
 * Sends one email, once per draft. Redis must answer: the lock and the caps
 * fail closed. A draft whose outcome is unknown stops that person's next one
 * in the thread until a repeat settles it or another one they chose to send
 * past it is out.
 */
export async function sendOnce(
  input: Omit<MailboxSendInput, "text">,
  email: MailboxSend,
): Promise<{ emailId: string }> {
  const draft: ReplyDraft = {
    mailboxId: input.mailbox.id,
    userId: input.caller.userId,
    draftId: input.draftId,
  };
  try {
    const run = await withReplyLock(draft, () =>
      sendLocked(input, email, draft),
    );
    if (!run) throw busy("Another email of yours is still being sent");
    return run.result;
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    if (isMailboxResendFailure(error, "busy")) throw busy(REPLIES_BUSY);
    const status =
      error instanceof MailboxResendError ? error.statusCode : null;
    // Ids and the error class only (spec T16).
    recordCoreWarning(
      { operation: email.operation, mailboxId: draft.mailboxId },
      {
        message: `A Mailbox ${email.noun} was not confirmed`,
        why: "Resend, Redis or Postgres failed or timed out",
        fix: "None needed: repeating the same draft is safe. For status 401 or 403, check the Resend key's permissions.",
      },
      { failure: messageSafeErrorFields(error), status },
    );
    if (isMailboxResendFailure(error, "throttled"))
      throw busy("Resend is busy; try again shortly");
    if (isMailboxResendFailure(error, "gone")) throw notFound("Not Found");
    throw serviceUnavailable(`The ${email.noun} was not confirmed; try again`, {
      retryAfterSeconds: 5,
      reportToSentry: false,
    });
  }
}

function unresolved(replyId: string, kind?: string | null) {
  return conflict("An earlier email may already be out", {
    kind: CORE_API_ERROR_KINDS.MAILBOX_REPLY_UNRESOLVED,
    extensions: {
      unresolvedReplyId: replyId,
      ...(kind && { unresolvedKind: kind }),
    },
  });
}

function isForeignKeyFailure(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "P2003";
}

async function sendLocked(
  input: Omit<MailboxSendInput, "text">,
  email: MailboxSend,
  draft: ReplyDraft,
): Promise<{ emailId: string }> {
  const { mailbox, caller } = input;
  const { operation, noun, threadId } = email;
  const id = replyDraftRowId(draft);
  const hash = replyDraftHash(id, email.content);
  let resendDraftId: string | undefined;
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
    if (
      email.repeatMs &&
      Date.now() - bound.receivedAt.getTime() > email.repeatMs
    )
      throw unresolved(id, email.kind);
    resendDraftId = known.resendDraftId;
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
    throw unresolved(newest.id, newest.kind);
  const chosen = others.findIndex(
    (reply) => reply.id === input.unresolvedReplyId,
  );
  // A forward is no answer: a reply it goes past must still warn the others.
  const sentPast = (chosen < 0 ? [] : others.slice(chosen)).filter(
    (reply) => !email.kind || reply.kind === email.kind,
  );

  const requireCap = async () => {
    const cap = await email.cap(draft);
    if (!cap) return;
    recordCoreWarning(
      { operation, mailboxId: mailbox.id },
      {
        message: `A Mailbox ${noun} was over its cap`,
        why: "The cap is full",
        fix: "None needed: the cap frees up by itself.",
      },
      { limit: cap.name },
    );
    throw busy("Too many emails; try again later", cap.retryAfterSeconds);
  };
  await requireCap();
  // Before the row and the locks: neither waits for the window.
  const prepared = await email.prepare(replyDraftKey(draft), resendDraftId);

  const row = {
    id,
    mailboxId: mailbox.id,
    resendThreadId: threadId,
    resendEmailId: pendingReply(hash, prepared.resendDraftId),
    sentByUserId: caller.userId,
    kind: email.kind ?? null,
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
      await prepared.discard?.().catch(() => {});
      // The person's account is gone.
      if (isForeignKeyFailure(error)) throw notFound("Not Found");
      throw error;
    }

  /** Only an email that is out ends the warning about those it was sent past. */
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
      await requireReplyAccess(input, tx);
      // The locks may have waited into the next hour, or Redis gone away.
      await requireCap();
      // Last, so nothing it looks for can begin while the cap is read.
      await email.recheck?.(tx);
      mayBeOut = true;
      const outcome = await prepared.send(SEND_BUDGET_MS);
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
      if (!bound && !mayBeOut) {
        await prisma.mailboxEmail
          .deleteMany({ where: { id, resendEmailId: row.resendEmailId } })
          .catch(() => {});
        await prepared.discard?.().catch(() => {});
      }
      throw error;
    }
  }
  if (!sentId) throw new Error("A sent email has an id");

  await invalidateMailboxThreadCaches(mailbox.id, threadId).catch(() => {});
  createCoreLogger({
    operation,
    mailboxId: mailbox.id,
    workspaceId: caller.workspaceId,
    actorUserId: caller.userId,
    emailId: sentId,
  }).emit();
  return { emailId: sentId };
}
