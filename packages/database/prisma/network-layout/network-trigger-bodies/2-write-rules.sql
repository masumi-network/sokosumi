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
-- It also runs as credit_bucket_id_fixed, refusing a bucket id change.
CREATE OR REPLACE FUNCTION @network@.credit_consumption_consumed_cents()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
    BEGIN
      IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'Updating %.% is refused: credit_bucket."consumedCents" follows inserts and deletes of consumptions only', TG_TABLE_NAME,
          CASE TG_TABLE_NAME WHEN 'credit_bucket' THEN 'id' ELSE 'amount or "bucketId"' END
          USING ERRCODE = 'feature_not_supported',
            HINT = 'Delete the consumption and insert a corrected one.';
      END IF;
      EXECUTE format('UPDATE %I."credit_bucket" SET "consumedCents" = "consumedCents" + $1 WHERE id = $2', TG_TABLE_SCHEMA)
      USING CASE TG_OP WHEN 'INSERT' THEN NEW.amount ELSE -OLD.amount END,
        CASE TG_OP WHEN 'INSERT' THEN NEW."bucketId" ELSE OLD."bucketId" END;
      RETURN NULL;
    END $function$;
