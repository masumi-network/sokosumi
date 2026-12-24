SET lock_timeout = '5s';

-- What an email we sent is when it is no answer: a forward. Null: a reply, a
-- new email, one sent outside Sokosumi, and every earlier row. NOT VALID scans
-- no row under this lock; the next migration validates the check.
ALTER TABLE "mailbox_email"
    ADD COLUMN "kind" TEXT,
    ADD CONSTRAINT "mailbox_email_kind_check" CHECK ("kind" IN ('forward')) NOT VALID;

RESET lock_timeout;
