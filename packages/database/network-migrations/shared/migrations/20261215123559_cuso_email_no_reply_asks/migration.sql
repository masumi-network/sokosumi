-- Recovery email A goes out from no-reply and starts no thread (SOKD-784):
-- its row has no inbox. Dropping NOT NULL reads no rows; still wait at most
-- 5 s for the table's lock, then fail.
SET lock_timeout = '5s';

-- AlterEnum
ALTER TYPE "CusoEmailThreadState" ADD VALUE IF NOT EXISTS 'NO_REPLY';

-- AlterTable
ALTER TABLE "cuso_email_thread" ALTER COLUMN "resendInboxId" DROP NOT NULL;

RESET lock_timeout;
