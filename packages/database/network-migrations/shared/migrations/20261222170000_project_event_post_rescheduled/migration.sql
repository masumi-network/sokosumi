-- An admin's move of a post's time is kept as a Project event (cmo-review respace).
SET lock_timeout = '5s';

-- AlterEnum
ALTER TYPE "ProjectEventKind" ADD VALUE IF NOT EXISTS 'POST_RESCHEDULED';

RESET lock_timeout;
