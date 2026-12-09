-- An X402 Job keeps the payment node's attempt id, so a sync can read the
-- node's verdict once the authorization expired and refund a payment the
-- seller never settled. All columns are nullable; old Jobs are never looked up.
SET lock_timeout = '5s';
ALTER TABLE "Job" ADD COLUMN "x402AttemptId" VARCHAR(100);
ALTER TABLE "Job" ADD COLUMN "x402UnsettledAt" TIMESTAMP(3);
ALTER TABLE "Job" ADD COLUMN "x402SettlementTxHash" VARCHAR(66);
CREATE UNIQUE INDEX "Job_x402AttemptId_key" ON "Job"("x402AttemptId");
RESET lock_timeout;
