SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "chat_room_mention" ADD COLUMN     "runtimeFence" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "runtimeKeyId" TEXT,
ADD COLUMN     "runtimeLeaseExpiresAt" TIMESTAMP(3),
ADD COLUMN     "runtimeQueuedUntil" TIMESTAMP(3),
ADD COLUMN     "runtimeRunnerId" TEXT,
ADD COLUMN     "runtimeStartedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "coworker" ADD COLUMN     "chatRuntimeOwnerUserId" TEXT;

-- AlterTable
ALTER TABLE "coworker_api_key" ADD COLUMN     "chatRoomId" UUID,
ADD COLUMN     "network" TEXT,
ADD COLUMN     "runtimeSeenAt" TIMESTAMP(3);

-- A chat runtime key names its Room and Network together. "network" IS NOT NULL
-- is needed: a NULL "network" makes "= ANY" NULL, which a CHECK accepts.
ALTER TABLE "coworker_api_key" ADD CONSTRAINT "coworker_api_key_chat_runtime_check" CHECK (
  ("chatRoomId" IS NULL AND "network" IS NULL)
  OR ("chatRoomId" IS NOT NULL AND "network" IS NOT NULL
    AND "network" = ANY (ARRAY['mainnet'::text, 'preprod'::text]))
);

-- CreateIndex
CREATE INDEX "coworker_api_key_chatRoomId_idx" ON "coworker_api_key"("chatRoomId");

-- AddForeignKey
ALTER TABLE "coworker" ADD CONSTRAINT "coworker_chatRuntimeOwnerUserId_fkey" FOREIGN KEY ("chatRuntimeOwnerUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coworker_api_key" ADD CONSTRAINT "coworker_api_key_chatRoomId_fkey" FOREIGN KEY ("chatRoomId") REFERENCES "chat_room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
