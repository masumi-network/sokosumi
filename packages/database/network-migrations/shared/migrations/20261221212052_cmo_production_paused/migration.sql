SET lock_timeout = '5s';

ALTER TABLE "project"
    ADD COLUMN "cmoProductionPausedAt" TIMESTAMP(3);

RESET lock_timeout;
