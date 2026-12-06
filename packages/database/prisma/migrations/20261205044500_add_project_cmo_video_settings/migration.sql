SET lock_timeout = '5s';
ALTER TABLE "project" ADD COLUMN IF NOT EXISTS "cmoVideoSettings" JSONB;
RESET lock_timeout;
