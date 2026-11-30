-- AlterTable
SET lock_timeout = '5s';
ALTER TABLE "user" ADD COLUMN     "feedMode" BOOLEAN NOT NULL DEFAULT false;
RESET lock_timeout;
