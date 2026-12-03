-- The functions that keep `shared."history"` in step with the Network's Jobs,
-- Transactions and Task charges. A template: see `1-guard.sql` for the
-- contract and the guard.
--
-- A Job's History row belongs to its Network. `upsert_history_job` writes the
-- Network into `network` and upserts on (network, kind, entityId), the key
-- `history_network_kind_entityId_key`; it and `sync_history_from_job` delete
-- by the same three. So a Job id that exists on both Networks has one row per
-- Network, and neither copy touches the other's. Two things must hold before
-- this text is applied, and the caller's transaction owns both:
-- - the old key `history_kind_entityId_key` is dropped. While it exists it
--   refuses the second Network's row;
-- - every JOB row of `shared."history"` has its `network`. A row without one
--   is not matched here: its Job's next write would add a second row, and its
--   Job's delete would leave it behind.
--
-- Only Mainnet's Transactions count towards a Task's amount
-- (`shared.history_task_amount`), and they count through Mainnet's
-- `task_event_charge`, so only Mainnet's Transactions and links refresh a
-- Task's History row. Every Task lookup carries the condition
-- `'@network@' = 'mainnet'` for that: both loops of
-- `sync_history_from_transaction`, which find a debit's Tasks through its own
-- Network's links, and both lookups of `sync_history_from_task_event_charge`.
-- It is false in Preprod's copy, so that copy finds no Task and refreshes
-- none. Mainnet's copy needs no condition on the event's `network`: its link
-- table holds no link of a `preprod` event. Without the condition a Preprod
-- write would compute a Task's amount beside a Mainnet charge that is changing
-- it, and could store the older one. A condition on a constant, rather than a
-- second template or a block cut out of one copy: both copies stay this text
-- with one word replaced, and each reads as plain SQL.

