-- The foreign keys lock "mailbox" and "user" too.
SET lock_timeout = '5s';

-- Internal notes on a Mailbox thread, kept in Core only. No backfill.
CREATE TABLE "mailbox_thread_note" (
    "id" UUID NOT NULL,
    "mailboxId" UUID NOT NULL,
    "resendThreadId" TEXT NOT NULL,
    "authorUserId" TEXT,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

    CONSTRAINT "mailbox_thread_note_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mailbox_thread_note_mailboxId_resendThreadId_createdAt_idx" ON "mailbox_thread_note"("mailboxId", "resendThreadId", "createdAt");

-- CreateIndex
CREATE INDEX "mailbox_thread_note_authorUserId_idx" ON "mailbox_thread_note"("authorUserId");

-- AddForeignKey
ALTER TABLE "mailbox_thread_note" ADD CONSTRAINT "mailbox_thread_note_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_thread_note" ADD CONSTRAINT "mailbox_thread_note_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;
