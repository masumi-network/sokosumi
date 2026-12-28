import type { Prisma } from "@sokosumi/database";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import {
  downloadReceivedEmailRaw,
  getReceivedEmail,
  type InboxThreadEmail,
  listInboxThreadEmails,
  type ReceivedEmail,
} from "@/clients/email.client";
import { parseAddress } from "@/lib/contacts/capture-provider";
import { newEmailText } from "@/lib/cuso-email/body";
import { businessChoices, pickBusiness } from "@/lib/cuso-email/choice";
import type { CusoEmailConfig } from "@/lib/cuso-email/config";
import {
  type AlignedDkimResult,
  verifyAlignedDkim,
} from "@/lib/cuso-email/dkim";
import {
  CusoEmailRetryLater,
  cusoEmailFailure,
} from "@/lib/cuso-email/failure";
import { type LoopGuardReason, loopGuardReason } from "@/lib/cuso-email/guards";
import {
  type CusoEmailLabel,
  labelThread,
  unlabelThread,
} from "@/lib/cuso-email/labels";
import {
  type CusoFixedReplyKind,
  claimChoiceQuestion,
  claimFixedReply,
  inboundRateLimitScope,
} from "@/lib/cuso-email/limits";
import prisma from "@/lib/db/prisma";
import { recordCoreError, recordCoreWarning, tryUseLogger } from "@/lib/evlog";
import { getErrorStatusCode } from "@/lib/external-service-errors";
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

/** One `inbox.email.received` event for Cuso's inbox (ADR 0094). */
export interface CusoInboundEvent {
  inboxId: string;
  /** Resend's thread id. */
  threadId: string;
  emailId: string;
  /** Resend's last retry: the event is more than a day old. */
  lastAttempt: boolean;
}

/** How the webhook answers: 5xx for `retry`, 200 for the rest. */
export type CusoInboundResult = "done" | "retry" | "gave_up";

type Outcome =
  | { outcome: "posted"; threadId: string; chatMessageId: string }
  | { outcome: "held"; threadId: string }
  | { outcome: "chose"; threadId: string; posted: number }
  | {
      outcome: "dropped";
      labels: CusoEmailLabel[];
      fixedReply: CusoFixedReplyKind | null;
    };

const GUARD_LABEL: Record<LoopGuardReason, CusoEmailLabel> = {
  auto_reply: "dropped-auto-reply",
  bulk: "dropped-bulk",
  automated_sender: "dropped-automated-sender",
  own_address: "dropped-own-address",
};

interface Drop {
  label: CusoEmailLabel;
  /** The fixed reply it earns when today's slot is free. */
  fixedReply?: CusoFixedReplyKind | null;
  sender: string;
}

interface Checked {
  sender: string;
  userId: string;
  cusos: CusoListItem[];
  dkim: AlignedDkimResult["verdict"];
}

const THREAD_SELECT = {
  id: true,
  userId: true,
  sokoBotId: true,
  state: true,
  choiceEmailId: true,
  user: { select: { email: true } },
} as const satisfies Prisma.CusoEmailThreadSelect;

type ThreadRow = Prisma.CusoEmailThreadGetPayload<{
  select: typeof THREAD_SELECT;
}>;

/**
 * Handles one email to Cuso inside the webhook request (ADR 0094): checks
 * it, routes it to its Email thread, posts it to Cuso's room or holds it for
 * the business choice, and marks every other outcome as a label on the
 * Resend thread. `retry` for a temporary failure, which Resend retries;
 * `gave_up` for any other failure or the last attempt's, labelled `gave-up`.
 */
