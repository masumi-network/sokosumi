-- The foreign keys lock "mailbox" and "member" too.
SET lock_timeout = '5s';

-- Who switched new-mail alerts on for a Mailbox. Nobody until they do: no backfill.
CREATE TABLE "mailbox_new_mail_subscription" (
    "id" UUID NOT NULL,
    "mailboxId" UUID NOT NULL,
    "memberId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

    CONSTRAINT "mailbox_new_mail_subscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mailbox_new_mail_subscription_memberId_idx" ON "mailbox_new_mail_subscription"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_new_mail_subscription_mailboxId_memberId_key" ON "mailbox_new_mail_subscription"("mailboxId", "memberId");

-- AddForeignKey
ALTER TABLE "mailbox_new_mail_subscription" ADD CONSTRAINT "mailbox_new_mail_subscription_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_new_mail_subscription" ADD CONSTRAINT "mailbox_new_mail_subscription_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
