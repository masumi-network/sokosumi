-- Built concurrently so writes to soko_bot_tool_call continue during the
-- build. Alone in its file, without lock_timeout or IF NOT EXISTS
-- (docs/agents/migrations.md, Concurrent index builds).
CREATE INDEX CONCURRENTLY "soko_bot_tool_call_capability_status_turnId_idx" ON "soko_bot_tool_call"("capability", "status", "turnId", "createdAt", "id", "targetId", "updatedAt");
