import type { Prisma } from "@sokosumi/database";
import type { CusoReplyFailure } from "@sokosumi/email";
import { withoutSokosumiLinks } from "@sokosumi/utils";
import { z } from "zod";

import { sendEmail } from "@/clients/email.client";
import { getEnv, getWebAppBaseUrl } from "@/config/env";
import { cusoEmailConfig } from "@/lib/cuso-email/config";
import { replyAddress } from "@/lib/cuso-email/reply-token";
import prisma from "@/lib/db/prisma";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import { runInEvalWorld } from "@/lib/evals/eval-world-context";

/**
 * Cuso's answer to a member's email, sent back in that email's thread
 * (ADR 0093, SOKD-703). The delivery outbox calls this for a turn's `EMAIL`
 * row once the answer is published in the room; it owns retries.
 */

/** A thread gets at most this many replies an hour, so no loop runs away. */
export const CUSO_EMAIL_REPLIES_PER_HOUR = 10;
const HOUR_MS = 3_600_000;
/** Enough of the chain for any client to thread; RFC 5322 lets us trim it. */
const REFERENCES_KEPT = 20;

const emailMentionSchema = z.object({
  source: z.literal("email"),
  email_thread_id: z.uuid(),
});

/**
 * The Email thread a turn answers: a chat turn whose mention message came in
 * by email. Null for every other turn.
 */
export async function cusoEmailThreadForTurn(
  db: Pick<Prisma.TransactionClient, "chatRoomMention">,
  turn: { source: string; chatMentionId: string | null },
): Promise<string | null> {
  if (turn.source !== "CHAT" || !turn.chatMentionId) return null;
  const mention = await db.chatRoomMention.findUnique({
    where: { id: turn.chatMentionId },
    select: { message: { select: { metadata: true } } },
  });
  const parsed = emailMentionSchema.safeParse(mention?.message.metadata);
  return parsed.success ? parsed.data.email_thread_id : null;
}

export type CusoEmailReplySuppressReason =
  | "CHANNEL_OFF"
  | "ANSWER_WITHDRAWN"
  | "NO_INBOUND_EMAIL"
  | "REPLY_CAP";

export type CusoEmailReplyOutcome =
  | { status: "sent" }
  | { status: "suppressed"; reason: CusoEmailReplySuppressReason };

const failureSchema = z.object({
  mention_failed: z.literal(true),
  mention_failure: z.object({ kind: z.string() }).nullish(),
});

/**
 * What the email says: Cuso's answer without links into Sokosumi, or, for a
 * reply that did not finish, the words CMO's chat shows for it.
 */
const FAILURE_BY_KIND: Readonly<Record<string, CusoReplyFailure>> = {
  turn_cancelled: "cancelled",
  ai_budget_exceeded: "usageLimit",
};

function replyBody(message: { content: string; metadata: unknown }) {
  const failure = failureSchema.safeParse(message.metadata);
  if (failure.success) {
    const kind = failure.data.mention_failure?.kind ?? "";
    return { failure: FAILURE_BY_KIND[kind] ?? "failed" };
  }
  return { answer: withoutSokosumiLinks(message.content, getWebAppBaseUrl()) };
}

