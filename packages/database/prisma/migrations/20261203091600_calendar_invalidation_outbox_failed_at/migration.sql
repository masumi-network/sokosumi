-- Mark permanently rejected Calendar invalidation outbox rows failed while keeping them visible for replay.
SET lock_timeout = '5s';
ALTER TABLE "calendar_invalidation_outbox" ADD COLUMN IF NOT EXISTS "failedAt" TIMESTAMP(3);
RESET lock_timeout;

CREATE INDEX IF NOT EXISTS "calendar_invalidation_outbox_pending_idx"
ON "calendar_invalidation_outbox"("publishedAt", "failedAt", "nextAttemptAt");
