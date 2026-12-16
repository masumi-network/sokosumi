-- Drive Recents reads a store's catalog rows once a leased background check
-- has proven they match Blob. Nullable columns and an index on a small table;
-- still wait at most 5 s for the table's lock, then fail.
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "file_evidence_scope" ADD COLUMN     "catalogCheckedAt" TIMESTAMP(3),
ADD COLUMN     "catalogLeaseId" UUID,
ADD COLUMN     "catalogLeaseUntil" TIMESTAMP(3),
ADD COLUMN     "catalogVerifiedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "file_evidence_scope_sourceKind_catalogCheckedAt_idx" ON "file_evidence_scope"("sourceKind", "catalogCheckedAt");

RESET lock_timeout;
