-- The functions that check or complete a write to a Network table: the
-- canonical credit cost unit (a CHECK and its trigger on `CreditCost`), a
-- Job's Project and Workspace placement, the Task x402 payment rows, and a
-- bucket's `consumedCents`. A template: see `1-guard.sql` for the contract and
-- the guard.

CREATE OR REPLACE FUNCTION @network@.canonical_credit_cost_unit(text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN BTRIM(
      $1,
      CHR(9) || CHR(10) || CHR(11) || CHR(12) || CHR(13) || CHR(32)
    ) = ''
      OR LOWER(BTRIM(
        $1,
        CHR(9) || CHR(10) || CHR(11) || CHR(12) || CHR(13) || CHR(32)
      )) = 'lovelace'
    THEN 'lovelace'
    ELSE LOWER(BTRIM(
      $1,
      CHR(9) || CHR(10) || CHR(11) || CHR(12) || CHR(13) || CHR(32)
    ))
  END
$function$;

CREATE OR REPLACE FUNCTION @network@.canonicalize_credit_cost_unit_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  NEW."unit" := @network@."canonical_credit_cost_unit"(NEW."unit");
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION @network@.complete_task_x402_payment_action_snapshot()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  completed_organization_id TEXT;
  completed_charge_id TEXT;
  completed_refund_id TEXT;
BEGIN
  IF NEW."chargedOrganizationId" IS NULL
    OR NEW."chargeTransactionId" IS NULL
    OR NEW."refundTransactionId" IS NULL
  THEN
    SELECT
      COALESCE(NEW."chargedOrganizationId", charge."organizationId"),
      COALESCE(NEW."chargeTransactionId", payment."transactionId"),
      COALESCE(NEW."refundTransactionId", payment."refundTransactionId")
    INTO
      completed_organization_id,
      completed_charge_id,
      completed_refund_id
    FROM @network@."task_x402_payment" AS payment
    INNER JOIN @network@."Transaction" AS charge
      ON charge."id" = payment."transactionId"
    WHERE payment."id" = NEW."paymentId";

    IF FOUND THEN
      NEW."chargedOrganizationId" := completed_organization_id;
      NEW."chargeTransactionId" := completed_charge_id;
      NEW."refundTransactionId" := completed_refund_id;
    ELSIF NEW."chargeTransactionId" IS NULL
      OR NEW."refundTransactionId" IS NULL
    THEN
      RAISE EXCEPTION
        'Cannot write incomplete task x402 action snapshot without its source payment';
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION @network@.enforce_job_project_workspace_placement()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."projectId" IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM shared."project" AS p
      WHERE p.id = NEW."projectId"
        AND p."workspaceId" = NEW."workspaceId"
    ) THEN
      RAISE EXCEPTION 'Job projectId must reference a project in the same workspace as workspaceId'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION @network@.normalize_task_x402_payment_replay_key()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW."caip2Network" := LOWER(NEW."caip2Network");
  NEW."asset" := LOWER(NEW."asset");
  NEW."payerAddress" := LOWER(NEW."payerAddress");
  NEW."payloadNonce" := LOWER(NEW."payloadNonce");
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION @network@.record_task_x402_payment_failure_outcome()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF NEW."status" = 'FAILED' AND NEW."refundTransactionId" IS NOT NULL THEN
    INSERT INTO @network@."task_x402_payment_action" (
      "id",
      "createdAt",
      "paymentId",
      "action",
      "operatorId",
      "reason",
      "cents",
      "amount",
      "asset",
      "caip2Network",
      "taskId",
      "agentId",
      "chargedUserId",
      "chargedOrganizationId",
      "chargeTransactionId",
      "refundTransactionId"
    )
    SELECT
      gen_random_uuid()::TEXT,
      CURRENT_TIMESTAMP,
      NEW."id",
      'failure',
      'system:x402',
      CASE
        WHEN NEW."failureReason" IN (
          'node_refused_payload',
          'node_refused_operational'
        ) THEN NEW."failureReason"
        ELSE 'legacy_node_refusal'
      END,
      CASE
        WHEN charge."amount" < 0 THEN charge."amount" * -1
        ELSE charge."amount"
      END,
      NEW."amount",
      NEW."asset",
      NEW."caip2Network",
      NEW."taskId",
      NEW."agentId",
      charge."userId",
      charge."organizationId",
      NEW."transactionId",
      NEW."refundTransactionId"
    FROM @network@."Transaction" AS charge
    WHERE charge."id" = NEW."transactionId"
    ON CONFLICT ("paymentId") WHERE "action" = 'failure' DO NOTHING;
  END IF;

  RETURN NEW;
END
$function$;

-- Created after the cutover by migration 20261221061310, already in this
-- form: it reaches its bucket table through TG_TABLE_SCHEMA, its own Network.
CREATE OR REPLACE FUNCTION @network@.credit_consumption_consumed_cents()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
    DECLARE
      add_sql CONSTANT text := format('UPDATE %I."credit_bucket" SET "consumedCents" = "consumedCents" + $1 WHERE id = $2', TG_TABLE_SCHEMA);
      from_live_bucket boolean;
    BEGIN
      IF TG_OP = 'INSERT' THEN
        EXECUTE add_sql USING NEW.amount, NEW."bucketId";
      ELSIF TG_OP = 'DELETE' THEN
        EXECUTE add_sql USING -OLD.amount, OLD."bucketId";
      ELSIF OLD."bucketId" = NEW."bucketId" THEN
        EXECUTE add_sql USING NEW.amount - OLD.amount, NEW."bucketId";
      ELSE
        -- A bucket whose id changed cascades the new id here once its own row,
        -- which keeps its total, has left the old id: nothing moves.
        EXECUTE format('SELECT EXISTS (SELECT FROM %I."credit_bucket" WHERE id = $1)', TG_TABLE_SCHEMA)
        INTO from_live_bucket USING OLD."bucketId";
        IF NOT from_live_bucket THEN
          RETURN NULL;
        END IF;
        -- A move between two buckets locks them in id order, as a spend does.
        IF OLD."bucketId" < NEW."bucketId" THEN
          EXECUTE add_sql USING -OLD.amount, OLD."bucketId";
          EXECUTE add_sql USING NEW.amount, NEW."bucketId";
        ELSE
          EXECUTE add_sql USING NEW.amount, NEW."bucketId";
          EXECUTE add_sql USING -OLD.amount, OLD."bucketId";
        END IF;
      END IF;
      RETURN NULL;
    END $function$;
