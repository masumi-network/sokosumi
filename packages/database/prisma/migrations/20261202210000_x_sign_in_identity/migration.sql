ALTER TABLE "account" ADD COLUMN "providerHandle" TEXT;
CREATE UNIQUE INDEX "account_twitter_accountId_key" ON "account"("accountId") WHERE "providerId" = 'twitter';
