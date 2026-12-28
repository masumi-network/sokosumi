-- CMO recovery emails are on by default. A constant default adds the column
-- without rewriting the table; still wait at most 5 s for its lock, then fail.
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "user" ADD COLUMN     "cmoRecoveryEmailsOptIn" BOOLEAN NOT NULL DEFAULT true;

RESET lock_timeout;