export async function handleCusoInboundEmail(
  event: CusoInboundEvent,
  config: CusoEmailConfig,
): Promise<CusoInboundResult> {
  const context = {
    operation: "cuso_email_inbound",
    cusoEmail: { emailId: event.emailId, resendThreadId: event.threadId },
  };
  try {
    const outcome = await processEmail(event, config);
    tryUseLogger()?.set({ cusoEmail: { ...context.cusoEmail, ...outcome } });
    return "done";
  } catch (error) {
    const fields = { failure: messageSafeErrorFields(error) };
    const failure = cusoEmailFailure(error);
    if (failure === "gone") {
      recordCoreWarning(
        context,
        {
          message: "An email to Cuso is no longer in Resend",
          why: "Resend answered 404 for the email or its thread",
          fix: "None needed: there is nothing left to answer.",
        },
        fields,
      );
      return "done";
    }
    if (failure === "retry" && !event.lastAttempt) {
      recordCoreWarning(
        context,
        {
          message: "Could not handle an email to Cuso yet",
          why: "Resend, Redis or Postgres did not answer, or posting to Cuso's room failed",
          fix: "None needed: Resend retries the webhook for about a day.",
        },
        fields,
      );
      return "retry";
    }
    recordCoreError(
      context,
      {
        message: "Gave up on an email to Cuso",
        why:
          failure === "retry"
            ? "Resend's last retry failed too"
            : "Handling it failed in a way a retry cannot fix",
        fix: "Find the thread labelled gave-up in Cuso's Resend inbox, fix the cause, then replay the event from Resend's webhook page.",
      },
      fields,
    );
    await labelThread(event.inboxId, event.threadId, ["gave-up"]).catch(
      (labelError: unknown) =>
        recordCoreWarning(
          context,
          {
            message: "Could not label an email to Cuso gave-up",
            why: "Resend refused the label",
            fix: "The error log still names the email.",
          },
          { failure: messageSafeErrorFields(labelError) },
        ),
    );
    return "gave_up";
  }
}

async function processEmail(
  event: CusoInboundEvent,
  config: CusoEmailConfig,
): Promise<Outcome> {
  const email = await getReceivedEmail(event.emailId);
  let row = await findThread(event);
  const checked = await checkEmail(email, config, event.lastAttempt);
  if ("label" in checked) {
    // Only the thread's member gets answers: a colleague's reply-all to it
    // is marked, never refused (ADR 0094).
    const otherSender =
      row !== null &&
      !checked.label.startsWith("dropped-") &&
      checked.sender !== row.user.email;
    return dropEmail(
      event,
      otherSender ? { label: "other-sender", sender: checked.sender } : checked,
    );
  }

  if (!row && header(email, "in-reply-to"))
    row = await threadOfAnsweredAsk(event);
  if (row && row.userId !== checked.userId)
    return dropEmail(event, { label: "other-sender", sender: checked.sender });

  const cusoIds = checked.cusos.map((cuso) => cuso.sokoBotId);
  const routedCuso =
    row?.state === "ROUTED" && row.sokoBotId && cusoIds.includes(row.sokoBotId)
      ? row.sokoBotId
      : null;
  const [onlyCuso, ...otherCusos] = cusoIds;
  const route =
    row?.state === "NEEDS_CHOICE"
      ? { state: "NEEDS_CHOICE" as const, sokoBotId: null }
      : routedCuso
        ? { state: "ROUTED" as const, sokoBotId: routedCuso }
        : onlyCuso && otherCusos.length === 0
          ? { state: "ROUTED" as const, sokoBotId: onlyCuso }
          : { state: "NEEDS_CHOICE" as const, sokoBotId: null };

  const limited = await inboundRateLimitScope({
    sender: checked.sender,
    sokoBotId: route.sokoBotId,
    emailId: event.emailId,
  });
  if (limited) {
    tryUseLogger()?.set({ cusoEmail: { rateLimitBudget: limited } });
    return dropEmail(event, { label: "rate-limited", sender: checked.sender });
  }

  const answersQuestion = row?.state === "NEEDS_CHOICE";
  if (!row) {
    row = await createThread(event, checked.userId, route);
  } else if (
    row.state === "ROUTED" &&
    row.sokoBotId !== route.sokoBotId &&
    row.choiceEmailId !== event.emailId
  ) {
    // The member no longer works with the thread's Cuso: route it again.
    await prisma.cusoEmailThread.updateMany({
      where: { id: row.id, state: "ROUTED", sokoBotId: row.sokoBotId },
      data: { ...route, choiceEmailId: null },
    });
    row = await requireThread(row.id);
  }
  // A row another email of a new thread made first may be someone else's.
  if (row.userId !== checked.userId)
    return dropEmail(event, { label: "other-sender", sender: checked.sender });

  if (row.state === "ROUTED") {
    if (row.choiceEmailId === event.emailId) {
      // A retry of the answer: the first attempt may have stopped before
      // the label came off.
      await unlabelThread(event.inboxId, event.threadId, "needs-choice");
      return {
        outcome: "chose",
        threadId: row.id,
        posted: await postHeldEmails(event, config, row),
      };
    }
    return postEmail(row.id, email);
  }
  if (answersQuestion)
    return chooseBusiness(event, config, row, email, checked);
  return holdEmail(event, row, email, checked, { firstQuestion: true });
}

