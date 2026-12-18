SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE "cmo_managed_ads" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "profileId" TEXT,
    "enrollmentId" TEXT,
    "managedAccountId" TEXT,
    "accountId" TEXT,
    "adAccountId" TEXT,
    "platformAdAccountId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'new',
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "tracking" BOOLEAN NOT NULL DEFAULT false,
    "monthlyCapCents" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cmo_managed_ads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cmo_ad_payment" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "checkoutId" TEXT,
    "polarOrderId" TEXT,
    "periodStart" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "reversedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cmo_ad_payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cmo_ad_reservation" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "strategyId" UUID NOT NULL,
    "entryId" TEXT NOT NULL,
    "campaignId" TEXT,
    "providerId" TEXT,
    "dailyCents" INTEGER NOT NULL,
    "reservedCents" INTEGER NOT NULL,
    "endDate" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cmo_ad_reservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cmo_managed_ads_projectId_key" ON "cmo_managed_ads"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_managed_ads_profileId_key" ON "cmo_managed_ads"("profileId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_managed_ads_enrollmentId_key" ON "cmo_managed_ads"("enrollmentId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_managed_ads_managedAccountId_key" ON "cmo_managed_ads"("managedAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_managed_ads_accountId_key" ON "cmo_managed_ads"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_managed_ads_adAccountId_key" ON "cmo_managed_ads"("adAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_managed_ads_platformAdAccountId_key" ON "cmo_managed_ads"("platformAdAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_ad_payment_checkoutId_key" ON "cmo_ad_payment"("checkoutId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_ad_payment_polarOrderId_key" ON "cmo_ad_payment"("polarOrderId");

-- CreateIndex
CREATE INDEX "cmo_ad_payment_projectId_idx" ON "cmo_ad_payment"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_ad_reservation_providerId_key" ON "cmo_ad_reservation"("providerId");

-- CreateIndex
CREATE INDEX "cmo_ad_reservation_endDate_idx" ON "cmo_ad_reservation"("endDate");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_ad_reservation_accountId_strategyId_entryId_key" ON "cmo_ad_reservation"("accountId", "strategyId", "entryId");

-- CreateIndex
CREATE UNIQUE INDEX "cmo_ad_reservation_accountId_campaignId_key" ON "cmo_ad_reservation"("accountId", "campaignId");

-- AddForeignKey
ALTER TABLE "cmo_managed_ads" ADD CONSTRAINT "cmo_managed_ads_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cmo_ad_payment" ADD CONSTRAINT "cmo_ad_payment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "cmo_managed_ads"("projectId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cmo_ad_reservation" ADD CONSTRAINT "cmo_ad_reservation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "cmo_managed_ads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

RESET lock_timeout;
