-- A Mailbox tells its assignee and its note authors what waits on them.
SET lock_timeout = '5s';

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'MAILBOX';

RESET lock_timeout;