/**
 * The checks of ADR 0093 that need no thread: loop guards, aligned DKIM, a
 * verified user, a member of a business with a Cuso, and new text.
 */
async function checkEmail(
  email: ReceivedEmail,
  config: CusoEmailConfig,
  lastAttempt: boolean,
): Promise<Drop | Checked> {
  const headers = lowercaseKeys(email.headers);
  const guard = (from: string) =>
    loopGuardReason({
      from,
      subject: email.subject,
      headers,
      ownAddress: config.fromAddress,
    });

  const headerFrom = addressOf(email.from);
  const unverifiedGuard = guard(headerFrom);
  if (unverifiedGuard)
    return { label: GUARD_LABEL[unverifiedGuard], sender: headerFrom };

  const dkim = await verifySender(email, lastAttempt);
  const sender = dkim.from ?? headerFrom;
  tryUseLogger()?.set({
    cusoEmail: {
      dkim: { verdict: dkim.verdict, signingDomains: dkim.signingDomains },
      resendVerdict: email.authentication,
    },
  });
  // Resend's `from` and the signed From header can differ.
  const verifiedGuard = sender === headerFrom ? null : guard(sender);
  if (verifiedGuard) return { label: GUARD_LABEL[verifiedGuard], sender };

  // Better Auth stores emails lowercased; `sender` is lowercased too.
  const user = await prisma.user.findUnique({
    where: { email: sender },
    select: { id: true, emailVerified: true },
  });
  if (!user?.emailVerified)
    return {
      label: user ? "email-not-verified" : "unknown-sender",
      fixedReply: dkim.verdict === "PASS" ? "unknown_sender" : null,
      sender,
    };
  const cusos = await listCusosForUser(user.id);
  if (dkim.verdict === "FAIL")
    return {
      label: "dkim-fail",
      fixedReply: cusos.length > 0 ? "unverified_mail" : null,
      sender,
    };
  if (cusos.length === 0)
    return { label: "no-cuso", fixedReply: "no_cuso", sender };
  if (!newEmailText(email.text, email.html))
    return { label: "dropped-empty", sender };
  return { sender, userId: user.id, cusos, dkim: dkim.verdict };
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
    throw new CusoEmailRetryLater("Resend returned no raw MIME yet");
  }
  let raw: Buffer;
  try {
    raw = await downloadReceivedEmailRaw(email.rawDownloadUrl);
  } catch (error) {
    if (lastAttempt) return unverified;
    throw new CusoEmailRetryLater("The raw MIME download failed", {
      cause: error,
    });
  }
  return verifyAlignedDkim(raw);
}

/**
 * Labels the thread with the email's outcome and sends the fixed reply it
 * earned, when today's is still free; a taken one adds `reply-capped`.
 */
async function dropEmail(
  event: CusoInboundEvent,
  drop: Drop,
): Promise<Outcome> {
  const claimed = drop.fixedReply
    ? await claimFixedReply(drop.fixedReply, drop.sender, event.emailId)
    : null;
  const labels: CusoEmailLabel[] =
    claimed === false ? [drop.label, "reply-capped"] : [drop.label];
  await labelThread(event.inboxId, event.threadId, labels);
  const fixedReply = claimed && drop.fixedReply ? drop.fixedReply : null;
  if (fixedReply)
    await sendRefusal({ kind: fixedReply }, inbound(event, drop.sender));
  return { outcome: "dropped", labels, fixedReply };
}

/**
 * A refusal is a courtesy that silence may replace: Resend refusing it is
 * logged, not retried. Resend not answering is retried like any call.
 */
async function sendRefusal(
  reply: CusoFixedReply,
  to: CusoFixedReplyInbound,
): Promise<void> {
  try {
    await sendCusoFixedReply(reply, to);
  } catch (error) {
    if (cusoEmailFailure(error) !== "give_up") throw error;
    recordCoreWarning(
      {
        operation: "cuso_email_fixed_reply",
        cusoEmail: { emailId: to.emailId, fixedReply: reply.kind },
      },
      {
        message: "Resend refused a fixed reply to an email to Cuso",
        why: "Resend rejected the reply request",
        fix: "None needed: the sender gets no reply this time, and silence is the safe side.",
      },
      {
        failure: messageSafeErrorFields(error),
        statusCode: getErrorStatusCode(error),
      },
    );
  }
}

