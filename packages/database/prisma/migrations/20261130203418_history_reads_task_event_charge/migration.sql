-- History reads a Task's charges through the link (ticket 54, slice 4). From
-- here a Task's History amount is the sum of the debits its events are linked
-- to in `task_event_charge`, and a link that is added, changed or removed
-- refreshes its Task's History row. The column "taskEvent"."transactionId" is
-- still written and Core still reads it. No History row is rewritten here: the
-- guard below lets the bodies change only while both readings give every Task
-- the same amount.
--
-- One transaction: Prisma sends a file that holds a DO block beside other
-- statements as one query, so all of it applies or none. LOCK TABLE needs
-- that: sent alone it fails with 25P01 and nothing is applied. Every
-- statement is safe to run again. The order: the table locks, the guard, the
-- new function, its trigger (beside the old bodies it refreshes a Task to the
-- same amount), then the two bodies that read the link.
--
-- The table locks make the guard hold until the new bodies are live. SHARE on
-- "taskEvent" and `task_event_charge` first waits for every open transaction
-- that wrote a Task event or a link, so the guard reads what they committed,
-- and from then to the end of this file no event and no link is written:
-- writers of Task events wait once, readers do not. Without the locks a
-- charge of a release before #8763 (an event with its column, no link) could
-- commit after the guard had read and before the bodies changed, and its
-- amount would leave the Task at the next refresh.
--
-- The lock timeout is 1 s for the whole file, not the 5 s of other
-- migrations. While LOCK TABLE waits for an open transaction, every new
-- writer of a Task event queues behind it, so the timeout is how long a
-- writer can wait for a deploy that then gives up: at most 1 s for each of
-- the two tables. No later statement needs more. Under the locks the guard
-- and the SQL body can wait only for ACCESS EXCLUSIVE on "Transaction", and
-- CREATE TRIGGER only for another session's SHARE lock on
-- `task_event_charge`: locks the application never takes, and such a wait
-- would hold every writer of a Task event as well.
--
-- The locks do not cover "Transaction". With every event's column and link on
-- the same debit, both bodies read the same debit rows, whatever their
-- amounts, so a debit that changes beside this file changes no Task's amount
-- differently under the old bodies and the new. The guard's rule that a
-- linked debit is a spend therefore holds for the rows the guard read, not
-- for a debit that changes after. That is enough, because no statement of
-- the application changes a debit's amount: Core inserts and deletes
-- "Transaction" rows, and its only UPDATE of them clears "organizationId".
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
-- - 55P03 (lock timeout): a transaction that wrote a Task event or a link
--   stayed open for more than 1 s, or a VACUUM or ANALYZE held one of the two
--   tables that long. Nothing was applied, the timeout setting included. If
--   it times out again, find the open transaction in `pg_stat_activity`
--   before the next try.
-- - 40P01 (deadlock): a transaction that had reached the link table first and
--   then wrote a Task event (a debit's delete, where its key to the link
--   fires before its key to the event) met the table locks, and PostgreSQL
--   ended this side. Nothing was applied. PostgreSQL looks for a deadlock
--   only after `deadlock_timeout`, 1 s by default, so the lock timeout can
--   end this file first, with 55P03.
-- Each time: `pnpm exec prisma migrate resolve --rolled-back
-- 20261130203418_history_reads_task_event_charge` on the direct URL
-- (DATABASE_URL_UNPOOLED), then deploy again.
--
-- From this migration on, no Core release older than #8763 may serve on this
-- database: its charges write no link, so their amounts would be missing from
-- the Task's History row. Before such a rollback, put the two old bodies back
-- and drop the trigger and its function (the reverse SQL of this slice's pull
-- request).
SET lock_timeout = '1s';

LOCK TABLE "taskEvent", "task_event_charge" IN SHARE MODE;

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
