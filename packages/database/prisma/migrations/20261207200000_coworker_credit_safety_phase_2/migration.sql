-- Phase 2 coworker credit safety: CoworkerGrant, TaskSpendApproval,
-- Workspace task-add policy, Task budget/view fields, Transaction attribution,
-- and Masumi 7-day dispute metadata on TaskPaymentClaim.

SET lock_timeout = '5s';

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

-- AlterEnum
ALTER TYPE "TaskPaymentClaimStatus" ADD VALUE IF NOT EXISTS 'DISPUTE_REQUESTED';

-- AlterTable workspace
ALTER TABLE "workspace"
  ADD COLUMN "thirdPartyCoworkerTaskPolicy" "ThirdPartyCoworkerTaskPolicy" NOT NULL DEFAULT 'APPROVE_EACH_TASK';

-- AlterTable task
ALTER TABLE "task"
  ADD COLUMN "maxCents" BIGINT,
  ADD COLUMN "autoApproveSpendWithinCap" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "ownerLastViewedAt" TIMESTAMP(3);

-- AlterTable Transaction
ALTER TABLE "Transaction"
  ADD COLUMN "coworkerId" TEXT,
  ADD COLUMN "workspaceId" UUID,
  ADD COLUMN "taskId" TEXT;

-- AlterTable task_payment_claim
ALTER TABLE "task_payment_claim"
  ADD COLUMN "disputeRequestedAt" TIMESTAMP(3),
  ADD COLUMN "disputeRequestedById" TEXT,
  ADD COLUMN "disputeReason" TEXT,
  ADD COLUMN "disputeReminderSentAt" TIMESTAMP(3);