CREATE OR REPLACE FUNCTION @network@.compute_history_job_status(job_id text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  source_job RECORD;
  latest_status TEXT;
  latest_has_input BOOLEAN;
  payment_deadline TIMESTAMP(3);
BEGIN
  SELECT
    j.*,
    p."onChainStatus"::TEXT AS "onChainStatusText",
    p."nextAction"::TEXT AS "nextActionText"
  INTO source_job
  FROM @network@."Job" AS j
  LEFT JOIN @network@."jobPurchase" AS p ON p."jobId" = j."id"
  WHERE j."id" = job_id;

  IF NOT FOUND THEN
    RETURN 'started';
  END IF;

  SELECT e."status"::TEXT, i."id" IS NOT NULL
  INTO latest_status, latest_has_input
  FROM @network@."jobEvent" AS e
  LEFT JOIN @network@."jobInput" AS i ON i."eventId" = e."id"
  WHERE e."jobId" = job_id
  ORDER BY e."createdAt" DESC, e."id" DESC
  LIMIT 1;

  IF source_job."jobType"::TEXT IN ('FREE', 'X402') THEN
    IF latest_status IS NULL THEN
      RETURN 'started';
    END IF;

    CASE latest_status
      WHEN 'INITIATED' THEN
        -- Core writes an X402 Job's terminal event right after the paid
        -- call. An INITIATED X402 Job older than 5 minutes was interrupted.
        IF source_job."jobType"::TEXT = 'X402'
            AND source_job."createdAt" < CURRENT_TIMESTAMP - INTERVAL '5 minutes' THEN
          RETURN 'failed';
        END IF;
        RETURN 'processing';
      WHEN 'AWAITING_PAYMENT' THEN RETURN 'failed';
      WHEN 'AWAITING_INPUT' THEN
        IF latest_has_input THEN
          RETURN 'processing';
        END IF;
        RETURN 'input_required';
      WHEN 'RUNNING' THEN RETURN 'processing';
      WHEN 'COMPLETED' THEN RETURN 'completed';
      WHEN 'FAILED' THEN RETURN 'failed';
      ELSE RETURN 'failed';
    END CASE;
  END IF;

  IF source_job."refundedTransactionId" IS NOT NULL THEN
    RETURN 'refund_resolved';
  END IF;

  IF source_job."onChainStatusText" IS NULL
    AND source_job."nextActionText" IS NULL THEN
    payment_deadline := COALESCE(source_job."payByTime", source_job."createdAt");

    IF payment_deadline < CURRENT_TIMESTAMP - INTERVAL '10 minutes' THEN
      RETURN 'payment_failed';
    END IF;

    RETURN 'payment_pending';
  END IF;

  IF source_job."nextActionText" IN (
    'FUNDS_LOCKING_INITIATED',
    'FUNDS_LOCKING_REQUESTED'
  ) THEN
    RETURN 'payment_pending';
  END IF;

  IF source_job."nextActionText" IN (
    'SET_REFUND_REQUESTED_INITIATED',
    'SET_REFUND_REQUESTED_REQUESTED',
    'UNSET_REFUND_REQUESTED_INITIATED',
    'UNSET_REFUND_REQUESTED_REQUESTED'
  ) THEN
    RETURN 'refund_pending';
  END IF;

  IF latest_status IS NULL THEN
    RETURN 'started';
  END IF;

  IF source_job."onChainStatusText" IS NULL THEN
    RETURN 'payment_pending';
  END IF;

  CASE source_job."onChainStatusText"
    WHEN 'FUNDS_LOCKED' THEN
      CASE latest_status
        WHEN 'INITIATED' THEN RETURN 'payment_pending';
        WHEN 'AWAITING_PAYMENT' THEN RETURN 'payment_pending';
        WHEN 'AWAITING_INPUT' THEN
          IF latest_has_input THEN
            RETURN 'processing';
          END IF;
          RETURN 'input_required';
        WHEN 'COMPLETED' THEN RETURN 'completed';
        WHEN 'FAILED' THEN RETURN 'failed';
        ELSE
          IF source_job."externalDisputeUnlockTime" IS NOT NULL
            AND source_job."externalDisputeUnlockTime" < CURRENT_TIMESTAMP - INTERVAL '10 minutes' THEN
            RETURN 'failed';
          END IF;

          IF source_job."submitResultTime" IS NOT NULL
            AND source_job."submitResultTime" < CURRENT_TIMESTAMP - INTERVAL '10 minutes' THEN
            RETURN 'result_pending';
          END IF;

          RETURN 'processing';
      END CASE;
    WHEN 'RESULT_SUBMITTED', 'WITHDRAW_AUTHORIZED' THEN
      IF latest_status = 'COMPLETED' THEN
        RETURN 'completed';
      END IF;
      RETURN 'result_pending';
    WHEN 'FUNDS_WITHDRAWN' THEN
      IF latest_status = 'COMPLETED' THEN
        RETURN 'completed';
      END IF;
      RETURN 'failed';
    WHEN 'FUNDS_OR_DATUM_INVALID' THEN RETURN 'payment_failed';
    WHEN 'REFUND_REQUESTED', 'REFUND_AUTHORIZED' THEN RETURN 'refund_pending';
    WHEN 'REFUND_WITHDRAWN' THEN RETURN 'refund_resolved';
    WHEN 'DISPUTED' THEN RETURN 'dispute_pending';
    WHEN 'DISPUTED_WITHDRAWN' THEN RETURN 'dispute_resolved';
    ELSE RETURN 'payment_pending';
  END CASE;
END;
$function$;

CREATE OR REPLACE FUNCTION @network@.history_job_amount(job_id text)
 RETURNS bigint
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(ABS(t."amount"), 0)::BIGINT
  FROM @network@."Job" AS j
  LEFT JOIN @network@."Transaction" AS t ON t."id" = j."transactionId"
  WHERE j."id" = job_id;
$function$;

CREATE OR REPLACE FUNCTION @network@.sync_history_from_job()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM shared."history"
    WHERE "kind" = 'JOB'::shared."HistoryKind"
      AND "entityId" = OLD."id"
      AND "network" = '@network@';
    RETURN OLD;
  END IF;

  PERFORM @network@.upsert_history_job(NEW."id");
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION @network@.sync_history_from_job_event()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM @network@.upsert_history_job(OLD."jobId");
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM @network@.upsert_history_job(NEW."jobId");
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION @network@.sync_history_from_job_input()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  linked_job_id TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT e."jobId"
    INTO linked_job_id
    FROM @network@."jobEvent" AS e
    WHERE e."id" = OLD."eventId";

    IF linked_job_id IS NOT NULL THEN
      PERFORM @network@.upsert_history_job(linked_job_id);
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT e."jobId"
    INTO linked_job_id
    FROM @network@."jobEvent" AS e
    WHERE e."id" = NEW."eventId";

    IF linked_job_id IS NOT NULL THEN
      PERFORM @network@.upsert_history_job(linked_job_id);
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION @network@.sync_history_from_job_purchase()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM @network@.upsert_history_job(OLD."jobId");
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM @network@.upsert_history_job(NEW."jobId");
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION @network@.sync_history_from_task_event_charge()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  linked_task_id TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT "taskId" INTO linked_task_id FROM shared."taskEvent" WHERE "id" = OLD."taskEventId" AND '@network@' = 'mainnet';
    IF linked_task_id IS NOT NULL THEN
      PERFORM 1 FROM shared."history" WHERE "kind" = 'TASK' AND "entityId" = linked_task_id FOR NO KEY UPDATE;
      PERFORM shared.upsert_history_task(linked_task_id);
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT "taskId" INTO linked_task_id FROM shared."taskEvent" WHERE "id" = NEW."taskEventId" AND '@network@' = 'mainnet';
    IF linked_task_id IS NOT NULL THEN
      PERFORM 1 FROM shared."history" WHERE "kind" = 'TASK' AND "entityId" = linked_task_id FOR NO KEY UPDATE;
      PERFORM shared.upsert_history_task(linked_task_id);
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION @network@.sync_history_from_transaction()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  linked_job_id TEXT;
  linked_task_id TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT "id"
    INTO linked_job_id
    FROM @network@."Job"
    WHERE "transactionId" = OLD."id";

    IF linked_job_id IS NOT NULL THEN
      PERFORM @network@.upsert_history_job(linked_job_id);
    END IF;

    FOR linked_task_id IN
      SELECT DISTINCT e."taskId"
      FROM @network@."task_event_charge" AS c
      JOIN shared."taskEvent" AS e ON e."id" = c."taskEventId"
      WHERE c."transactionId" = OLD."id"
        AND '@network@' = 'mainnet'
    LOOP
      PERFORM shared.upsert_history_task(linked_task_id);
    END LOOP;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT "id"
    INTO linked_job_id
    FROM @network@."Job"
    WHERE "transactionId" = NEW."id";

    IF linked_job_id IS NOT NULL THEN
      PERFORM @network@.upsert_history_job(linked_job_id);
    END IF;

    FOR linked_task_id IN
      SELECT DISTINCT e."taskId"
      FROM @network@."task_event_charge" AS c
      JOIN shared."taskEvent" AS e ON e."id" = c."taskEventId"
      WHERE c."transactionId" = NEW."id"
        AND '@network@' = 'mainnet'
    LOOP
      PERFORM shared.upsert_history_task(linked_task_id);
    END LOOP;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION @network@.upsert_history_job(job_id text)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
  source_job RECORD;
BEGIN
  SELECT j.*, a."name" AS "agentName"
  INTO source_job
  FROM @network@."Job" AS j
  LEFT JOIN @network@."Agent" AS a ON a."id" = j."agentId"
  WHERE j."id" = job_id;

  IF NOT FOUND THEN
    DELETE FROM shared."history"
    WHERE "kind" = 'JOB'::shared."HistoryKind"
      AND "entityId" = job_id
      AND "network" = '@network@';
    RETURN;
  END IF;

  INSERT INTO shared."history" (
    "id",
    "kind",
    "entityId",
    "userId",
    "workspaceId",
    "organizationId",
    "title",
    "description",
    "status",
    "sortAt",
    "amount",
    "projectId",
    "agentId",
    "coworkerId",
    "bucketSlug",
    "archivedAt",
    "network"
  )
  VALUES (
    gen_random_uuid()::TEXT,
    'JOB'::shared."HistoryKind",
    source_job."id",
    source_job."ownerId",
    source_job."workspaceId",
    source_job."organizationId",
    COALESCE(source_job."name", source_job."agentName", 'Untitled job'),
    NULL,
    @network@.compute_history_job_status(source_job."id"),
    source_job."createdAt",
    @network@.history_job_amount(source_job."id"),
    source_job."projectId",
    source_job."agentId",
    NULL,
    NULL,
    NULL,
    '@network@'
  )
  ON CONFLICT ("network", "kind", "entityId") DO UPDATE
  SET
    "userId" = EXCLUDED."userId",
    "workspaceId" = EXCLUDED."workspaceId",
    "organizationId" = EXCLUDED."organizationId",
    "title" = EXCLUDED."title",
    "description" = EXCLUDED."description",
    "status" = EXCLUDED."status",
    "sortAt" = EXCLUDED."sortAt",
    "amount" = EXCLUDED."amount",
    "projectId" = EXCLUDED."projectId",
    "agentId" = EXCLUDED."agentId",
    "coworkerId" = EXCLUDED."coworkerId",
    "bucketSlug" = EXCLUDED."bucketSlug",
    "archivedAt" = EXCLUDED."archivedAt";
END;
$function$;
