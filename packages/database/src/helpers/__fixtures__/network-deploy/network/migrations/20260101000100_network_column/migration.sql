-- Waits while a test holds advisory lock 1801, so it can stop the deploy mid-step.
SELECT pg_advisory_xact_lock_shared(1801);

-- AlterTable
ALTER TABLE "FixtureNetwork" ADD COLUMN "note" TEXT;
