-- A Preprod turn's history reads only Preprod turns. Build without blocking
-- turn writes. Keep this in its own migration.
CREATE INDEX CONCURRENTLY "soko_bot_turn_preprod_history_idx" ON "soko_bot_turn"("sokoBotId", "status", "createdAt" DESC) WHERE ("network" = 'preprod');
