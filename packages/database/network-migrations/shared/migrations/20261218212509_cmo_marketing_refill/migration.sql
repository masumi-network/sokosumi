SET lock_timeout = '5s';

ALTER TABLE "cmo_managed_ads"
    ADD COLUMN "refillSubscriptionId" TEXT,
    ADD COLUMN "targetPeriodStart" TIMESTAMP(3),
    ADD COLUMN "currentTargetCents" INTEGER,
    ADD COLUMN "nextTargetCents" INTEGER,
    ADD COLUMN "refillCheckAt" TIMESTAMP(3);

RESET lock_timeout;
