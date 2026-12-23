SET lock_timeout = '5s';

-- Why an email sent from a Mailbox failed, when, and a keyed hash of who it was
-- for. Null: none known, as for every earlier email. NOT VALID scans no row
-- under this lock; the next migration validates the check.
ALTER TABLE "mailbox_email"
    ADD COLUMN "deliveryProblem" TEXT,
    ADD COLUMN "deliveryProblemAt" TIMESTAMP(3),
    ADD COLUMN "deliveryProblemRecipient" TEXT,
    ADD CONSTRAINT "mailbox_email_delivery_problem_check" CHECK ("deliveryProblem" IN ('failed', 'suppressed', 'bounced', 'complained')) NOT VALID;

RESET lock_timeout;
