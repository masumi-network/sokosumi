import type { CusoFixedReplyEmailProps } from "@sokosumi/email";

import { sendEmail } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { businessChoices, businessLabel } from "@/lib/cuso-email/choice";
import { cusoEmailConfig } from "@/lib/cuso-email/config";
import type { CusoFixedReplyKind } from "@/lib/cuso-email/limits";
import { replyAddress } from "@/lib/cuso-email/reply-token";
import prisma from "@/lib/db/prisma";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { listCusosForUser } from "@/services/cmo-cuso.service";
import { mayHireCusoEmail } from "@/services/cmo-hiring.service";

/**
 * The emails Core writes itself, with no turn of Cuso's (ADR 0093, SOKD-704):
 * "which business is this about?" (decision 4), and the refusals of
 * decisions 5 and 7. Each answers one inbound email, once.
 */
export type CusoFixedReply =
  | { kind: CusoFixedReplyKind }
  | { kind: "choose_business"; threadId: string };

/** The inbound email a fixed reply answers. */
export interface CusoFixedReplyInbound {
  /** Its `CusoEmailMessage` row: the reply's Message-ID and idempotency key. */
  id: string;
  fromAddress: string;
  subject: string;
  messageIdHeader: string | null;
  references: string[];
}

/** A thread asks which business at most this often, so a stuck answer stops. */
export const CUSO_EMAIL_CHOICE_QUESTIONS = 3;
const REFERENCES_KEPT = 20;

/**
 * What the email says and the thread its answer should come back to, or null
 * when the thread has asked enough or the member has no Cuso left to list.
 */
async function prepareReply(
  reply: CusoFixedReply,
  inbound: CusoFixedReplyInbound,
  base: { appUrl: string; threadSubject: string },
): Promise<{
  props: CusoFixedReplyEmailProps;
  threadId: string | null;
} | null> {
  switch (reply.kind) {
    case "unknown_sender":
      return { props: { ...base, kind: "unknownSender" }, threadId: null };
    case "unverified_mail":
      return { props: { ...base, kind: "unverifiedMail" }, threadId: null };
    case "no_cuso":
      return {
        props: {
          ...base,
          kind: (await mayHireCusoEmail(inbound.fromAddress))
            ? "noCuso"
            : "inviteOnly",
        },
        threadId: null,
      };
    case "choose_business": {
      const asked = await prisma.cusoEmailMessage.count({
        where: { threadId: reply.threadId, direction: "OUT" },
      });
      if (asked >= CUSO_EMAIL_CHOICE_QUESTIONS) return null;
      const thread = await prisma.cusoEmailThread.findUnique({
        where: { id: reply.threadId },
        select: { userId: true },
      });
      const cusos = thread ? await listCusosForUser(thread.userId) : [];
      if (cusos.length === 0) return null;
      return {
        props: {
          ...base,
          kind: "chooseBusiness",
          businesses: businessChoices(cusos).map(businessLabel),
        },
        threadId: reply.threadId,
      };
    }
  }
}

/**
 * Sends a fixed reply to an inbound email from Cuso's address, threaded under
 * it and marked as an auto-reply. The question carries the thread's signed
 * Reply-To, so the answer comes back to the thread; a refusal has none.
 * "sent" also when an earlier attempt sent it; "suppressed" while the channel
 * is off or a thread has asked enough. Throws when Resend refuses, before
 * anything is written, so a caller may try again.
 */
