import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { sqlSingleRoomUnread } from "@/routes/v1/chats/rooms/room-unread";

// CMO shows a working indicator for empty and streaming placeholders. The
// room revision and count must come from the same snapshot so a late reply
// cannot be acknowledged by a reader who never saw it.
export async function chatUnread(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
) {
  const [room] = await tx.$queryRawUnsafe<{ updatedAt: Date; count: number }[]>(
    `WITH ${sqlSingleRoomUnread()}
     SELECT room."updatedAt", (
       SELECT COUNT(*)::int
       FROM unread_channel_messages unread
       JOIN ${sharedTable("chat_room_message").sql} message ON message.id = unread.id
       WHERE message.metadata->>'streaming' IS DISTINCT FROM 'true'
         AND (btrim(message.content) <> '' OR message.metadata->>'mention_failed' = 'true')
         AND (message."senderSokoBotId" IS NULL
           OR btrim(message.content) !~* '^(DONE: *)?Nothing to add[.]?$')
     ) AS count
     FROM ${sharedTable("chat_room").sql} room WHERE room.id = $1::uuid`,
    roomId,
    userId,
  );
  return {
    chatUnreadCount: room?.count ?? 0,
    chatRoomRevision: room?.updatedAt.toISOString(),
  };
}
