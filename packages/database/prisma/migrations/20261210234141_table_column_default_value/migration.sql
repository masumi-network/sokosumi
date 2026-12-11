-- Value a new row gets when its writer leaves the column out; null means none.
SET lock_timeout = '5s';
ALTER TABLE "table_column" ADD COLUMN IF NOT EXISTS "defaultValue" JSONB;
RESET lock_timeout;
