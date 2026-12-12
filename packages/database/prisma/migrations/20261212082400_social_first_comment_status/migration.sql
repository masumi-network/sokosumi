SET lock_timeout = '5s';
ALTER TABLE "social_post" ADD COLUMN "firstCommentStatus" TEXT;
RESET lock_timeout;
