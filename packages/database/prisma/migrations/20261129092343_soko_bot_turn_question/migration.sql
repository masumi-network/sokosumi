-- The person's words for a chat-started turn, kept at dispatch so Recent
-- activity shows the question, not the prompt Core built around it. Older
-- rows stay null and show the stored prompt as before. A nullable column
-- without a default rewrites no row, but ADD COLUMN takes ACCESS EXCLUSIVE
-- on "soko_bot_turn", so it gives up after 5 seconds (55P03). It can run
-- again: run `prisma migrate resolve --rolled-back
-- 20261129092343_soko_bot_turn_question` on the direct URL
-- (DATABASE_URL_UNPOOLED), then deploy again.
SET lock_timeout = '5s';
ALTER TABLE "soko_bot_turn" ADD COLUMN IF NOT EXISTS "question" TEXT;
RESET lock_timeout;
