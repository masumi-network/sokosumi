SET lock_timeout = '5s';

-- Why an email sent from a Mailbox failed, and when. Null: none known, as for
-- every earlier email.
ALTER TABLE "mailbox_email"
    ADD COLUMN "deliveryProblem" TEXT,
    ADD COLUMN "deliveryProblemAt" TIMESTAMP(3),
    ADD CONSTRAINT "mailbox_email_delivery_problem_check" CHECK ("deliveryProblem" IN ('failed', 'suppressed', 'bounced', 'complained'));

-- CreateIndex
CREATE INDEX "mailbox_email_delivery_problem_idx" ON "mailbox_email"("mailboxId", "deliveryProblemAt") WHERE ("deliveryProblem" IS NOT NULL);

RESET lock_timeout;
