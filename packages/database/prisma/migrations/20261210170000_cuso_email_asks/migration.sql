SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "cuso_email_thread" ADD COLUMN     "askKey" TEXT;

-- CreateTable
CREATE TABLE "cuso_email_ask_opt_in" (
    "userId" TEXT NOT NULL,
    "sokoBotId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cuso_email_ask_opt_in_pkey" PRIMARY KEY ("userId","sokoBotId")
);

-- CreateIndex
CREATE INDEX "cuso_email_ask_opt_in_sokoBotId_idx" ON "cuso_email_ask_opt_in"("sokoBotId");

-- CreateIndex
CREATE UNIQUE INDEX "cuso_email_thread_userId_askKey_key" ON "cuso_email_thread"("userId", "askKey");

-- AddForeignKey
ALTER TABLE "cuso_email_ask_opt_in" ADD CONSTRAINT "cuso_email_ask_opt_in_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuso_email_ask_opt_in" ADD CONSTRAINT "cuso_email_ask_opt_in_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES "soko_bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
