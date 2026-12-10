import { CMO_REPORT_MESSAGE_PREFIX } from "@/helpers/cmo-report-card";
import { networkStamp } from "@/helpers/preprod-control";
import prisma from "@/lib/db/prisma";
import { dispatchChatRoomMention } from "@/services/chat-room-coworker-dispatch.service";
import type { EvalLaneRecord } from "./eval-lanes.service";

/** The reports a case's setup seeds in Cuso's room, as he would have posted them. */
export const EVAL_SEEDED_REPORT_PREFIX = `${CMO_REPORT_MESSAGE_PREFIX}eval:`;

/**
 * Starts a Cuso case the way a person asks him in CMO: a message in his
 * shared room from the lane's owner (Robin) or a member (Alex) that mentions
 * him, dispatched as the message route dispatches it. Core then frames the
 * turn as in production, the asker's label and packet included, which a turn
 * started directly as the lane owner never shows.
 */
export async function startCusoRoomMention(
  lane: EvalLaneRecord,
  input: {
    asker: "owner" | "member";
    content: string;
    /** The case result's own key, so a rerun finds its message again. */
    clientMessageId: string;
    /**
     * Tag the message as the inbound pipeline tags an email. No email row
     * backs it, so Cuso's answer is never sent as mail (ADR 0093).
     */
    viaEmail?: boolean;
  },
): Promise<string> {
  const { sharedRoomId: roomId } = await prisma.sokoBot.findUniqueOrThrow({
    where: { id: lane.cusoBotId },
    select: { sharedRoomId: true },
  });
  if (!roomId) throw new Error("The lane's Cuso has no shared room");
  const select = {
    mentionsAsSource: {
      where: { sokoBotId: lane.cusoBotId },
      select: { id: true },
    },
  };
  let message = await prisma.chatRoomMessage.findUnique({
    where: {
      roomId_clientMessageId: {
        roomId,
        clientMessageId: input.clientMessageId,
      },
    },
    select,
  });
  if (!message) {
    // The mention carries the room's last messages: an earlier case's
    // exchange there, his reports of it included, is not this one's. What
    // the setup seeded stays.
    await prisma.chatRoomMessage.updateMany({
      where: {
        roomId,
        deletedAt: null,
        OR: [
          { clientMessageId: null },
          {
            NOT: {
              clientMessageId: { startsWith: EVAL_SEEDED_REPORT_PREFIX },
            },
          },
        ],
      },
      data: { deletedAt: new Date() },
    });
    message = await prisma.chatRoomMessage.create({
      data: {
        roomId,
        senderUserId:
          input.asker === "owner" ? lane.userId : lane.world.alexUserId,
        content: input.content,
        clientMessageId: input.clientMessageId,
        ...(input.viaEmail ? { metadata: { source: "email" } } : {}),
        mentionsAsSource: {
          create: [
            {
              ...(await networkStamp("mainnet", prisma)),
              coworkerId: null,
              sokoBotId: lane.cusoBotId,
            },
          ],
        },
      },
      select,
    });
  }
  const mentionId = message.mentionsAsSource[0]?.id;
  if (!mentionId) throw new Error("The room message does not mention Cuso");

  const startedTurn = async () =>
    (
      await prisma.sokoBotTurn.findUnique({
        where: { chatMentionId: mentionId },
        select: { id: true },
      })
    )?.id;
  const rerun = await startedTurn();
  if (rerun) return rerun;
  await dispatchChatRoomMention(mentionId);
  const turnId = await startedTurn();
  if (turnId) return turnId;
  const mention = await prisma.chatRoomMention.findUnique({
    where: { id: mentionId },
    select: { error: true },
  });
  throw new Error(
    `Cuso did not take the room mention: ${mention?.error ?? "no turn started"}`,
  );
}