export async function sendCusoFixedReply(
  reply: CusoFixedReply,
  inbound: CusoFixedReplyInbound,
): Promise<"sent" | "suppressed"> {
  const env = getEnv();
  const config = cusoEmailConfig(env);
  if (!config) return "suppressed";
  const messageIdHeader = `<cuso-fixed.${inbound.id}@${config.replyDomain}>`;
  const earlier = await prisma.cusoEmailMessage.findFirst({
    where: { direction: "OUT", messageIdHeader },
    select: { id: true },
  });
  if (earlier) return "sent";

  const prepared = await prepareReply(reply, inbound, {
    appUrl: new URL("/", env.CMO_APP_BASE_URL).toString(),
    threadSubject: inbound.subject,
  });
  if (!prepared) return "suppressed";
  const { renderCusoFixedReplyEmail } = await import("@sokosumi/email");
  const rendered = await renderCusoFixedReplyEmail(prepared.props);

  const inReplyTo = inbound.messageIdHeader;
  const references = [
    ...new Set([...inbound.references, ...(inReplyTo ? [inReplyTo] : [])]),
  ].slice(-REFERENCES_KEPT);
  const { id } = await sendEmail({
    // From env: `cuso@sandbox.cmo.xyz` for now, `cuso@cmo.xyz` later (SOKD-719).
    from: `Cuso <${config.fromAddress}>`,
    to: inbound.fromAddress,
    ...(prepared.threadId
      ? {
          replyTo: replyAddress(prepared.threadId, {
            domain: config.replyDomain,
            secret: config.replySecret,
          }),
        }
      : {}),
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    headers: {
      "Message-ID": messageIdHeader,
      ...(inReplyTo ? { "In-Reply-To": inReplyTo } : {}),
      ...(references.length ? { References: references.join(" ") } : {}),
      "Auto-Submitted": "auto-replied",
      "X-Auto-Response-Suppress": "OOF, AutoReply",
    },
    tag: "cuso_email_fixed_reply",
    idempotencyKey: `cuso-fixed-reply:${inbound.id}`,
  });

  await prisma.cusoEmailMessage.upsert({
    where: { providerEmailId: id },
    create: {
      threadId: prepared.threadId,
      direction: "OUT",
      providerEmailId: id,
      messageIdHeader,
      inReplyTo,
      references,
      fromAddress: config.fromAddress,
      status: "SENT",
    },
    update: {},
  });
  return "sent";
}

/** Leaves the inbound attempt that made the thread its own time to ask. */
const ASK_AFTER_MS = 2 * 60_000;
/** Older threads stay unasked: the member has likely written again. */
const GIVE_UP_AFTER_MS = 24 * 60 * 60_000;
const ASK_BATCH = 25;

/**
 * Asks "which business?" in threads whose question never went out (Resend
 * refused it when the thread began). The inbound retry cron runs it.
 */
export async function askPendingBusinessChoices(input: {
  shouldContinue: () => boolean;
  now?: Date;
}): Promise<{ asked: number; failed: number }> {
  const counts = { asked: 0, failed: 0 };
  if (!cusoEmailConfig(getEnv())) return counts;
  const now = (input.now ?? new Date()).getTime();
  const threads = await prisma.cusoEmailThread.findMany({
    where: {
      state: "NEEDS_CHOICE",
      createdAt: {
        lt: new Date(now - ASK_AFTER_MS),
        gte: new Date(now - GIVE_UP_AFTER_MS),
      },
      messages: { none: { direction: "OUT" } },
    },
    select: {
      id: true,
      subject: true,
      messages: {
        where: { direction: "IN", status: "AWAITING_CHOICE" },
        select: {
          id: true,
          fromAddress: true,
          messageIdHeader: true,
          references: true,
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 1,
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: ASK_BATCH,
  });
  for (const thread of threads) {
    const [first] = thread.messages;
    if (!first) continue;
    if (!input.shouldContinue()) break;
    try {
      await sendCusoFixedReply(
        { kind: "choose_business", threadId: thread.id },
        { ...first, subject: thread.subject },
      );
      counts.asked += 1;
    } catch (error) {
      counts.failed += 1;
      emitCoreWarning(
        {
          operation: "cuso_email_choice_question",
          cusoEmail: { threadId: thread.id },
        },
        {
          message: "Could not ask which business an email is about",
          why: "Resend refused the question or Core could not record it",
          fix: "The cuso-email-inbound cron asks again for a day.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
  }
  return counts;
}
