SET lock_timeout = '5s';
ALTER TABLE "seo_connection" ADD COLUMN "keyCiphertext" TEXT,
ADD COLUMN "keyId" TEXT;
RESET lock_timeout;