function inbound(
  event: CusoInboundEvent,
  fromAddress: string,
): CusoFixedReplyInbound {
  return {
    inboxId: event.inboxId,
    threadId: event.threadId,
    emailId: event.emailId,
    fromAddress,
  };
}

function findThread(event: CusoInboundEvent): Promise<ThreadRow | null> {
  return prisma.cusoEmailThread.findUnique({
    where: {
      resendInboxId_resendThreadId: {
        resendInboxId: event.inboxId,
        resendThreadId: event.threadId,
      },
    },
    select: THREAD_SELECT,
  });
}

async function requireThread(id: string): Promise<ThreadRow> {
  return prisma.cusoEmailThread.findUniqueOrThrow({
    where: { id },
    select: THREAD_SELECT,
  });
}

/**
 * The ask this email answers, when the thread is new to Core: the send
 * result of an ask names no thread, so the member's first reply tells Core
 * (ADR 0094). Lists the thread once and fills in that row's thread.
 */
async function threadOfAnsweredAsk(
  event: CusoInboundEvent,
): Promise<ThreadRow | null> {
  const emails = await listInboxThreadEmails(event.inboxId, event.threadId);
  const ask = await prisma.cusoEmailThread.findFirst({
    where: {
      resendInboxId: event.inboxId,
      askEmailId: { in: emails.map((email) => email.id) },
    },
    select: { id: true },
  });
  if (!ask) return null;
  try {
    await prisma.cusoEmailThread.updateMany({
      where: { id: ask.id, resendThreadId: null },
      data: { resendThreadId: event.threadId },
    });
  } catch (error) {
    // Another email of the thread made a row for it first.
    if (!isPrismaUniqueViolation(error)) throw error;
  }
  return findThread(event);
}

/** A new thread's row. A race with another email of it reads that one's. */
async function createThread(
  event: CusoInboundEvent,
  userId: string,
  route: Pick<ThreadRow, "state" | "sokoBotId">,
): Promise<ThreadRow> {
  try {
    return await prisma.cusoEmailThread.create({
      data: {
        resendInboxId: event.inboxId,
        resendThreadId: event.threadId,
        userId,
        ...route,
      },
      select: THREAD_SELECT,
    });
  } catch (error) {
    if (!isPrismaUniqueViolation(error)) throw error;
    const row = await findThread(event);
    if (!row) throw error;
    return row;
  }
}

async function postEmail(
  threadId: string,
  email: ReceivedEmail,
): Promise<Outcome> {
  const posted = await postToRoom(threadId, email);
  if (!posted) return { outcome: "held", threadId };
  return { outcome: "posted", threadId, chatMessageId: posted.chatMessageId };
}

/** ADR 0094: a failed post is temporary; the room message is idempotent. */
async function postToRoom(threadId: string, email: ReceivedEmail) {
  try {
    return await postCusoInboundEmail(threadId, email);
  } catch (error) {
    throw new CusoEmailRetryLater("Posting to Cuso's room failed", {
      cause: error,
    });
  }
}

/**
 * Holds an email while its thread asks "Which business?" (ADR 0093 decision
 * 4): Resend keeps it, and the question goes as a reply to it, at most three
 * times a thread. If an answer routed the thread meanwhile, it posts itself.
 */
async function holdEmail(
  event: CusoInboundEvent,
  row: ThreadRow,
  email: ReceivedEmail,
  checked: Checked,
  options: { firstQuestion: boolean },
): Promise<Outcome> {
  if (options.firstQuestion)
    await labelThread(event.inboxId, event.threadId, ["needs-choice"]);
  if (await claimChoiceQuestion(row.id, event.emailId)) {
    try {
      await sendCusoFixedReply(
        { kind: "choose_business", userId: row.userId },
        inbound(event, checked.sender),
      );
    } catch (error) {
      if (cusoEmailFailure(error) === "give_up") throw error;
      throw new CusoEmailRetryLater("The business question was not sent", {
        cause: error,
      });
    }
  }
  const now = await requireThread(row.id);
  if (now.state === "ROUTED" && now.choiceEmailId !== event.emailId)
    return postEmail(now.id, email);
  return { outcome: "held", threadId: row.id };
}

