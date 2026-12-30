SET lock_timeout = '5s';
ALTER TABLE "polar_order" ADD COLUMN "upgradesOrderId" TEXT,
ADD COLUMN "addedMonthlyCredits" INTEGER;
RESET lock_timeout;
