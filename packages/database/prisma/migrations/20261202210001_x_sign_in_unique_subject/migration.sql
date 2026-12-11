CREATE UNIQUE INDEX CONCURRENTLY "account_twitter_accountId_key"
ON "account"("accountId") WHERE "providerId" = 'twitter';
