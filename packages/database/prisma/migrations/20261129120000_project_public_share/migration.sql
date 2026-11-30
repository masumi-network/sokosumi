-- A Project's client progress link (SOKD-518). Additive: a nullable column,
-- its unique index and foreign key on the shared "jobShare" table, and the
-- single-target check widened to count it. Existing rows keep projectId null,
-- so the new check holds for them; it is added NOT VALID and validated after
-- the lock timeout is reset.
SET lock_timeout = '5s';
ALTER TABLE "jobShare" ADD COLUMN "projectId" UUID;
CREATE UNIQUE INDEX "jobShare_projectId_key" ON "jobShare"("projectId");
ALTER TABLE "jobShare" ADD CONSTRAINT "jobShare_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- One statement: the old check is never absent if a lock timeout stops it.
ALTER TABLE "jobShare"
  DROP CONSTRAINT "jobShare_single_target_check",
  ADD CONSTRAINT "jobShare_single_target_check" CHECK (
  (CASE WHEN "jobId" IS NULL THEN 0 ELSE 1 END) +
  (CASE WHEN "taskId" IS NULL THEN 0 ELSE 1 END) +
  (CASE WHEN "projectId" IS NULL THEN 0 ELSE 1 END) = 1
) NOT VALID;
RESET lock_timeout;
ALTER TABLE "jobShare" VALIDATE CONSTRAINT "jobShare_single_target_check";
