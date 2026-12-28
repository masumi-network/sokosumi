SET lock_timeout = '5s';
ALTER TABLE "taskEvent" ADD COLUMN "agentName" TEXT;
RESET lock_timeout;
