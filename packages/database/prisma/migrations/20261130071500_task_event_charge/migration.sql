-- A Task event's charge gets its own table in the Network (ticket 54, slice 1).
-- Additive: one unique index, one function and one empty table. No release
-- reads or writes them yet, so the previous release is unaffected. Every
-- statement is safe to run twice.
--
-- The unique index is built plainly: writers of Task events wait for it
-- (743 ms on a fork of production), readers do not.
--
-- If a lock wait passes 5 s: Prisma runs these statements one by one, so the
-- deploy fails with P3018 (55P03, "canceling statement due to lock timeout")
-- and the statements before the one that waited stay applied, for example the
-- index and the function without the table. The next deploy stops at P3009.
-- Nothing needs undoing: run `pnpm exec prisma migrate resolve --rolled-back
-- 20261130071500_task_event_charge` on the direct URL (DATABASE_URL_UNPOOLED),
-- then deploy again; the rerun skips what exists and creates the rest. Before
-- resolving, check that what exists is this file's, by definition and not by
-- name: IF NOT EXISTS skips any object that already holds the name.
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
-- event's tag refuse a wrong one. The primary key is the pair the key to the
-- event uses, so Prisma reads a one-to-one relation; with the CHECK fixing
-- "network" in each table and an event having one tag, it is still at most
-- one row per event.
CREATE TABLE IF NOT EXISTS "task_event_charge" (
  "taskEventId" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  CONSTRAINT "task_event_charge_pkey" PRIMARY KEY ("taskEventId", "network"),
  CONSTRAINT "task_event_charge_network_check" CHECK ("network" = own_network()),
  CONSTRAINT "task_event_charge_transactionId_fkey" FOREIGN KEY ("transactionId")
    REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "task_event_charge_taskEventId_network_fkey" FOREIGN KEY ("taskEventId", "network")
    REFERENCES "taskEvent"("id", "network") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "task_event_charge_transactionId_idx" ON "task_event_charge"("transactionId");

RESET lock_timeout;
