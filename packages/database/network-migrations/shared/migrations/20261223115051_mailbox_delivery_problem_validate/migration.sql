-- lock-timeout: not needed, VALIDATE CONSTRAINT lets reads and writes go on.
-- In its own migration, so the scan never runs under the lock of ADD COLUMN.
ALTER TABLE "mailbox_email" VALIDATE CONSTRAINT "mailbox_email_delivery_problem_check";
