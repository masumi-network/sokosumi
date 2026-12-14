import type { SendEmailInput } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { readString } from "@/helpers/notification-email-link";
import { cusoEmailConfig } from "@/lib/cuso-email/config";
import prisma from "@/lib/db/prisma";
import {
  CUSO_BOT_WHERE,
  cmoBusinessNameFromUrl,
} from "@/services/cmo-cuso.service";

/**
 * A chat email from a Cuso's shared room is CMO's: Cuso's look, his chat in
 * the CMO app, and nothing that names or links Sokosumi (apps/cmo/AGENTS.md).
 * Any other room keeps Sokosumi's email.
 *
 * Talking to Cuso works by replying. The email comes from Cuso's own address,
 * so a reply lands in his inbox and goes through the inbound path of ADR 0093
 * and ADR 0094 like any email to him: a member with one Cuso reaches his
 * room, one with several is asked which business once. It is a plain send,
 * not an Inbox draft, because the notification email is scheduled and taken
 * back when the reader gets to the app first, and a draft can be neither.
 */
export interface CusoRoom {
  /** The Cuso's chat in the CMO app. */
  appUrl: string;
  business: string;
  /** The message the row is about is Cuso's own. */
  byCuso: boolean;
  /**
   * The sender: Cuso's own address while his email channel is on, else
   * CMO.XYZ's name on Core's sending address. Never Sokosumi's name.
   */
  from: string;
  /** A reply reaches Cuso: the email comes from his address. */
  replies: boolean;
}

/** What a chat row from a Cuso's room gives its email. */
export interface CusoRoomEmailInput {
  messageParams: Record<string, unknown>;
  recipientEmail: string;
  recipientName: null | string;
  tag: string;
  unreadCount: null | number;
}

/** The sender's name while Cuso's own address is off. */
const CMO_SENDER_NAME = "CMO.XYZ";

/** The Cuso whose shared room this is, or null for any other room. */
export async function cusoRoomOf(
  roomId: string,
  messageId: null | string,
): Promise<CusoRoom | null> {
  const bot = await prisma.sokoBot.findFirst({
    where: { ...CUSO_BOT_WHERE, sharedRoomId: roomId },
    select: { id: true, project: { select: { id: true, websiteUrl: true } } },
  });
  if (!bot?.project) return null;
  const message = messageId
    ? await prisma.chatRoomMessage.findFirst({
        where: { id: messageId, roomId },
        select: { senderSokoBotId: true },
      })
    : null;
  const env = getEnv();
  const cusoAddress = cusoEmailConfig(env)?.fromAddress;
  const appUrl = new URL("/chat", env.CMO_APP_BASE_URL);
  appUrl.searchParams.set("project", bot.project.id);
  return {
    appUrl: appUrl.toString(),
    business: cmoBusinessNameFromUrl(bot.project.websiteUrl ?? ""),
    byCuso: message?.senderSokoBotId === bot.id,
    from: cusoAddress
      ? `Cuso <${cusoAddress}>`
      : `${CMO_SENDER_NAME} <${env.RESEND_FROM_EMAIL}>`,
    replies: cusoAddress !== undefined,
  };
}

/** The email for a chat row from a Cuso's room, built off the row's params. */
export async function buildCusoRoomChatEmail(
  room: CusoRoom,
  input: CusoRoomEmailInput,
  locale = "en",
): Promise<SendEmailInput> {
  const { renderCusoChatEmail } = await import("@sokosumi/email");
  const preview = readString(input.messageParams, "messagePreview");
  const authorName = readString(input.messageParams, "authorName");
  const rendered = await renderCusoChatEmail({
    appUrl: room.appUrl,
    business: room.business,
    // A preview held back for an unresolved mention still names its author;
    // only a lost or deliberately unquoted message has neither.
    latest:
      preview || authorName
        ? { authorName, byCuso: room.byCuso, preview }
        : null,
    locale,
    recipientName: input.recipientName,
    replies: room.replies,
    unreadCount: input.unreadCount,
  });
  return {
    to: input.recipientEmail,
    tag: input.tag,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    from: room.from,
    ...(room.replies
      ? {
          // As on Cuso's asks: out-of-office replies stay out of his inbox.
          headers: {
            "Auto-Submitted": "auto-generated",
            "X-Auto-Response-Suppress": "OOF, AutoReply",
          },
        }
      : {}),
  };
}
