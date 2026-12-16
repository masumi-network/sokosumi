-- CreateEnum
CREATE TYPE "VendorTrustTier" AS ENUM ('FIRST_PARTY', 'VERIFIED', 'THIRD_PARTY');

-- CreateEnum
CREATE TYPE "ThirdPartyCoworkerTaskPolicy" AS ENUM ('APPROVE_EACH_TASK', 'GRANTED_COWORKERS', 'BLOCK_THIRD_PARTY');

-- CreateEnum
CREATE TYPE "CoworkerGrantStatus" AS ENUM ('PENDING', 'GRANTED', 'DENIED', 'REVOKED');

-- CreateEnum
CREATE TYPE "CoworkerSpendPolicy" AS ENUM ('NONE', 'APPROVE_EACH', 'CAPPED', 'UNLIMITED');

-- CreateEnum
CREATE TYPE "TaskSpendApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'CONSUMED', 'DENIED', 'EXPIRED', 'CANCELED');

-- CreateEnum
CREATE TYPE "TaskSpendApprovalRail" AS ENUM ('JOB', 'X402_JOB', 'X402_PAYMENT', 'MASUMI_PAYMENT');

-- CreateEnum
CREATE TYPE "TaskSpendApprovalReason" AS ENUM ('APPROVE_EACH', 'CAP_EXCEEDED');

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "coworker" ADD COLUMN     "legacyUnrestricted" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "task" ADD COLUMN     "autoApproveSpendWithinCap" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "maxCents" BIGINT,
ADD COLUMN     "ownerLastViewedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "vendor" ADD COLUMN     "trustTier" "VendorTrustTier" NOT NULL DEFAULT 'THIRD_PARTY';

-- AlterTable
ALTER TABLE "workspace" ADD COLUMN     "thirdPartyCoworkerTaskPolicy" "ThirdPartyCoworkerTaskPolicy" NOT NULL DEFAULT 'APPROVE_EACH_TASK';

-- CreateTable
CREATE TABLE "coworker_grant" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "coworkerId" TEXT NOT NULL,
    "workspaceId" UUID NOT NULL,
    "status" "CoworkerGrantStatus" NOT NULL DEFAULT 'PENDING',
    "pausedAt" TIMESTAMP(3),
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "spendPolicy" "CoworkerSpendPolicy" NOT NULL DEFAULT 'APPROVE_EACH',
    "maxPerChargeCents" BIGINT,
    "maxDailyCents" BIGINT,
    "maxMonthlyCents" BIGINT,
    "defaultTaskMaxCents" BIGINT,
    "expiresAt" TIMESTAMP(3),
    "requestedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,

    CONSTRAINT "coworker_grant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_spend_approval" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "taskId" TEXT NOT NULL,
    "coworkerId" TEXT NOT NULL,
    "workspaceId" UUID NOT NULL,
    "network" TEXT NOT NULL DEFAULT 'mainnet',
    "rail" "TaskSpendApprovalRail" NOT NULL,
    "agentId" TEXT,
    "agentName" TEXT,
    "quotedCents" BIGINT NOT NULL,
    "reason" "TaskSpendApprovalReason" NOT NULL,
    "overageCents" BIGINT,
    "idempotencyKey" TEXT,
    "status" "TaskSpendApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "consumedAt" TIMESTAMP(3),
    "consumedTransactionId" TEXT,

    CONSTRAINT "task_spend_approval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "coworker_grant_workspaceId_status_idx" ON "coworker_grant"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "coworker_grant_coworkerId_status_idx" ON "coworker_grant"("coworkerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "coworker_grant_coworkerId_workspaceId_key" ON "coworker_grant"("coworkerId", "workspaceId");

-- CreateIndex
CREATE INDEX "task_spend_approval_taskId_status_idx" ON "task_spend_approval"("taskId", "status");

-- CreateIndex
CREATE INDEX "task_spend_approval_workspaceId_coworkerId_status_idx" ON "task_spend_approval"("workspaceId", "coworkerId", "status");

-- CreateIndex
CREATE INDEX "task_spend_approval_taskId_idempotencyKey_idx" ON "task_spend_approval"("taskId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "task_spend_approval_taskId_pending_key" ON "task_spend_approval"("taskId") WHERE ("status" = 'PENDING');

-- AddForeignKey
ALTER TABLE "coworker_grant" ADD CONSTRAINT "coworker_grant_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES "coworker"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coworker_grant" ADD CONSTRAINT "coworker_grant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coworker_grant" ADD CONSTRAINT "coworker_grant_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coworker_grant" ADD CONSTRAINT "coworker_grant_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_spend_approval" ADD CONSTRAINT "task_spend_approval_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_spend_approval" ADD CONSTRAINT "task_spend_approval_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES "coworker"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_spend_approval" ADD CONSTRAINT "task_spend_approval_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_spend_approval" ADD CONSTRAINT "task_spend_approval_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;

-- Backfill existing platform-created vendors (createdByUserId IS NULL) as FIRST_PARTY.
UPDATE "vendor"
SET "trustTier" = 'FIRST_PARTY'
WHERE "createdByUserId" IS NULL;

-- Backfill legacyUnrestricted on Mainnet deployments only for active, globally whitelisted coworkers.
-- Fresh builds, standalone Preprod, and empty test databases fail closed (legacyUnrestricted remains false).
DO $$
DECLARE
  is_mainnet_deployment boolean := false;
BEGIN
  IF to_regclass('mainnet.task_payment_claim') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM mainnet."task_payment_claim")'
      INTO is_mainnet_deployment;
  END IF;
  IF NOT is_mainnet_deployment AND to_regclass('mainnet."AgentPaymentSource"') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM mainnet."AgentPaymentSource")'
      INTO is_mainnet_deployment;
  END IF;
  IF NOT is_mainnet_deployment AND to_regclass('mainnet."Transaction"') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM mainnet."Transaction")'
      INTO is_mainnet_deployment;
  END IF;

  IF is_mainnet_deployment THEN
    UPDATE "coworker"
    SET "legacyUnrestricted" = true
    WHERE "archivedAt" IS NULL
      AND "isWhitelisted" = true;
  END IF;
END $$;
