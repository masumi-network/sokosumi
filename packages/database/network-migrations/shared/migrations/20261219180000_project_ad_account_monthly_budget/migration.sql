-- A Meta ad account gets its own monthly budget: the owner pays Meta directly,
-- so it no longer shares the strategy's managed (USD) ad budget. A nullable
-- column adds without rewriting the table; still wait at most 5 s for its lock.
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "project_ad_account" ADD COLUMN     "monthlyBudget" DECIMAL(12,2);

RESET lock_timeout;
