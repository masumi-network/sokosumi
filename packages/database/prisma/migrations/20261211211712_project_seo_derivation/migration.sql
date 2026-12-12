-- What seo-bot derives from a stored Search Console sync (masumi-network/seo-bot#679).
-- A new table: no existing row changes. Only the foreign key locks project_seo_observation.

-- CreateTable
CREATE TABLE "project_seo_derivation" (
    "id" UUID NOT NULL,
    "observationId" UUID NOT NULL,
    "feed" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimId" UUID,
    "claimedUntil" TIMESTAMP(3),
    "input" JSONB,
    "result" JSONB,
    "resultAt" TIMESTAMP(3),
    "rulesVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_seo_derivation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "project_seo_derivation_claimId_key" ON "project_seo_derivation"("claimId");

-- CreateIndex
CREATE INDEX "project_seo_derivation_state_feed_idx" ON "project_seo_derivation"("state", "feed");

-- CreateIndex
CREATE UNIQUE INDEX "project_seo_derivation_observationId_feed_key" ON "project_seo_derivation"("observationId", "feed");

-- The foreign key locks project_seo_observation: wait at most 5 s, then fail.
-- A failed run keeps the table and indexes above: resolve the migration before a retry.
SET lock_timeout = '5s';

-- AddForeignKey
ALTER TABLE "project_seo_derivation" ADD CONSTRAINT "project_seo_derivation_observationId_fkey" FOREIGN KEY ("observationId") REFERENCES "project_seo_observation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
