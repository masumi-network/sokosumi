-- The foreign key locks "mailbox_email" too.
SET lock_timeout = '5s';

-- What Resend's events said of each address an email went to. No backfill:
-- earlier emails keep theirs on "mailbox_email".
CREATE TABLE "mailbox_email_recipient" (
    "id" UUID NOT NULL,
    "emailId" UUID NOT NULL,
    "recipient" TEXT NOT NULL,
    "deliveredAt" TIMESTAMP(3),
    "problem" TEXT,
    "problemAt" TIMESTAMP(3),

    CONSTRAINT "mailbox_email_recipient_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mailbox_email_recipient_problem_check" CHECK ("problem" IN ('failed', 'suppressed', 'bounced', 'complained'))
);

-- CreateIndex
CREATE INDEX "mailbox_email_recipient_problem_idx" ON "mailbox_email_recipient"("problemAt") WHERE ("problem" IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_email_recipient_emailId_recipient_key" ON "mailbox_email_recipient"("emailId", "recipient");

-- AddForeignKey
ALTER TABLE "mailbox_email_recipient" ADD CONSTRAINT "mailbox_email_recipient_emailId_fkey" FOREIGN KEY ("emailId") REFERENCES "mailbox_email"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
