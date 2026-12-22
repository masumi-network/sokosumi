SET lock_timeout = '5s';

ALTER TABLE "project"
    ADD COLUMN "cmoPostsByHandSince" TIMESTAMP(3),
    ADD COLUMN "cmoPostByHandEmailedOn" TEXT;

RESET lock_timeout;
