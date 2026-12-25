-- The foreign keys lock "mailbox" and "user" too.
SET lock_timeout = '5s';

-- Which draft in Resend a person saved, and who writes it. No content, no backfill.
CREATE TABLE "mailbox_saved_draft" (
    "id" UUID NOT NULL,
    "mailboxId" UUID NOT NULL,
    "resendDraftId" TEXT,
    "resendThreadId" TEXT,
    "repliedEmailId" TEXT,
    "editorUserId" TEXT,
    "revision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

    CONSTRAINT "mailbox_saved_draft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mailbox_saved_draft_mailboxId_resendThreadId_idx" ON "mailbox_saved_draft"("mailboxId", "resendThreadId");

-- CreateIndex
CREATE INDEX "mailbox_saved_draft_editorUserId_idx" ON "mailbox_saved_draft"("editorUserId");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_saved_draft_mailboxId_repliedEmailId_key" ON "mailbox_saved_draft"("mailboxId", "repliedEmailId");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_saved_draft_mailboxId_resendDraftId_key" ON "mailbox_saved_draft"("mailboxId", "resendDraftId");

-- AddForeignKey
ALTER TABLE "mailbox_saved_draft" ADD CONSTRAINT "mailbox_saved_draft_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_saved_draft" ADD CONSTRAINT "mailbox_saved_draft_editorUserId_fkey" FOREIGN KEY ("editorUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;
