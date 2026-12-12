SET lock_timeout = '5s';
ALTER TABLE "project" ADD COLUMN "cmoChannelReviews" JSONB;
RESET lock_timeout;
