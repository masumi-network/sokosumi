-- A delegation's Job link gets its own table in the Network (ticket 54, slice 8).
-- Additive: one unique index and one empty table. No release reads or writes
-- them yet, so the previous release is unaffected. Every statement is safe to
-- run twice.
--
-- The unique index is built plainly: writers of delegations wait for it;
-- creating the two keys also briefly holds writers of Jobs and delegations.
--
-- If a lock wait passes 5 s: Prisma runs these statements one by one, so the
-- deploy fails with P3018 (55P03, "canceling statement due to lock timeout")
-- and the statements before the one that waited stay applied, for example the
-- index without the table. The next deploy stops at P3009. Nothing needs
-- undoing: run `pnpm exec prisma migrate resolve --rolled-back
-- 20261130202609_soko_bot_delegation_job` on the direct URL (DATABASE_URL_UNPOOLED),
-- then deploy again; the rerun skips what exists and creates the rest. Before
-- resolving, check that what exists is this file's, by definition and not by
-- name: IF NOT EXISTS skips any object that already holds the name.
SET lock_timeout = '5s';

-- The target of the link's key: a delegation's id with its Network tag.
CREATE UNIQUE INDEX IF NOT EXISTS "soko_bot_delegation_id_network_key" ON "soko_bot_delegation"("id", "network");

-- One row per linked delegation: the Job it hired or supplied input to. "network" has no
-- default: a writer names its Network, and the CHECK and the key to the
-- delegation's tag refuse a wrong one. The CHECK is a fixed literal, the Network
-- of the physical table: on the three-schema layout Preprod's table carries
-- 'preprod' instead, set while it is empty. A literal, not a function: the
-- CHECK has no helper-function dependency. It assumes a text collation that
-- distinguishes the Network tags.
-- The primary key is the pair the key to the delegation uses, so Prisma reads a
-- one-to-one relation; with each table accepting only its own tag and a
-- delegation having one tag, it is still at most one row per delegation.
CREATE TABLE IF NOT EXISTS "soko_bot_delegation_job" (
  "delegationId" UUID NOT NULL,
  "network" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  CONSTRAINT "soko_bot_delegation_job_pkey" PRIMARY KEY ("delegationId", "network"),
  CONSTRAINT "soko_bot_delegation_job_network_check" CHECK ("network" = 'mainnet'),
  CONSTRAINT "soko_bot_delegation_job_jobId_fkey" FOREIGN KEY ("jobId")
    REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "soko_bot_delegation_job_delegationId_network_fkey" FOREIGN KEY ("delegationId", "network")
    REFERENCES "soko_bot_delegation"("id", "network") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "soko_bot_delegation_job_jobId_idx" ON "soko_bot_delegation_job"("jobId");

RESET lock_timeout;
