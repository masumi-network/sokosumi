import type { Prisma } from "@sokosumi/database";
import type { CusoReplyFailure } from "@sokosumi/email";
import { withoutSokosumiLinks } from "@sokosumi/utils";
import { z } from "zod";

import { replyInInboxThread } from "@/clients/email.client";
import { getEnv, getWebAppBaseUrl } from "@/config/env";
import { cusoEmailConfig } from "@/lib/cuso-email/config";
import { claimEmailReply } from "@/lib/cuso-email/limits";
import prisma from "@/lib/db/prisma";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import { runInEvalWorld } from "@/lib/evals/eval-world-context";

/**
 * Cuso's answer to a member's email, sent back in that email's thread
 * (ADR 0093, SOKD-703). The delivery outbox calls this for a turn's `EMAIL`
 * row once the answer is published in the room; it owns retries.
 */

const emailMentionSchema = z.object({
  source: z.literal("email"),
  email_thread_id: z.uuid(),
  /** The Resend email Cuso's answer replies to (ADR 0094). */
  resend_email_id: z.string().min(1).optional(),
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

/**
 * Sends Cuso's answer as a reply to the member's email in its Resend thread
 * (ADR 0094). Resend threads it and sends it from the inbox; the delivery id
 * is the idempotency key, so the outbox's retries send it once. Throws when
 * Resend refuses or Redis cannot count the thread's replies: the outbox
 * tries again.
 */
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
  if (!cusoEmailConfig(env))
    return { status: "suppressed", reason: "CHANNEL_OFF" };

  const answer = await prisma.chatRoomMessage.findUnique({
    where: { id: input.answerMessageId },
    select: { content: true, metadata: true, deletedAt: true },
  });
  if (!answer || answer.deletedAt)
    return { status: "suppressed", reason: "ANSWER_WITHDRAWN" };

  const mention = input.turn.chatMentionId
    ? await prisma.chatRoomMention.findUnique({
        where: { id: input.turn.chatMentionId },
        select: { message: { select: { metadata: true } } },
      })
    : null;
  const emailId = emailMentionSchema.safeParse(mention?.message.metadata).data
    ?.resend_email_id;
  const thread = await prisma.cusoEmailThread.findUnique({
    where: { id: input.threadId },
    select: { resendInboxId: true, resendThreadId: true },
  });
  // A NO_REPLY row has neither: it started no thread.
  if (!emailId || !thread?.resendInboxId || !thread.resendThreadId)
    return { status: "suppressed", reason: "NO_INBOUND_EMAIL" };

  if (!(await claimEmailReply(input.threadId, input.deliveryId)))
    return { status: "suppressed", reason: "REPLY_CAP" };

  const bot = await prisma.sokoBot.findUnique({
    where: { id: input.turn.sokoBotId },
    select: { projectId: true },
  });
  const appUrl = new URL("/chat", env.CMO_APP_BASE_URL);
  if (bot?.projectId) appUrl.searchParams.set("project", bot.projectId);

  const { renderCusoReplyEmail } = await import("@sokosumi/email");
  const rendered = await renderCusoReplyEmail({
    ...replyBody(answer),
    appUrl: appUrl.toString(),
  });
  const { resendInboxId, resendThreadId } = thread;
  const send = () =>
    replyInInboxThread({
      inboxId: resendInboxId,
      threadId: resendThreadId,
      emailId,
      html: rendered.html,
      text: rendered.text,
      headers: {
        "Auto-Submitted": "auto-replied",
        "X-Auto-Response-Suppress": "OOF, AutoReply",
      },
      idempotencyKey: input.deliveryId,
    });
  // Delivery runs outside the turn, so an eval lane's reply is marked here.
  if (await isEvalWorkspaceNow(prisma, input.turn.workspaceId))
    await runInEvalWorld(input.turn.workspaceId, send);
  else await send();
  return { status: "sent" };
}
