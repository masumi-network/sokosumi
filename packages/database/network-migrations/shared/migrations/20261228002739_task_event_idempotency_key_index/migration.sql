-- Build without blocking event writes. Keep this in its own migration.
CREATE UNIQUE INDEX CONCURRENTLY "taskEvent_taskId_coworkerId_idempotencyKey_key" ON "taskEvent"("taskId", "coworkerId", "idempotencyKey") WHERE ("idempotencyKey" IS NOT NULL);
