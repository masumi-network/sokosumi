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
-- Standalone Preprod and empty test databases fail closed (legacyUnrestricted remains false).
UPDATE "coworker"
SET "legacyUnrestricted" = true
WHERE "archivedAt" IS NULL
  AND "isWhitelisted" = true
  AND (
    EXISTS (SELECT 1 FROM "task_payment_claim" WHERE "network" = 'Mainnet')
    OR EXISTS (SELECT 1 FROM "AgentPaymentSource" WHERE "network" = 'Mainnet')
    OR EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'preprod')
  );
