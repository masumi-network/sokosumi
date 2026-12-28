SET lock_timeout = '5s';
ALTER TABLE "taskEvent" ADD COLUMN "idempotencyKey" VARCHAR(200),
ADD COLUMN "idempotencyRequestHash" VARCHAR(64);
RESET lock_timeout;
