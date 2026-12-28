-- Room unread reads only answers newer than the reader's last read. Build
-- without blocking mention writes. Keep this in its own migration.
CREATE INDEX CONCURRENTLY "chat_room_mention_roomId_updatedAt_idx" ON "chat_room_mention"("roomId", "updatedAt") WHERE (("status" = 'responded') AND ("responseMessageId" IS NOT NULL));
