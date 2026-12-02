-- History reads a Task's charges through the link (ticket 54, slice 4). From
-- here a Task's History amount is the sum of the debits its events are linked
-- to in `task_event_charge`, and a link that is added, changed or removed
-- refreshes its Task's History row. The column "taskEvent"."transactionId" is
-- still written and Core still reads it. No History row is rewritten here: the
-- guard below lets the bodies change only while both readings give every Task
-- the same amount.
--
-- One transaction: Prisma sends a file that holds a DO block beside other
-- statements as one query, so all of it applies or none. Every statement is
-- safe to run again. The order would also be right statement by statement:
-- the guard, the new function, its trigger (beside the old bodies it
-- refreshes a Task to the same amount), then the two bodies that read the
-- link.
--
-- Precondition, checked before this migration is deployed: no Core release
-- older than #8763 has served a request for at least ten minutes (a request
-- ends within 300 s). Only such a release writes a charge without a link.
-- The guard refuses a database that already holds one, and it cannot see one
-- that commits later: a request of such a release that is still open when
-- this file runs leaves its charge out of the Task's History amount. No lock
-- closes that: the request can hold its debit before the deploy and write
-- its event after it.
-- - The detector, after the deploy and daily until the column is no longer
--   written: the guard's first count, restricted to events whose debit
--   exists. It is `charged_without_link` of the charge link's gate.
-- - The remedy: run the statement of the folder before this one again. It
--   writes the missing link, the link's trigger refreshes the Task's History
--   row, and the stored amount is the column's again.
--
-- This file takes one table lock, the one CREATE TRIGGER needs, and writes no
-- row. Readers never wait, and neither does a writer of a Task event that is
-- no charge. Right before CREATE TRIGGER the file takes SHARE ROW EXCLUSIVE
-- on `task_event_charge` with NOWAIT and holds it until the file ends, under
-- a millisecond: a charge at its link insert, and a delete of a debit, an
-- event or a Task at its key action, wait that long. CREATE OR REPLACE
-- FUNCTION locks no table.
--
-- The link table's lock is never waited for. A waiting lock request would
-- queue every later charge and every debit's delete behind it, and a charge
-- that has used most of its 5 s would fail. So the file refuses at once while
-- a transaction holds the link table (a charge between its link insert and
-- its commit, a debit's delete, a VACUUM or ANALYZE of the table), and no
-- request waits for the deploy. The lock timeout of 50 ms, not the 5 s of
-- other migrations, bounds what the other statements may wait for:
-- - What a refusal looks like: P3018 with 55P03, at once at the link table
--   or after about 50 ms elsewhere. Nothing of this file is applied, the
--   timeout setting included, and the work of the folder before this one
--   stays.
-- - The recovery: `pnpm exec prisma migrate resolve --rolled-back
--   20261201071001_history_reads_task_event_charge` on the direct URL
--   (DATABASE_URL_UNPOOLED), then deploy again.
-- - The likely cause is a VACUUM or ANALYZE of the link table that was
--   running, or a charge between its link insert and its commit: the deploy
--   is simply repeated.
--
-- The guard's rule that a linked debit is a spend holds for the rows the
-- guard read, not for a debit that changes after. With every event's column
-- and link on the same debit, both bodies read the same debit rows, whatever
-- their amounts, so such a change gives no Task another amount under the new
-- bodies than under the old. And no statement of the application changes a
-- debit's amount: Core inserts and deletes "Transaction" rows, and its only
-- UPDATE of them clears "organizationId".
--
-- If the deploy fails here with P3018:
-- - 55000 ("History cannot read task_event_charge yet"): the guard found a
--   charged Task event without an equal link (same debit, same Network tag),
--   a link whose event has no value in its column, or a link whose debit is
--   not a spend (its amount is zero or positive). Nothing was applied and the
--   previous bodies stay. The cure is data, never an edit of the guard: run
--   the statement of the folder before this one, which links every charge it
--   has evidence for, and explain each row that is still counted (an event
--   tagged `preprod`, a debit that is not a spend, a claim or an x402 payment
--   that names another debit or chain) before anything else is changed.
-- - 55P03 (lock not available): the refusal described above. Repeat the deploy.
-- Each time: the `prisma migrate resolve --rolled-back` line above, then
-- deploy again.
--
-- From this migration on, no Core release older than #8763 may serve on this
-- database: its charges write no link, so their amounts would be missing from
-- the Task's History row. Before such a rollback, put the two old bodies back
-- and drop the trigger and its function (the reverse SQL of this slice's pull
-- request).
SET lock_timeout = '50ms';

DO $guard$
DECLARE
  without_link bigint;
  without_column bigint;
  without_spend bigint;
BEGIN
  SELECT
    count(*) FILTER (WHERE e."transactionId" IS NOT NULL AND (l."taskEventId" IS NULL
      OR l."transactionId" <> e."transactionId" OR l."network" IS DISTINCT FROM e."network")),
    count(*) FILTER (WHERE l."taskEventId" IS NOT NULL AND e."transactionId" IS NULL),
    count(*) FILTER (WHERE t."amount" >= 0)
  INTO without_link, without_column, without_spend
  FROM "taskEvent" e
  LEFT JOIN "task_event_charge" l ON l."taskEventId" = e."id"
  LEFT JOIN "Transaction" t ON t."id" = l."transactionId"
  WHERE e."transactionId" IS NOT NULL OR l."taskEventId" IS NOT NULL;
  IF without_link > 0 OR without_column > 0 OR without_spend > 0 THEN
    RAISE EXCEPTION 'History cannot read task_event_charge yet: % charged Task events without an equal link, % links whose event has no charge column, % links whose debit is not a spend', without_link, without_column, without_spend
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

-- The History row is locked before the refresh: `upsert_history_task` computes
-- the amount before it waits for the row, so beside a charge of the same Task
-- that is still open a refresh without this line would store the amount from
-- before that charge.
CREATE OR REPLACE FUNCTION sync_history_from_task_event_charge()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  linked_task_id TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT "taskId" INTO linked_task_id FROM "taskEvent" WHERE "id" = OLD."taskEventId";
    IF linked_task_id IS NOT NULL THEN
      PERFORM 1 FROM "history" WHERE "kind" = 'TASK' AND "entityId" = linked_task_id FOR NO KEY UPDATE;
      PERFORM upsert_history_task(linked_task_id);
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT "taskId" INTO linked_task_id FROM "taskEvent" WHERE "id" = NEW."taskEventId";
    IF linked_task_id IS NOT NULL THEN
      PERFORM 1 FROM "history" WHERE "kind" = 'TASK' AND "entityId" = linked_task_id FOR NO KEY UPDATE;
      PERFORM upsert_history_task(linked_task_id);
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

-- The lock CREATE TRIGGER takes, without waiting: see the header.
LOCK TABLE "task_event_charge" IN SHARE ROW EXCLUSIVE MODE NOWAIT;

CREATE OR REPLACE TRIGGER history_task_event_charge_sync
  AFTER INSERT OR UPDATE OR DELETE ON "task_event_charge"
  FOR EACH ROW
  EXECUTE FUNCTION sync_history_from_task_event_charge();

CREATE OR REPLACE FUNCTION history_task_amount(task_id TEXT)
RETURNS BIGINT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(SUM(t."amount" * -1), 0)::BIGINT
  FROM "taskEvent" AS e
  JOIN "task_event_charge" AS c ON c."taskEventId" = e."id"
  JOIN "Transaction" AS t ON t."id" = c."transactionId"
  WHERE e."taskId" = task_id
    AND t."amount" < 0;
$$;

CREATE OR REPLACE FUNCTION sync_history_from_transaction()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  linked_job_id TEXT;
  linked_task_id TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT "id"
    INTO linked_job_id
    FROM "Job"
    WHERE "transactionId" = OLD."id";

    IF linked_job_id IS NOT NULL THEN
      PERFORM upsert_history_job(linked_job_id);
    END IF;

    FOR linked_task_id IN
      SELECT DISTINCT e."taskId"
      FROM "task_event_charge" AS c
      JOIN "taskEvent" AS e ON e."id" = c."taskEventId"
      WHERE c."transactionId" = OLD."id"
    LOOP
      PERFORM upsert_history_task(linked_task_id);
    END LOOP;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT "id"
    INTO linked_job_id
    FROM "Job"
    WHERE "transactionId" = NEW."id";

    IF linked_job_id IS NOT NULL THEN
      PERFORM upsert_history_job(linked_job_id);
    END IF;

    FOR linked_task_id IN
      SELECT DISTINCT e."taskId"
      FROM "task_event_charge" AS c
      JOIN "taskEvent" AS e ON e."id" = c."taskEventId"
      WHERE c."transactionId" = NEW."id"
    LOOP
      PERFORM upsert_history_task(linked_task_id);
    END LOOP;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

RESET lock_timeout;
