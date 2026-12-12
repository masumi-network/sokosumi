SET lock_timeout = '5s';
ALTER TABLE "marketing_strategy_file"
  ADD COLUMN "adReview" JSONB,
  ADD COLUMN "metaPackage" JSONB;
RESET lock_timeout;
