-- Soko Bot pays only x402 resources the registry validated, so Core keeps a
-- copy of the registry's spec per X402 agent. A table of its own, so the
-- document never rides along on Agent reads. The agents sync fills it.
-- The foreign key locks Agent: wait at most 5 s, then fail and retry.
SET lock_timeout = '5s';

CREATE TABLE "AgentRegistrySpec" (
    "agentId" TEXT NOT NULL,
    "spec" JSONB,
    "specFormat" VARCHAR(32),
    "specValidatedAt" TIMESTAMP(3),
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentRegistrySpec_pkey" PRIMARY KEY ("agentId")
);

CREATE INDEX "AgentRegistrySpec_syncedAt_idx" ON "AgentRegistrySpec"("syncedAt");

ALTER TABLE "AgentRegistrySpec" ADD CONSTRAINT "AgentRegistrySpec_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
