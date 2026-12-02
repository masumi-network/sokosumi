-- The compact facts of one check result, written at import so the runs rows of
-- a batch do not read every sibling's full payload. NULL: a result imported
-- before this column, or by a release that does not write it. Readers then
-- fall back to the payload.
--
-- ADD COLUMN takes ACCESS EXCLUSIVE. While it waits behind an open
-- transaction, every later read and write of the table waits behind it, so it
-- gives up after 5 seconds. The deploy then fails with 55P03 and can run again:
-- run `prisma migrate resolve --rolled-back 20261202090000_seo_observation_check_summary`
-- on the direct URL (DATABASE_URL_UNPOOLED), then deploy again.
SET lock_timeout = '5s';
ALTER TABLE "project_seo_observation" ADD COLUMN IF NOT EXISTS "checkSummary" JSONB;
RESET lock_timeout;