/**
 * An email in a thread that asks which business. One that names a business
 * routes the thread to that Cuso and posts the emails it held, oldest first;
 * it is never posted itself: it only chose. Any other is held too, as it may
 * be a real message, and the question goes again.
 */
async function chooseBusiness(
  event: CusoInboundEvent,
  config: CusoEmailConfig,
  row: ThreadRow,
  email: ReceivedEmail,
  checked: Checked,
): Promise<Outcome> {
  const picked = pickBusiness(
    newEmailText(email.text, email.html),
    businessChoices(checked.cusos),
  );
  if (!picked)
    return holdEmail(event, row, email, checked, { firstQuestion: false });
  // An answer comes after a question. The thread's first email, retried
  // after its question failed, may name a business but is a message.
  const emails = await listInboxThreadEmails(event.inboxId, event.threadId);
  const received = emails.find((item) => item.id === event.emailId);
  const asked = emails.some(
    (item) =>
      item.direction === "outbound" &&
      received !== undefined &&
      item.receivedAt < received.receivedAt,
  );
  if (!asked)
    return holdEmail(event, row, email, checked, { firstQuestion: true });
  const { count } = await prisma.cusoEmailThread.updateMany({
    where: { id: row.id, state: "NEEDS_CHOICE" },
    data: {
      state: "ROUTED",
      sokoBotId: picked.sokoBotId,
      choiceEmailId: event.emailId,
    },
  });
  // Another answer routed the thread first: this one is a plain email now.
  if (count === 0) return postEmail(row.id, email);
  await unlabelThread(event.inboxId, event.threadId, "needs-choice");
  return {
    outcome: "chose",
    threadId: row.id,
    posted: await postHeldEmails(
      event,
      config,
      await requireThread(row.id),
      emails,
    ),
  };
}

/**
 * Posts the thread's other inbound emails that pass the checks again and
 * were never posted, oldest first, without labels or replies. Posting is idempotent, so a retry of the
 * choosing email runs the same list again.
 */
async function postHeldEmails(
  event: CusoInboundEvent,
  config: CusoEmailConfig,
  row: ThreadRow,
  listed?: InboxThreadEmail[],
): Promise<number> {
  if (!row.sokoBotId) return 0;
  const emails = (
    listed ?? (await listInboxThreadEmails(event.inboxId, event.threadId))
  )
    .filter(
      (email) =>
        email.direction === "inbound" && email.id !== row.choiceEmailId,
    )
    .map((email) => email.id);
  // Any room: a thread routed again after its Cuso left keeps the emails
  // that Cuso already answered where they are.
  const posted = new Set(
    (
      await prisma.chatRoomMessage.findMany({
        where: {
          senderUserId: row.userId,
          clientMessageId: { in: emails.map((id) => `email:${id}`) },
        },
        select: { clientMessageId: true },
      })
    ).map((message) => message.clientMessageId),
  );
  let count = 0;
  for (const emailId of emails) {
    if (posted.has(`email:${emailId}`)) continue;
    let email: ReceivedEmail;
    try {
      email = await getReceivedEmail(emailId);
    } catch (error) {
      if (cusoEmailFailure(error) === "gone") continue;
      throw error;
    }
    const checked = await checkEmail(email, config, event.lastAttempt);
    if (
      "label" in checked ||
      checked.userId !== row.userId ||
      !checked.cusos.some((cuso) => cuso.sokoBotId === row.sokoBotId) ||
      (await inboundRateLimitScope({
        sender: checked.sender,
        sokoBotId: row.sokoBotId,
        emailId,
      }))
    )
      continue;
    if (await postToRoom(row.id, email)) count += 1;
  }
  return count;
}

function lowercaseKeys(
  headers: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
}

function header(email: ReceivedEmail, name: string): string | undefined {
  return lowercaseKeys(email.headers)[name]?.trim() || undefined;
}

/** The bare, lowercased address of a header value such as `Name <a@b.c>`. */
function addressOf(value: string): string {
  return parseAddress(value, "invitation")?.email ?? value.trim().toLowerCase();
}
