import { chatMessageSource } from "@/helpers/chat-message-source";
import prisma from "@/lib/db/prisma";
import type { Cuso } from "@/services/cmo-cuso.service";
import { cusoSharedRoomId } from "@/services/cuso-room-message.service";

export interface CmoMcpChatMessageItem {
  id: string;
  senderRole: "cuso" | "member";
  senderName: string;
  content: string;
  createdAt: string;
  source: string | null;
}

/** Reads recent top-level messages from Cuso's shared room in chronological order. */
export async function listCmoMcpChatHistory(input: {
  cuso: Pick<Cuso, "sokoBotId">;
  limit?: number;
}): Promise<{ roomId: string; messages: CmoMcpChatMessageItem[] }> {
  const roomId = await cusoSharedRoomId(input.cuso.sokoBotId);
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
    source: chatMessageSource(row.metadata),
  }));

  return { roomId, messages };
}
