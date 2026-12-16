-- AlterEnum
ALTER TYPE "TaskPaymentClaimStatus" ADD VALUE IF NOT EXISTS 'DISPUTE_REQUESTED';

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "coworkerId" TEXT,
ADD COLUMN     "taskId" TEXT,
ADD COLUMN     "workspaceId" UUID;

-- AlterTable
ALTER TABLE "task_payment_claim" ADD COLUMN     "agentId" TEXT,
ADD COLUMN     "disputeReason" TEXT,
ADD COLUMN     "disputeReminderSentAt" TIMESTAMP(3),
ADD COLUMN     "disputeRequestedAt" TIMESTAMP(3),
ADD COLUMN     "disputeRequestedById" TEXT;

-- CreateIndex
CREATE INDEX "Transaction_coworker_workspace_createdAt_idx" ON "Transaction"("coworkerId", "workspaceId", "createdAt" DESC) WHERE ("coworkerId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "Transaction_task_createdAt_idx" ON "Transaction"("taskId", "createdAt" DESC) WHERE ("taskId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "task_payment_claim_agentId_idx" ON "task_payment_claim"("agentId");

-- AddForeignKey
ALTER TABLE "task_payment_claim" ADD CONSTRAINT "task_payment_claim_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;

-- Historical Transaction attribution backfill (idempotent, only fills NULL rows).
-- Network tables stay unqualified; shared tables are explicitly schema-qualified.

-- 1. Coworker usage charges
UPDATE "Transaction" t
SET
  "coworkerId" = COALESCE(t."coworkerId", cu."coworkerId"),
  "workspaceId" = COALESCE(t."workspaceId", w."id")
FROM "coworker_usage" cu
LEFT JOIN shared."workspace" w
  ON (cu."organizationId" IS NOT NULL AND w."organizationId" = cu."organizationId")
  OR (cu."organizationId" IS NULL AND w."userId" = cu."userId" AND w."organizationId" IS NULL)
WHERE cu."transactionId" = t."id"
  AND (t."coworkerId" IS NULL OR t."workspaceId" IS NULL);

-- 2. Task event charges (attribute to canonical billing workspace, not moved placement workspace)
UPDATE "Transaction" t
SET
  "coworkerId" = COALESCE(t."coworkerId", te."coworkerId"),
  "workspaceId" = COALESCE(t."workspaceId", bw."id", task."workspaceId"),
  "taskId" = COALESCE(t."taskId", task."id")
FROM "task_event_charge" tec
JOIN shared."taskEvent" te ON te."id" = tec."taskEventId"
JOIN shared."task" task ON task."id" = te."taskId"
LEFT JOIN shared."workspace" bw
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
JOIN shared."taskEvent" te ON te."id" = tpc."taskEventId"
JOIN shared."task" task ON task."id" = te."taskId"
LEFT JOIN shared."workspace" bw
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
JOIN shared."task" task ON task."id" = txp."taskId"
LEFT JOIN shared."taskEvent" te ON te."id" = txp."taskEventId"
LEFT JOIN shared."workspace" bw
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
LEFT JOIN shared."workspace" bw
  ON (j."organizationId" IS NOT NULL AND bw."organizationId" = j."organizationId")
  OR (j."organizationId" IS NULL AND bw."userId" = j."ownerId" AND bw."organizationId" IS NULL)
WHERE j."creatorCoworkerId" IS NOT NULL
  AND (j."transactionId" = t."id" OR j."refundedTransactionId" = t."id")
  AND (t."coworkerId" IS NULL OR t."workspaceId" IS NULL OR t."taskId" IS NULL);

-- 6. Split-refund secondary transactions (ADR 0067: secondary credit buckets carry '<baseRef>#<scope>')
UPDATE "Transaction" t
SET
  "coworkerId" = COALESCE(t."coworkerId", primary_tx."coworkerId"),
  "workspaceId" = COALESCE(t."workspaceId", primary_tx."workspaceId"),
  "taskId" = COALESCE(t."taskId", primary_tx."taskId")
FROM "credit_bucket" topup
JOIN "credit_bucket" linkedrefund
  ON topup."referenceType" = 'REFUND'
  AND POSITION('#' IN topup."referenceId") > 0
  AND linkedrefund."referenceType" = 'REFUND'
  AND linkedrefund."referenceId" = SPLIT_PART(topup."referenceId", '#', 1)
JOIN "Transaction" primary_tx
  ON primary_tx."id" = linkedrefund."sourceTransactionId"
WHERE topup."sourceTransactionId" = t."id"
  AND (
    primary_tx."coworkerId" IS NOT NULL
    OR primary_tx."workspaceId" IS NOT NULL
    OR primary_tx."taskId" IS NOT NULL
  )
  AND (t."coworkerId" IS NULL OR t."workspaceId" IS NULL OR t."taskId" IS NULL);
