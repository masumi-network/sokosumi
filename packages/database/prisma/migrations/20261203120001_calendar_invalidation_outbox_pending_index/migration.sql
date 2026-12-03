-- Build without blocking trigger writes from Tasks. Keep this in its own migration.
CREATE INDEX CONCURRENTLY "calendar_invalidation_outbox_pending_idx"
ON "calendar_invalidation_outbox"("nextAttemptAt", id)
WHERE "publishedAt" IS NULL AND "failedAt" IS NULL;
