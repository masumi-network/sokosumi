-- ADR 0094: an Email thread is a Resend Inbox thread. The table is empty in
-- production (Cuso email is off there), and a row from before has no Resend
-- thread to key it by, so any test row goes; its messages cascade.
SET lock_timeout = '5s';

DELETE FROM "cuso_email_thread";

-- AlterEnum
CREATE TYPE "CusoEmailThreadState_new" AS ENUM ('ROUTED', 'NEEDS_CHOICE');
ALTER TABLE "cuso_email_thread" ALTER COLUMN "state" TYPE "CusoEmailThreadState_new" USING ("state"::text::"CusoEmailThreadState_new");
ALTER TYPE "CusoEmailThreadState" RENAME TO "CusoEmailThreadState_old";
ALTER TYPE "CusoEmailThreadState_new" RENAME TO "CusoEmailThreadState";
DROP TYPE "public"."CusoEmailThreadState_old";

-- AlterTable
ALTER TABLE "cuso_email_thread" DROP COLUMN "subject",
ADD COLUMN     "askEmailId" TEXT,
ADD COLUMN     "choiceEmailId" TEXT,
ADD COLUMN     "resendInboxId" TEXT NOT NULL,
ADD COLUMN     "resendThreadId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "cuso_email_thread_askEmailId_key" ON "cuso_email_thread"("askEmailId");

-- CreateIndex
CREATE UNIQUE INDEX "cuso_email_thread_resendInboxId_resendThreadId_key" ON "cuso_email_thread"("resendInboxId", "resendThreadId");

RESET lock_timeout;