-- CreateTable coworker_grant
CREATE TABLE "coworker_grant" (
  "id" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "coworkerId" TEXT NOT NULL,
  "workspaceId" UUID NOT NULL,
  "status" "CoworkerGrantStatus" NOT NULL DEFAULT 'PENDING',
  "pausedAt" TIMESTAMP(3),
  "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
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

-- CreateTable task_spend_approval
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

-- AddForeignKey
ALTER TABLE "coworker_grant"
  ADD CONSTRAINT "coworker_grant_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES "coworker"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "coworker_grant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "coworker_grant_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "coworker_grant_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "task_spend_approval"
  ADD CONSTRAINT "task_spend_approval_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "task"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "task_spend_approval_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES "coworker"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "task_spend_approval_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "task_spend_approval_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;

-- CreateIndex coworker_grant
CREATE UNIQUE INDEX "coworker_grant_coworkerId_workspaceId_key" ON "coworker_grant"("coworkerId", "workspaceId");
CREATE INDEX "coworker_grant_workspaceId_status_idx" ON "coworker_grant"("workspaceId", "status");
CREATE INDEX "coworker_grant_coworkerId_status_idx" ON "coworker_grant"("coworkerId", "status");

-- CreateIndex task_spend_approval
CREATE UNIQUE INDEX "task_spend_approval_taskId_pending_key" ON "task_spend_approval"("taskId") WHERE "status" = 'PENDING';
CREATE INDEX "task_spend_approval_taskId_status_idx" ON "task_spend_approval"("taskId", "status");
CREATE INDEX "task_spend_approval_workspaceId_coworkerId_status_idx" ON "task_spend_approval"("workspaceId", "coworkerId", "status");
CREATE INDEX "task_spend_approval_taskId_idempotencyKey_idx" ON "task_spend_approval"("taskId", "idempotencyKey");

-- CreateIndex Transaction (partial indexes for Spend Guard & ledger)
CREATE INDEX "Transaction_coworker_workspace_createdAt_idx"
  ON "Transaction"("coworkerId", "workspaceId", "createdAt" DESC)
  WHERE "coworkerId" IS NOT NULL;

CREATE INDEX "Transaction_task_createdAt_idx"
  ON "Transaction"("taskId", "createdAt" DESC)
  WHERE "taskId" IS NOT NULL;

-- Historical Transaction attribution backfill (idempotent, only fills NULL rows)

-- 1. Coworker usage charges
UPDATE "Transaction" t
SET
  "coworkerId" = COALESCE(t."coworkerId", cu."coworkerId"),
  "workspaceId" = COALESCE(t."workspaceId", w."id")
FROM "coworker_usage" cu
LEFT JOIN "workspace" w
  ON (cu."organizationId" IS NOT NULL AND w."organizationId" = cu."organizationId")
  OR (cu."organizationId" IS NULL AND w."userId" = cu."userId")
WHERE cu."transactionId" = t."id"
  AND (t."coworkerId" IS NULL OR t."workspaceId" IS NULL);

-- 2. Task event charges (attribute to canonical billing workspace, not moved placement workspace)
UPDATE "Transaction" t
SET
  "coworkerId" = COALESCE(t."coworkerId", te."coworkerId"),
  "workspaceId" = COALESCE(t."workspaceId", bw."id", task."workspaceId"),
  "taskId" = COALESCE(t."taskId", task."id")
FROM "task_event_charge" tec
JOIN "taskEvent" te ON te."id" = tec."taskEventId"
JOIN "task" task ON task."id" = te."taskId"
LEFT JOIN "workspace" bw
  ON (task."organizationId" IS NOT NULL AND bw."organizationId" = task."organizationId")
  OR (task."organizationId" IS NULL AND bw."userId" = task."ownerId" AND bw."organizationId" IS NULL)
WHERE tec."transactionId" = t."id"
  AND (t."coworkerId" IS NULL OR t."workspaceId" IS NULL OR t."taskId" IS NULL);

-- 3. Masumi TaskPaymentClaim charges and refunds (canonical billing workspace)
UPDATE "Transaction" t
SET
  "coworkerId" = COALESCE(t."coworkerId", te."coworkerId", task."assigneeId"),
  "workspaceId" = COALESCE(t."workspaceId", bw."id", task."workspaceId"),
  "taskId" = COALESCE(t."taskId", task."id")
FROM "task_payment_claim" tpc
JOIN "taskEvent" te ON te."id" = tpc."taskEventId"
JOIN "task" task ON task."id" = te."taskId"
LEFT JOIN "workspace" bw
  ON (task."organizationId" IS NOT NULL AND bw."organizationId" = task."organizationId")
  OR (task."organizationId" IS NULL AND bw."userId" = task."ownerId" AND bw."organizationId" IS NULL)
WHERE (tpc."transactionId" = t."id" OR tpc."refundTransactionId" = t."id")
  AND (t."coworkerId" IS NULL OR t."workspaceId" IS NULL OR t."taskId" IS NULL);

-- 4. x402 Task payments and refunds (canonical billing workspace)
UPDATE "Transaction" t
SET
  "coworkerId" = COALESCE(t."coworkerId", te."coworkerId", task."assigneeId"),
  "workspaceId" = COALESCE(t."workspaceId", bw."id", task."workspaceId"),
  "taskId" = COALESCE(t."taskId", task."id")
FROM "task_x402_payment" txp
JOIN "task" task ON task."id" = txp."taskId"
LEFT JOIN "taskEvent" te ON te."id" = txp."taskEventId"
LEFT JOIN "workspace" bw
  ON (task."organizationId" IS NOT NULL AND bw."organizationId" = task."organizationId")
  OR (task."organizationId" IS NULL AND bw."userId" = task."ownerId" AND bw."organizationId" IS NULL)
WHERE (txp."transactionId" = t."id" OR txp."refundTransactionId" = t."id")
  AND (t."coworkerId" IS NULL OR t."workspaceId" IS NULL OR t."taskId" IS NULL);

-- 5. Coworker-created Jobs and their refunds (canonical billing workspace)
UPDATE "Transaction" t
SET
  "coworkerId" = COALESCE(t."coworkerId", j."creatorCoworkerId"),
  "workspaceId" = COALESCE(t."workspaceId", bw."id", j."workspaceId"),
  "taskId" = COALESCE(t."taskId", j."taskId")
FROM "Job" j
LEFT JOIN "workspace" bw
  ON (j."organizationId" IS NOT NULL AND bw."organizationId" = j."organizationId")
  OR (j."organizationId" IS NULL AND bw."userId" = j."ownerId" AND bw."organizationId" IS NULL)
WHERE j."creatorCoworkerId" IS NOT NULL
  AND (j."transactionId" = t."id" OR j."refundedTransactionId" = t."id")
  AND (t."coworkerId" IS NULL OR t."workspaceId" IS NULL OR t."taskId" IS NULL);
