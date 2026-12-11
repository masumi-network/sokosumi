import { waitUntil } from "@vercel/functions";

import { publishChatRoomMessageRealtime } from "@/helpers/chat-room-message-realtime";
import { networkStamp } from "@/helpers/preprod-control";
import { isPrismaUniqueViolation } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import { runAsBackgroundWork } from "@/lib/evlog";
import { chatRoomMessageInclude } from "@/routes/v1/chats/rooms/helpers";
import { dispatchChatRoomMention } from "@/services/chat-room-coworker-dispatch.service";
import {
  CmoConflictError,
  CmoNotFoundError,
  type Cuso,
} from "@/services/cmo-cuso.service";

export interface CmoMcpChatMessageItem {
  id: string;
  senderRole: "cuso" | "member";
  senderName: string;
  content: string;
  createdAt: string;
  source: string | null;
}

function readMessageSource(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const source = (metadata as Record<string, unknown>).source;
  return typeof source === "string" ? source : null;
}

async function resolveCusoSharedRoomId(sokoBotId: string): Promise<string> {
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
 * Posts a member message into Cuso's shared chat room with provenance
 * (`{ source: "cmo_cli" }` for verified first-party human CLI OAuth sessions,
 * `{ source: "mcp" }` for external MCP agents and agent tokens) and dispatches
 * Cuso's mention turn asynchronously.
 */
export async function sendCmoMcpChatMessage(input: {
  cuso: Pick<Cuso, "sokoBotId">;
  userId: string;
  content: string;
  clientMessageId?: string | undefined;
  source?: "mcp" | "cmo_cli";
}): Promise<{
  messageId: string;
  mentionId: string | null;
  roomId: string;
  createdAt: string;
  deduplicated: boolean;
}> {
  const roomId = await resolveCusoSharedRoomId(input.cuso.sokoBotId);
  const trimmedClientId = input.clientMessageId?.trim() || null;

  const findExistingMentionId = async (
    client: Pick<typeof prisma, "chatRoomMention">,
    messageId: string,
  ): Promise<string | null> => {
    const existingMention = await client.chatRoomMention.findFirst({
      where: { messageId, sokoBotId: input.cuso.sokoBotId },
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
          ...(trimmedClientId ? { clientMessageId: trimmedClientId } : {}),
          metadata: {
            source: input.source ?? "mcp",
            ...(trimmedClientId ? { client_message_id: trimmedClientId } : {}),
          },
          mentionsAsSource: {
            create: [
              {
                ...stamp,
                coworkerId: null,
                sokoBotId: input.cuso.sokoBotId,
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

/** Reads recent top-level messages from Cuso's shared room in chronological order. */
export async function listCmoMcpChatHistory(input: {
  cuso: Pick<Cuso, "sokoBotId">;
  limit?: number;
}): Promise<{ roomId: string; messages: CmoMcpChatMessageItem[] }> {
  const roomId = await resolveCusoSharedRoomId(input.cuso.sokoBotId);
  const take = Math.min(Math.max(input.limit ?? 20, 1), 50);
  const rows = await prisma.chatRoomMessage.findMany({
    where: {
      roomId,
      deletedAt: null,
      parentMessageId: null,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
    select: {
      id: true,
      content: true,
      createdAt: true,
      metadata: true,
      senderSokoBotId: true,
      senderUser: { select: { name: true } },
    },
  });

  const messages: CmoMcpChatMessageItem[] = rows.reverse().map((row) => ({
    id: row.id,
    senderRole: row.senderSokoBotId ? "cuso" : "member",
    senderName: row.senderSokoBotId
      ? "Cuso"
      : (row.senderUser?.name ?? "Member"),
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    source: readMessageSource(row.metadata),
  }));

  return { roomId, messages };
}
