-- CreateEnum
CREATE TYPE "CusoEmailThreadState" AS ENUM ('ROUTED', 'NEEDS_CHOICE', 'REFUSED');

-- CreateEnum
CREATE TYPE "CusoEmailDirection" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "CusoEmailAuthVerdict" AS ENUM ('PASS', 'FAIL');

-- CreateEnum
CREATE TYPE "CusoEmailMessageStatus" AS ENUM ('RECEIVED', 'AWAITING_CHOICE', 'POSTED', 'REFUSED', 'DROPPED', 'SENT');

-- CreateTable
CREATE TABLE "cuso_email_thread" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "sokoBotId" UUID,
    "roomId" UUID,
    "rootChatMessageId" UUID,
    "subject" TEXT NOT NULL,
    "state" "CusoEmailThreadState" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cuso_email_thread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cuso_email_message" (
    "id" UUID NOT NULL,
    "threadId" UUID,
    "direction" "CusoEmailDirection" NOT NULL,
    "providerEmailId" TEXT NOT NULL,
    "messageIdHeader" TEXT,
    "inReplyTo" TEXT,
    "references" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fromAddress" TEXT NOT NULL,
    "chatMessageId" UUID,
    "authVerdict" "CusoEmailAuthVerdict",
    "status" "CusoEmailMessageStatus" NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cuso_email_message_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cuso_email_thread_userId_createdAt_idx" ON "cuso_email_thread"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "cuso_email_thread_sokoBotId_idx" ON "cuso_email_thread"("sokoBotId");

-- CreateIndex
CREATE INDEX "cuso_email_thread_roomId_idx" ON "cuso_email_thread"("roomId");

-- CreateIndex
CREATE INDEX "cuso_email_thread_rootChatMessageId_idx" ON "cuso_email_thread"("rootChatMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "cuso_email_message_providerEmailId_key" ON "cuso_email_message"("providerEmailId");

-- CreateIndex
CREATE INDEX "cuso_email_message_threadId_createdAt_idx" ON "cuso_email_message"("threadId", "createdAt");

-- CreateIndex
CREATE INDEX "cuso_email_message_messageIdHeader_idx" ON "cuso_email_message"("messageIdHeader");

-- CreateIndex
CREATE INDEX "cuso_email_message_chatMessageId_idx" ON "cuso_email_message"("chatMessageId");

-- CreateIndex
CREATE INDEX "cuso_email_message_status_createdAt_idx" ON "cuso_email_message"("status", "createdAt");

-- The foreign keys lock user, soko_bot, chat_room and chat_room_message.
SET lock_timeout = '5s';

-- AddForeignKey
ALTER TABLE "cuso_email_thread" ADD CONSTRAINT "cuso_email_thread_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuso_email_thread" ADD CONSTRAINT "cuso_email_thread_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES "soko_bot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuso_email_thread" ADD CONSTRAINT "cuso_email_thread_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "chat_room"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuso_email_thread" ADD CONSTRAINT "cuso_email_thread_rootChatMessageId_fkey" FOREIGN KEY ("rootChatMessageId") REFERENCES "chat_room_message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuso_email_message" ADD CONSTRAINT "cuso_email_message_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "cuso_email_thread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuso_email_message" ADD CONSTRAINT "cuso_email_message_chatMessageId_fkey" FOREIGN KEY ("chatMessageId") REFERENCES "chat_room_message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;
