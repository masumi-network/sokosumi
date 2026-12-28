-- The Preprod Task page of the delegation scan reads only Preprod rows. Build
-- without blocking delegation writes. Keep this in its own migration.
CREATE INDEX CONCURRENTLY "soko_bot_delegation_preprod_id_idx" ON "soko_bot_delegation"("id") WHERE ("network" = 'preprod');
