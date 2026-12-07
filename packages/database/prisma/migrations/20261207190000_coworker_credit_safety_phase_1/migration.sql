-- CreateEnum
CREATE TYPE "VendorTrustTier" AS ENUM ('FIRST_PARTY', 'VERIFIED', 'THIRD_PARTY');

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "vendor" ADD COLUMN "trustTier" "VendorTrustTier" NOT NULL DEFAULT 'THIRD_PARTY';

-- AlterTable
ALTER TABLE "coworker" ADD COLUMN "legacyUnrestricted" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "task_payment_claim" ADD COLUMN "agentId" TEXT;

-- CreateIndex
CREATE INDEX "task_payment_claim_agentId_idx" ON "task_payment_claim"("agentId");

-- AddForeignKey
ALTER TABLE "task_payment_claim" ADD CONSTRAINT "task_payment_claim_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;

-- Backfill existing platform-created vendors (createdByUserId IS NULL) as FIRST_PARTY.
UPDATE "vendor"
SET "trustTier" = 'FIRST_PARTY'
WHERE "createdByUserId" IS NULL;

-- Backfill legacyUnrestricted on Mainnet deployments only for active, globally whitelisted coworkers.
-- Standalone Preprod databases hold only Preprod rows and never receive legacyUnrestricted.
UPDATE "coworker"
SET "legacyUnrestricted" = true
WHERE "archivedAt" IS NULL
  AND "isWhitelisted" = true
  AND (
    NOT EXISTS (SELECT 1 FROM "task_payment_claim" WHERE "network" = 'Preprod')
    OR EXISTS (SELECT 1 FROM "task_payment_claim" WHERE "network" = 'Mainnet')
  );
