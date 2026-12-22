SET lock_timeout = '5s';

ALTER TABLE "mailbox_email"
    ADD COLUMN "verifiedFromHash" TEXT;

RESET lock_timeout;
