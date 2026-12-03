SET lock_timeout = '5s';
ALTER TABLE "account" ADD COLUMN IF NOT EXISTS "providerHandle" TEXT;
RESET lock_timeout;
