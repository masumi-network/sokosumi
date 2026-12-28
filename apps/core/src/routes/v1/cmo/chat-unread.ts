import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  sqlMessageAttentionAt,
  sqlSingleRoomUnread,
} from "@/routes/v1/chats/rooms/room-unread";

// CMO shows a working indicator for empty and streaming placeholders. The
// room revision and count must come from the same snapshot so a late reply
// cannot be acknowledged by a reader who never saw it.
export async function chatUnread(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
) {
  const [room] = await tx.$queryRaw<
    { updatedAt: Date; count: number; arrivals: number[] }[]
  >(
    Prisma.sql`WITH ${sqlSingleRoomUnread(roomId, userId)},
     visible AS (
       SELECT ${sqlMessageAttentionAt(Prisma.sql`message`)} AS arrival
       FROM unread_channel_messages unread
       JOIN ${sharedTable("chat_room_message")} message ON message.id = unread.id
       WHERE message.metadata->>'streaming' IS DISTINCT FROM 'true'
         AND (btrim(message.content) <> '' OR message.metadata->>'mention_failed' = 'true')
         AND (message."senderSokoBotId" IS NULL
           OR btrim(message.content) !~* '^(DONE: *)?Nothing to add[.]?$')
     )
     SELECT room."updatedAt", (SELECT COUNT(*)::int FROM visible) AS count,
       ARRAY(SELECT (EXTRACT(EPOCH FROM arrival) * 1000)::float8
             FROM visible ORDER BY arrival DESC LIMIT 100) AS arrivals
     FROM ${sharedTable("chat_room")} room
     WHERE room.id = ${roomId}::uuid
       -- CMO opens for any workspace member, the room only for its members.
       -- A non-member cannot read or clear the room, so they get no count.
       AND EXISTS (
         SELECT 1 FROM ${sharedTable("chat_room_user_member")} member
         WHERE member."roomId" = room.id AND member."userId" = ${userId}
       )`,
  );
  return {
    // The badge caps at 99+. Keep the shell bounded even for a long history.
    chatUnreadAt: room?.arrivals ?? [],
    chatUnreadCount: room?.count ?? 0,
    chatRoomRevision: room?.updatedAt.toISOString(),
  };
}
