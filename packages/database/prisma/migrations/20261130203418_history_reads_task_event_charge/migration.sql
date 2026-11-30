-- History reads a Task's charges through the link (ticket 54, slice 4). From
-- here a Task's History amount is the sum of the debits its events are linked
-- to in `task_event_charge`, and a link that is added, changed or removed
-- refreshes its Task's History row. The column "taskEvent"."transactionId" is
-- still written and Core still reads it. No History row is rewritten here: the
-- guard below lets the bodies change only while both readings give every Task
-- the same amount.
--
-- One transaction: Prisma sends a file that holds a DO block beside other
-- statements as one query, so all of it applies or none. The order would also
-- be right statement by statement: the guard, the new function, its trigger
-- (beside the old bodies it refreshes a Task to the same amount), then the two
-- bodies that read the link.
--
-- If the deploy fails here with P3018:
-- - 55000 ("History cannot read task_event_charge yet"): the guard found a
--   charged Task event without an equal link (same debit, same Network tag),
--   or a link whose event has no value in its column. Nothing was applied and
--   the previous bodies stay. The cure is data, never an edit of the guard:
--   run the statement of the folder before this one, which links every charge
--   it has evidence for, and explain each row that is still counted (an event
--   tagged `preprod`, a debit that is not a spend, a claim or an x402 payment
--   that names another debit or chain) before anything else is changed.
-- - 55P03 (lock timeout): CREATE TRIGGER waited more than 5 s for an open
--   transaction that wrote a link. Nothing was applied.
-- Either way: `pnpm exec prisma migrate resolve --rolled-back
-- 20261130203418_history_reads_task_event_charge` on the direct URL
-- (DATABASE_URL_UNPOOLED), then deploy again.
--
-- From this migration on, no Core release older than #8763 may serve on this
-- database: its charges write no link, so their amounts would be missing from
-- the Task's History row. Before such a rollback, put the two old bodies back
-- and drop the trigger and its function (the reverse SQL of this slice's pull
-- request).
SET lock_timeout = '5s';

DO $guard$
DECLARE
  without_link bigint;
  without_column bigint;
BEGIN
  SELECT
    count(*) FILTER (WHERE e."transactionId" IS NOT NULL AND (l."taskEventId" IS NULL
      OR l."transactionId" <> e."transactionId" OR l."network" IS DISTINCT FROM e."network")),
    count(*) FILTER (WHERE l."taskEventId" IS NOT NULL AND e."transactionId" IS NULL)
  INTO without_link, without_column
  FROM "taskEvent" e
  LEFT JOIN "task_event_charge" l ON l."taskEventId" = e."id"
  WHERE e."transactionId" IS NOT NULL OR l."taskEventId" IS NOT NULL;
  IF without_link > 0 OR without_column > 0 THEN
    RAISE EXCEPTION 'History cannot read task_event_charge yet: % charged Task events without an equal link, % links whose event has no charge column', without_link, without_column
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