export async function sendCusoEmailReply(input: {
  deliveryId: string;
  threadId: string;
  /** Cuso's published answer in the room. */
  answerMessageId: string;
  turn: {
    workspaceId: string;
    sokoBotId: string;
    chatMentionId: string | null;
  };
}): Promise<CusoEmailReplyOutcome> {
  const env = getEnv();
  const config = cusoEmailConfig(env);
  if (!config) return { status: "suppressed", reason: "CHANNEL_OFF" };
  // Written only after Resend accepted it: this answer already went out.
  const sent = await prisma.cusoEmailMessage.findFirst({
    where: {
      threadId: input.threadId,
      direction: "OUT",
      chatMessageId: input.answerMessageId,
    },
    select: { id: true },
  });
  if (sent) return { status: "sent" };

  const answer = await prisma.chatRoomMessage.findUnique({
    where: { id: input.answerMessageId },
    select: { content: true, metadata: true, deletedAt: true },
  });
  if (!answer || answer.deletedAt)
    return { status: "suppressed", reason: "ANSWER_WITHDRAWN" };

  const mention = input.turn.chatMentionId
    ? await prisma.chatRoomMention.findUnique({
        where: { id: input.turn.chatMentionId },
        select: { messageId: true },
      })
    : null;
  const inbound = mention
    ? await prisma.cusoEmailMessage.findFirst({
        where: {
          threadId: input.threadId,
          direction: "IN",
          chatMessageId: mention.messageId,
        },
        select: { messageIdHeader: true, references: true, fromAddress: true },
      })
    : null;
  const thread = await prisma.cusoEmailThread.findUnique({
    where: { id: input.threadId },
    select: { subject: true },
  });
  if (!inbound || !thread)
    return { status: "suppressed", reason: "NO_INBOUND_EMAIL" };

  const repliesThisHour = await prisma.cusoEmailMessage.count({
    where: {
      threadId: input.threadId,
      direction: "OUT",
      createdAt: { gte: new Date(Date.now() - HOUR_MS) },
    },
  });
  if (repliesThisHour >= CUSO_EMAIL_REPLIES_PER_HOUR)
    return { status: "suppressed", reason: "REPLY_CAP" };

  const bot = await prisma.sokoBot.findUnique({
    where: { id: input.turn.sokoBotId },
    select: { projectId: true },
  });
  const appUrl = new URL("/chat", env.CMO_APP_BASE_URL);
  if (bot?.projectId) appUrl.searchParams.set("project", bot.projectId);

  const inReplyTo = inbound.messageIdHeader;
  const chain = [
    ...new Set([...inbound.references, ...(inReplyTo ? [inReplyTo] : [])]),
  ];
  // Trimmed in the middle: clients thread on the first (the thread's root)
  // and the last ids.
  const references =
    chain.length > REFERENCES_KEPT
      ? [...chain.slice(0, 1), ...chain.slice(1 - REFERENCES_KEPT)]
      : chain;
  const { renderCusoReplyEmail } = await import("@sokosumi/email");
  const rendered = await renderCusoReplyEmail({
    ...replyBody(answer),
    appUrl: appUrl.toString(),
    threadSubject: thread.subject,
  });

  const send = () =>
    sendEmail({
      // The sender and Reply-To are the one place the sokosumi.com domain
      // shows until the address moves to cmo.xyz (SOKD-719); both come from env.
      from: `Cuso <${config.fromAddress}>`,
      to: inbound.fromAddress,
      replyTo: replyAddress(input.threadId, {
        domain: config.replyDomain,
        secret: config.replySecret,
      }),
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      headers: {
        ...(inReplyTo ? { "In-Reply-To": inReplyTo } : {}),
        ...(references.length ? { References: references.join(" ") } : {}),
        "Auto-Submitted": "auto-replied",
        "X-Auto-Response-Suppress": "OOF, AutoReply",
      },
      tag: "cuso_email_reply",
      idempotencyKey: input.deliveryId,
    });
  // Delivery runs outside the turn, so an eval lane's reply is marked here.
  const { id } = (await isEvalWorkspaceNow(prisma, input.turn.workspaceId))
    ? await runInEvalWorld(input.turn.workspaceId, send)
    : await send();

  await prisma.cusoEmailMessage.upsert({
    where: { providerEmailId: id },
    create: {
      threadId: input.threadId,
      direction: "OUT",
      providerEmailId: id,
      // Resend replaces any Message-ID Core sets with its own, which the send
      // response does not return. Replies find their thread by the signed
      // Reply-To, or by the member's own ids in References.
      messageIdHeader: null,
      inReplyTo,
      references,
      fromAddress: config.fromAddress,
      chatMessageId: input.answerMessageId,
      status: "SENT",
    },
    update: {},
  });
  return { status: "sent" };
}
