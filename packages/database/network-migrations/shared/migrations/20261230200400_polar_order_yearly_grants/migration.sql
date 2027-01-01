SET lock_timeout = '5s';
ALTER TABLE "polar_order" ADD COLUMN "polarSubscriptionId" TEXT,
ADD COLUMN "yearStartsAt" TIMESTAMP(3),
ADD COLUMN "paidFrom" TIMESTAMP(3),
ADD COLUMN "monthlyCredits" INTEGER,
ADD COLUMN "productName" TEXT;
RESET lock_timeout;
