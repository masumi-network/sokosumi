-- The foreign keys lock "mailbox" and "user" too.
SET lock_timeout = '5s';

-- Who a Mailbox thread is assigned to and up to when it is done, the same for
-- everyone, and its newest received email over a cap. No backfill: no row means
-- open and assigned to nobody.
CREATE TABLE "mailbox_thread" (
    "id" UUID NOT NULL,
    "mailboxId" UUID NOT NULL,
    "resendThreadId" TEXT NOT NULL,
    "assigneeUserId" TEXT,
    "assignedAt" TIMESTAMP(3),
    "doneThrough" TIMESTAMP(3),
    "unrecordedEmailId" TEXT,
    "unrecordedAt" TIMESTAMP(3),

    CONSTRAINT "mailbox_thread_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mailbox_thread_unread_idx" ON "mailbox_thread"("mailboxId", "resendThreadId", "doneThrough");

-- CreateIndex
CREATE INDEX "mailbox_thread_assigneeUserId_mailboxId_idx" ON "mailbox_thread"("assigneeUserId", "mailboxId");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_thread_mailboxId_resendThreadId_key" ON "mailbox_thread"("mailboxId", "resendThreadId");

-- AddForeignKey
ALTER TABLE "mailbox_thread" ADD CONSTRAINT "mailbox_thread_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_thread" ADD CONSTRAINT "mailbox_thread_assigneeUserId_fkey" FOREIGN KEY ("assigneeUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;
