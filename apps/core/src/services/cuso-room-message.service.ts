import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { waitUntil } from "@vercel/functions";
import { publishChatRoomMessageRealtime } from "@/helpers/chat-room-message-realtime";
import { networkStamp } from "@/helpers/preprod-control";
import prisma from "@/lib/db/prisma";
import { runAsBackgroundWork } from "@/lib/evlog";
import { chatRoomMessageInclude } from "@/routes/v1/chats/rooms/helpers";
import { dispatchChatRoomMention } from "@/services/chat-room-coworker-dispatch.service";
import {
  CmoConflictError,
  CmoNotFoundError,
} from "@/services/cmo-cuso.service";

/**
 * Where a member message to Cuso came from when it was not typed in the app:
 * `cmo_cli` for verified first-party human CLI OAuth sessions, `mcp` for
 * external MCP agents and agent tokens, `email` for a verified member's email
 * (ADR 0093).
 */
export type CusoMemberMessageSource = "mcp" | "cmo_cli" | "email";

export async function cusoSharedRoomId(sokoBotId: string): Promise<string> {
  const bot = await prisma.sokoBot.findUnique({
    where: { id: sokoBotId },
    select: { sharedRoomId: true },
  });
  if (!bot?.sharedRoomId) {
    throw new CmoNotFoundError("Cuso chat room is not available yet.");
  }
  return bot.sharedRoomId;
}

/**
 * Posts a member message that mentions Cuso into his shared chat room, with
 * its source in the metadata, and dispatches Cuso's mention turn in the
 * background. A repeated `clientMessageId` returns the first message and
 * starts no second turn.
 */
export async function postCusoMemberMessage(input: {
  sokoBotId: string;
  userId: string;
  content: string;
  source: CusoMemberMessageSource;
  clientMessageId?: string | undefined;
  /** More provenance for the metadata, such as `email_thread_id`. */
  metadata?: Record<string, string>;
  /** A top-level message in Cuso's room this one replies under. */
  parentMessageId?: string | null;
}): Promise<{
  messageId: string;
  mentionId: string | null;
  roomId: string;
  createdAt: string;
  deduplicated: boolean;
}> {
  const roomId = await cusoSharedRoomId(input.sokoBotId);
  const trimmedClientId = input.clientMessageId?.trim() || null;

  const findExistingMentionId = async (
    client: Pick<typeof prisma, "chatRoomMention">,
    messageId: string,
  ): Promise<string | null> => {
    const existingMention = await client.chatRoomMention.findFirst({
      where: { messageId, sokoBotId: input.sokoBotId },
      select: { id: true },
    });
    return existingMention?.id ?? null;
  };

  const persistMessage = async () =>
    prisma.$transaction(async (tx) => {
      if (trimmedClientId) {
        const existing = await tx.chatRoomMessage.findUnique({
          where: {
            roomId_clientMessageId: {
              roomId,
              clientMessageId: trimmedClientId,
            },
          },
          include: chatRoomMessageInclude,
        });
        if (existing) {
          if (existing.senderUserId !== input.userId) {
            throw new CmoConflictError(
              "clientMessageId was already used by another sender in this room.",
            );
          }
          const existingMentionId = await findExistingMentionId(
            tx,
            existing.id,
          );
          return {
            message: existing,
            mentionIds: [] as string[],
            waitMentionId: existingMentionId,
            deduplicated: true,
          };
        }
      }

      const stamp = await networkStamp("mainnet", tx);
      const message = await tx.chatRoomMessage.create({
        data: {
          roomId,
          senderUserId: input.userId,
          content: input.content,
          ...(input.parentMessageId
            ? { parentMessageId: input.parentMessageId }
            : {}),
          ...(trimmedClientId ? { clientMessageId: trimmedClientId } : {}),
          metadata: {
            ...input.metadata,
            source: input.source,
            ...(trimmedClientId ? { client_message_id: trimmedClientId } : {}),
          },
          mentionsAsSource: {
            create: [
              {
                ...stamp,
                coworkerId: null,
                sokoBotId: input.sokoBotId,
              },
            ],
          },
        },
        include: chatRoomMessageInclude,
      });

      await tx.chatRoom.update({
        where: { id: roomId },
        data: { updatedAt: new Date() },
      });

      const mentionIds = message.mentionsAsSource.map((mention) => mention.id);
      return {
        message,
        mentionIds,
        waitMentionId: mentionIds[0] ?? null,
        deduplicated: false,
      };
    });

  let created: Awaited<ReturnType<typeof persistMessage>>;
  try {
    created = await persistMessage();
  } catch (error) {
    if (!trimmedClientId || !isPrismaUniqueViolation(error)) {
      throw error;
    }
    const existing = await prisma.chatRoomMessage.findUnique({
      where: {
        roomId_clientMessageId: {
          roomId,
          clientMessageId: trimmedClientId,
        },
      },
      include: chatRoomMessageInclude,
    });
    if (!existing || existing.senderUserId !== input.userId) {
      throw error;
    }
    const existingMentionId = await findExistingMentionId(prisma, existing.id);
    created = {
      message: existing,
      mentionIds: [],
      waitMentionId: existingMentionId,
      deduplicated: true,
    };
  }

  if (!created.deduplicated) {
    for (const mentionId of created.mentionIds) {
      waitUntil(runAsBackgroundWork(() => dispatchChatRoomMention(mentionId)));
    }
    await publishChatRoomMessageRealtime(created.message, "create").catch(
      () => undefined,
    );
  }

  return {
    messageId: created.message.id,
    mentionId: created.waitMentionId,
    roomId,
    createdAt: created.message.createdAt.toISOString(),
    deduplicated: created.deduplicated,
  };
}
