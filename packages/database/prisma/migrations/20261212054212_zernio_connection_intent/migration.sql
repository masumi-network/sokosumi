SET lock_timeout = '5s';
-- AlterTable
ALTER TABLE "project_social_connection_intent" ADD COLUMN     "zernioConnectionId" TEXT;

RESET lock_timeout;
