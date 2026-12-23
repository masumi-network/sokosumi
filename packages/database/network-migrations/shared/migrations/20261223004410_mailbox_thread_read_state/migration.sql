-- The foreign keys lock the referenced user and mailbox tables too.
SET lock_timeout = '5s';

-- Every existing Mailbox gets the time of this migration as "unreadSince", so
-- no earlier mail turns unread.
ALTER TABLE "mailbox"
    ADD COLUMN "sharedWithEveryoneAt" TIMESTAMP(3),
    ADD COLUMN "unreadSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "mailbox_thread_read_state" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "mailboxId" UUID NOT NULL,
    "resendThreadId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mailbox_thread_read_state_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mailbox_thread_read_state_mailboxId_idx" ON "mailbox_thread_read_state"("mailboxId");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_thread_read_state_userId_mailboxId_resendThreadId_key" ON "mailbox_thread_read_state"("userId", "mailboxId", "resendThreadId");

-- AddForeignKey
ALTER TABLE "mailbox_thread_read_state" ADD CONSTRAINT "mailbox_thread_read_state_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_thread_read_state" ADD CONSTRAINT "mailbox_thread_read_state_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;

-- When an already shared Mailbox was opened to everyone is not recorded: it
-- counts from this migration.
UPDATE "mailbox" SET "sharedWithEveryoneAt" = "unreadSince" WHERE "sharedWithEveryone";
