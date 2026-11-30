-- A Task event's charge gets its own table in the Network (ticket 54, slice 1).
-- Additive: one unique index, one function and one empty table. No release
-- reads or writes them yet, so the previous release is unaffected. Every
-- statement is safe to run twice.
--
-- The unique index is built plainly: writers of Task events wait for it
-- (743 ms on a fork of production), readers do not.
SET lock_timeout = '5s';

-- The target of the link's key: an event's id with its Network tag.
CREATE UNIQUE INDEX IF NOT EXISTS "taskEvent_id_network_key" ON "taskEvent"("id", "network");

-- The Network this schema's tables belong to. On the three-schema layout each
-- Network schema holds its own copy, returning its own name.
CREATE OR REPLACE FUNCTION own_network() RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $function$ SELECT 'mainnet'::text $function$;

-- One row per charged Task event: the debit it paid with. "network" has no
-- default: a writer names its Network, and the CHECK and the key to the
-- event's tag refuse a wrong one.
CREATE TABLE IF NOT EXISTS "task_event_charge" (
  "taskEventId" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  CONSTRAINT "task_event_charge_pkey" PRIMARY KEY ("taskEventId"),
  CONSTRAINT "task_event_charge_network_check" CHECK ("network" = own_network()),
  CONSTRAINT "task_event_charge_transactionId_fkey" FOREIGN KEY ("transactionId")
    REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "task_event_charge_taskEventId_network_fkey" FOREIGN KEY ("taskEventId", "network")
    REFERENCES "taskEvent"("id", "network") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "task_event_charge_transactionId_idx" ON "task_event_charge"("transactionId");

RESET lock_timeout;
