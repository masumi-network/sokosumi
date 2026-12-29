SET lock_timeout = '5s';
ALTER TABLE "credit_bucket" ADD COLUMN "grantedByUserId" TEXT;
RESET lock_timeout;
