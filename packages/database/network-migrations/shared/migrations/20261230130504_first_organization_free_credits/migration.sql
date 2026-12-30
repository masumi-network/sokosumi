SET lock_timeout = '5s';

-- Both can run again: a lock timeout leaves the first one applied.
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "freeCreditsEligible" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "firstOrganizationCreatedAt" TIMESTAMP(3);

RESET lock_timeout;
