SET lock_timeout = '5s';

ALTER TABLE "mailbox"
    ADD COLUMN "sharedWithEveryone" BOOLEAN NOT NULL DEFAULT false;

RESET lock_timeout;
