-- AlterTable
SET lock_timeout = '5s';
ALTER TABLE "connected_calendar_sync" ADD COLUMN     "changeNotifiedAt" TIMESTAMP(3),
ADD COLUMN     "changesSubscribedAt" TIMESTAMP(3);
RESET lock_timeout;
