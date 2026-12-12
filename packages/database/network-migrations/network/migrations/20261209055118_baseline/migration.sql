DO $guard$ BEGIN IF current_schema() NOT IN ('mainnet', 'preprod') OR current_schema() IS NULL THEN RAISE EXCEPTION 'expected a Network schema'; END IF; END $guard$;

SET check_function_bodies = off;

CREATE TYPE "AgentEntryType" AS ENUM ('STANDARD', 'OPEN_API', 'X402', 'UNKNOWN');

CREATE TYPE "AgentJobStatus" AS ENUM ('AWAITING_PAYMENT', 'AWAITING_INPUT', 'RUNNING', 'COMPLETED', 'FAILED', 'INITIATED');

CREATE TYPE "AgentStatus" AS ENUM ('ONLINE', 'OFFLINE', 'DEREGISTERED', 'INVALID');

CREATE TYPE "BlobStatus" AS ENUM ('PENDING', 'READY', 'FAILED');

CREATE TYPE "CreditBucketReferenceType" AS ENUM ('STRIPE_TOPUP', 'STRIPE_FREE', 'STRIPE_SUBSCRIPTION_PERIOD', 'REFUND', 'ENTERPRISE_PERIOD', 'ENTERPRISE_TOP_UP', 'SIGNUP_BONUS', 'FREE', 'POLAR_SUBSCRIPTION_MONTH', 'PROJECT_TOP_UP', 'CMO_TESTER_CREDITS');

CREATE TYPE "JobType" AS ENUM ('FREE', 'PAID', 'X402');

CREATE TYPE "NextJobAction" AS ENUM ('NONE', 'IGNORE', 'WAITING_FOR_MANUAL_ACTION', 'WAITING_FOR_EXTERNAL_ACTION', 'FUNDS_LOCKING_REQUESTED', 'FUNDS_LOCKING_INITIATED', 'SET_REFUND_REQUESTED_REQUESTED', 'SET_REFUND_REQUESTED_INITIATED', 'UNSET_REFUND_REQUESTED_REQUESTED', 'UNSET_REFUND_REQUESTED_INITIATED', 'WITHDRAW_REFUND_REQUESTED', 'WITHDRAW_REFUND_INITIATED', 'AUTHORIZE_WITHDRAWAL_REQUESTED', 'AUTHORIZE_WITHDRAWAL_INITIATED');

CREATE TYPE "NextJobActionErrorType" AS ENUM ('NETWORK_ERROR', 'INSUFFICIENT_FUNDS', 'UNKNOWN');

CREATE TYPE "OnChainJobStatus" AS ENUM ('FUNDS_LOCKED', 'FUNDS_OR_DATUM_INVALID', 'FUNDS_WITHDRAWN', 'RESULT_SUBMITTED', 'WITHDRAW_AUTHORIZED', 'REFUND_REQUESTED', 'REFUND_AUTHORIZED', 'REFUND_WITHDRAWN', 'DISPUTED', 'DISPUTED_WITHDRAWN');

CREATE TYPE "OnChainTransactionStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');

CREATE TYPE "PaymentType" AS ENUM ('WEB3_CARDANO_V1', 'WEB3_CARDANO_V2', 'NONE', 'UNKNOWN');

CREATE TYPE "PricingType" AS ENUM ('FIXED', 'FREE', 'UNKNOWN', 'DYNAMIC');

CREATE TYPE "RiskClassification" AS ENUM ('MINIMAL', 'LIMITED', 'HIGH', 'UNACCEPTABLE');

CREATE TYPE "SokoBotScheduleRunStatus" AS ENUM ('PENDING', 'CLAIMED', 'RUNNING', 'COMPLETED', 'FAILED', 'DEAD_LETTER');

CREATE TYPE "TaskPaymentClaimStatus" AS ENUM ('PENDING', 'PURCHASED', 'REFUNDED');

CREATE TYPE "TaskX402PaymentRefundKind" AS ENUM ('NODE_REFUSAL', 'OPERATOR_GOODWILL', 'OPERATOR_RESOLVE');

CREATE TYPE "TaskX402PaymentStatus" AS ENUM ('PENDING', 'VERIFIED', 'FAILED', 'REFUNDED');

CREATE TABLE "Agent" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "blockchainIdentifier" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "apiBaseUrl" text,
  "capabilityName" text,
  "capabilityVersion" text,
  "authorName" text,
  "authorContactEmail" text,
  "authorContactOther" text,
  "authorOrganization" text,
  "legalPrivacyPolicy" text,
  "legalTerms" text,
  "legalOther" text,
  "lastUptimeCheck" timestamp(3) without time zone NOT NULL,
  "uptimeCount" integer NOT NULL,
  "uptimeCheckCount" integer NOT NULL,
  "image" text,
  "metadataVersion" integer DEFAULT 1 NOT NULL,
  "pricingId" text NOT NULL,
  "status" "AgentStatus" DEFAULT 'ONLINE'::"AgentStatus" NOT NULL,
  "isShown" boolean NOT NULL,
  "riskClassification" "RiskClassification" DEFAULT 'MINIMAL'::"RiskClassification" NOT NULL,
  "paymentType" "PaymentType" DEFAULT 'WEB3_CARDANO_V1'::"PaymentType" NOT NULL,
  "authorImage" text,
  "summary" text,
  "icon" text,
  "legalDpa" text,
  "jobCount" integer DEFAULT 0 NOT NULL,
  "openApiSpecUrl" text,
  "supersededByAgentIdentifier" text,
  "type" "AgentEntryType" DEFAULT 'STANDARD'::"AgentEntryType" NOT NULL,
  "x402ResourcesUrl" text,
  "registryIdentity" text,
  "registryVersion" integer DEFAULT 0 NOT NULL,
  "summaryDeclinedAt" timestamp(3) without time zone
);

CREATE TABLE "AgentFixedPricing" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "AgentMetadataOverride" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "agentId" text NOT NULL,
  "name" text,
  "description" text,
  "apiBaseUrl" text,
  "capabilityName" text,
  "capabilityVersion" text,
  "authorName" text,
  "authorImage" text,
  "authorContactEmail" text,
  "authorContactOther" text,
  "authorOrganization" text,
  "legalPrivacyPolicy" text,
  "legalDpa" text,
  "legalTerms" text,
  "legalOther" text,
  "image" text
);

CREATE TABLE "AgentPaymentSource" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "agentId" text NOT NULL,
  "sourceIndex" integer NOT NULL,
  "chain" text NOT NULL,
  "network" text NOT NULL,
  "paymentSourceType" text,
  "address" text NOT NULL,
  "payTo" text,
  "scheme" text,
  "resource" text,
  "pricingType" "PricingType" NOT NULL
);

CREATE TABLE "AgentPaymentSourceAmount" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "paymentSourceId" text NOT NULL,
  "unit" text NOT NULL,
  "amount" bigint NOT NULL,
  "decimals" integer
);

CREATE TABLE "AgentPricing" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "pricingType" "PricingType" NOT NULL,
  "agentFixedPricingId" text
);

CREATE TABLE "AgentRegistrySpec" (
  "agentId" text NOT NULL,
  "spec" jsonb,
  "specFormat" character varying(32),
  "specValidatedAt" timestamp(3) without time zone,
  "syncedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "Category" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "description" text,
  "image" text,
  "styles" text,
  "priority" integer NOT NULL,
  "icon" text
);

CREATE TABLE "CreditCost" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "unit" text NOT NULL,
  "centsPerUnit" bigint NOT NULL
);

CREATE TABLE "ExampleOutput" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "name" text NOT NULL,
  "mimeType" text NOT NULL,
  "url" text NOT NULL,
  "agentId" text,
  "metadataOverrideId" text
);

CREATE TABLE "Job" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "ownerId" text,
  "agentId" text NOT NULL,
  "agentJobId" text NOT NULL,
  "blockchainIdentifier" text,
  "submitResultTime" timestamp(3) without time zone,
  "unlockTime" timestamp(3) without time zone,
  "externalDisputeUnlockTime" timestamp(3) without time zone,
  "sellerVkey" text,
  "identifierFromPurchaser" text,
  "transactionId" text,
  "refundedTransactionId" text,
  "name" text,
  "payByTime" timestamp(3) without time zone,
  "organizationId" text,
  "jobType" "JobType" NOT NULL,
  "taskId" text,
  "workspaceId" uuid NOT NULL,
  "projectId" uuid,
  "agentBlockchainIdentifier" text,
  "agentApiBaseUrl" text,
  "paymentSourceType" text,
  "supportedPaymentSourceIndex" integer,
  "purchaseAmounts" jsonb,
  "purchaseAmountMatchRequired" boolean DEFAULT false NOT NULL,
  "creatorUserId" text,
  "creatorCoworkerId" text,
  "creatorSokoBotId" uuid,
  "x402IdempotencyKey" character varying(300),
  "x402AttemptId" character varying(100),
  "x402UnsettledAt" timestamp(3) without time zone,
  "x402SettlementTxHash" character varying(66)
);

CREATE TABLE "Tag" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "name" text NOT NULL
);

CREATE TABLE "Transaction" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "amount" bigint NOT NULL,
  "userId" text,
  "organizationId" text
);

CREATE TABLE "UnitValue" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "unit" text NOT NULL,
  "amount" bigint NOT NULL,
  "agentFixedPricingId" text,
  "paymentRequestId" text,
  "purchaseRequestId" text
);

CREATE TABLE "UserAgentRating" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "rating" integer NOT NULL,
  "userId" text NOT NULL,
  "agentId" text NOT NULL,
  "comment" text,
  "isHidden" boolean DEFAULT false NOT NULL
);

CREATE TABLE "_AgentCategory" (
  "A" text NOT NULL,
  "B" text NOT NULL
);

CREATE TABLE "_AgentMetadataOverrideToTag" (
  "A" text NOT NULL,
  "B" text NOT NULL
);

CREATE TABLE "_AgentTag" (
  "A" text NOT NULL,
  "B" text NOT NULL
);

CREATE TABLE "blob" (
  "id" text NOT NULL,
  "fileUrl" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "name" text,
  "size" bigint,
  "mimeType" text,
  "sourceUrl" text NOT NULL,
  "status" "BlobStatus" NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "eventId" text NOT NULL
);

CREATE TABLE "coworker_usage" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "idempotencyKey" text NOT NULL,
  "referenceId" text,
  "coworkerId" text NOT NULL,
  "userId" text NOT NULL,
  "organizationId" text,
  "cents" bigint NOT NULL,
  "transactionId" text NOT NULL
);

CREATE TABLE "credit_bucket" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "amount" bigint NOT NULL,
  "expiresAt" timestamp(3) without time zone,
  "referenceId" text,
  "referenceType" "CreditBucketReferenceType",
  "sourceTransactionId" text NOT NULL,
  "userId" text,
  "organizationId" text,
  "activatesAt" timestamp(3) without time zone,
  "referenceNote" text,
  "projectId" uuid
);

CREATE TABLE "credit_consumption" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "amount" bigint NOT NULL,
  "bucketId" text NOT NULL,
  "transactionId" text NOT NULL
);

CREATE TABLE "jobEvent" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "jobId" text NOT NULL,
  "status" "AgentJobStatus" DEFAULT 'AWAITING_PAYMENT'::"AgentJobStatus" NOT NULL,
  "inputSchema" text,
  "result" text,
  "statusHash" text
);

CREATE TABLE "jobInput" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "input" text NOT NULL,
  "inputHash" text,
  "signature" text,
  "eventId" text NOT NULL
);

CREATE TABLE "jobPurchase" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "externalId" text NOT NULL,
  "jobId" text NOT NULL,
  "onChainStatus" "OnChainJobStatus",
  "onChainTransactionHash" text,
  "onChainTransactionStatus" "OnChainTransactionStatus",
  "resultHash" text,
  "nextAction" "NextJobAction" DEFAULT 'NONE'::"NextJobAction" NOT NULL,
  "nextActionErrorType" "NextJobActionErrorType",
  "nextActionErrorNote" text,
  "errorNote" text,
  "errorNoteKey" text
);

CREATE TABLE "link" (
  "id" text NOT NULL,
  "url" text NOT NULL,
  "title" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "eventId" text NOT NULL
);

CREATE TABLE "soko_bot_delegation_job" (
  "delegationId" uuid NOT NULL,
  "network" text NOT NULL,
  "jobId" text NOT NULL
);

CREATE TABLE "soko_bot_schedule" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "requestedByUserId" text,
  "workspaceId" uuid NOT NULL,
  "name" text NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "timezone" text NOT NULL,
  "cronExpression" text NOT NULL,
  "prompt" text NOT NULL,
  "legacyScheduleId" text,
  "nextRunAt" timestamp(3) without time zone NOT NULL,
  "lastRunAt" timestamp(3) without time zone,
  "consecutiveFailures" integer DEFAULT 0 NOT NULL,
  "systemKey" text,
  "runOnce" boolean DEFAULT false NOT NULL,
  "capabilityNames" text[] DEFAULT ARRAY[]::text[],
  "jobId" text,
  "taskId" text,
  "authority" jsonb,
  "completedRuns" integer DEFAULT 0 NOT NULL,
  "network" text,
  "preprodGeneration" integer
);

CREATE TABLE "soko_bot_schedule_run" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "scheduleId" uuid NOT NULL,
  "turnId" uuid,
  "scheduledFor" timestamp(3) without time zone NOT NULL,
  "status" "SokoBotScheduleRunStatus" DEFAULT 'PENDING'::"SokoBotScheduleRunStatus" NOT NULL,
  "attempt" integer DEFAULT 0 NOT NULL,
  "leaseToken" text,
  "leaseExpiresAt" timestamp(3) without time zone,
  "errorKind" text,
  "errorDetail" text,
  "completedAt" timestamp(3) without time zone,
  "prompt" text
);

CREATE TABLE "soko_bot_schedule_run_change" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "scheduleId" uuid NOT NULL,
  "originalAt" timestamp(3) without time zone NOT NULL,
  "scheduledAt" timestamp(3) without time zone
);

CREATE TABLE "soko_bot_usage" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "idempotencyKey" text NOT NULL,
  "referenceId" text,
  "sokoBotId" uuid NOT NULL,
  "userId" text,
  "organizationId" text,
  "cents" bigint NOT NULL,
  "transactionId" text NOT NULL
);

CREATE TABLE "task_event_charge" (
  "taskEventId" text NOT NULL,
  "network" text NOT NULL,
  "transactionId" text NOT NULL
);

CREATE TABLE "task_payment_claim" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "network" text NOT NULL,
  "blockchainIdentifier" text NOT NULL,
  "purchasePayload" jsonb NOT NULL,
  "status" "TaskPaymentClaimStatus" DEFAULT 'PENDING'::"TaskPaymentClaimStatus" NOT NULL,
  "externalPurchaseId" text,
  "failureReason" text,
  "attemptCount" integer DEFAULT 0 NOT NULL,
  "lastAttemptAt" timestamp(3) without time zone,
  "nextAttemptAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "processingStartedAt" timestamp(3) without time zone,
  "processingToken" text,
  "taskEventId" text,
  "transactionId" text NOT NULL,
  "refundTransactionId" text,
  "reviewRequiredAt" timestamp(3) without time zone
);

CREATE TABLE "task_payment_claim_action" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "claimId" text NOT NULL,
  "action" text NOT NULL,
  "operatorId" text NOT NULL,
  "reason" text NOT NULL
);

CREATE TABLE "task_x402_payment" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "idempotencyKey" character varying(200) NOT NULL,
  "status" "TaskX402PaymentStatus" DEFAULT 'PENDING'::"TaskX402PaymentStatus" NOT NULL,
  "caip2Network" character varying(64) NOT NULL,
  "asset" character varying(128) NOT NULL,
  "amount" text NOT NULL,
  "payTo" text NOT NULL,
  "attemptId" text,
  "failureReason" text,
  "payerAddress" character varying(42),
  "payloadNonce" character varying(66),
  "paymentPayloadHash" text,
  "validBefore" timestamp(3) without time zone,
  "taskId" text NOT NULL,
  "agentId" text NOT NULL,
  "taskEventId" text,
  "transactionId" text NOT NULL,
  "refundTransactionId" text,
  "xPaymentHeader" text,
  "signAttemptCount" integer DEFAULT 0 NOT NULL,
  "processingAt" timestamp(3) without time zone,
  "refundKind" "TaskX402PaymentRefundKind",
  "demandFingerprint" character varying(64),
  "signRiskExpiresAt" timestamp(3) without time zone
);

CREATE TABLE "task_x402_payment_action" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "paymentId" text NOT NULL,
  "action" text NOT NULL,
  "operatorId" text NOT NULL,
  "reason" character varying(500) NOT NULL,
  "cents" bigint NOT NULL,
  "amount" text NOT NULL,
  "asset" character varying(128) NOT NULL,
  "caip2Network" character varying(64) NOT NULL,
  "taskId" text NOT NULL,
  "agentId" text NOT NULL,
  "chargedUserId" text NOT NULL,
  "chargedOrganizationId" text,
  "chargeTransactionId" text,
  "refundTransactionId" text
);

DO $network_bodies$ BEGIN EXECUTE replace($network_template$-- The functions that check or complete a write to a Network table: the
-- canonical credit cost unit (a CHECK and its trigger on `CreditCost`), a
-- Job's Project and Workspace placement, and the Task x402 payment rows. A
-- template: see `1-guard.sql` for the contract and the guard.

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
$network_template$, '@network@', current_schema()); END $network_bodies$;

RESET check_function_bodies;

ALTER TABLE "Agent" ADD CONSTRAINT "Agent_pkey" PRIMARY KEY (id);

ALTER TABLE "AgentFixedPricing" ADD CONSTRAINT "AgentFixedPricing_pkey" PRIMARY KEY (id);

ALTER TABLE "AgentMetadataOverride" ADD CONSTRAINT "AgentMetadataOverride_pkey" PRIMARY KEY (id);

ALTER TABLE "AgentPaymentSource" ADD CONSTRAINT "AgentPaymentSource_pkey" PRIMARY KEY (id);

ALTER TABLE "AgentPaymentSourceAmount" ADD CONSTRAINT "AgentPaymentSourceAmount_pkey" PRIMARY KEY (id);

ALTER TABLE "AgentPricing" ADD CONSTRAINT "AgentPricing_pkey" PRIMARY KEY (id);

ALTER TABLE "AgentRegistrySpec" ADD CONSTRAINT "AgentRegistrySpec_pkey" PRIMARY KEY ("agentId");

ALTER TABLE "Category" ADD CONSTRAINT "Category_pkey" PRIMARY KEY (id);

ALTER TABLE "CreditCost" ADD CONSTRAINT "CreditCost_pkey" PRIMARY KEY (id);

ALTER TABLE "CreditCost" ADD CONSTRAINT "credit_cost_unit_canonical_chk" CHECK (unit = canonical_credit_cost_unit(unit));

ALTER TABLE "ExampleOutput" ADD CONSTRAINT "ExampleOutput_pkey" PRIMARY KEY (id);

ALTER TABLE "Job" ADD CONSTRAINT "Job_creator_at_most_one_check" CHECK ((("creatorUserId" IS NOT NULL)::integer + ("creatorCoworkerId" IS NOT NULL)::integer + ("creatorSokoBotId" IS NOT NULL)::integer) <= 1);

ALTER TABLE "Job" ADD CONSTRAINT "Job_pkey" PRIMARY KEY (id);

ALTER TABLE "Job" ADD CONSTRAINT "Job_supportedPaymentSourceIndex_check" CHECK ("supportedPaymentSourceIndex" IS NULL OR "supportedPaymentSourceIndex" >= 0 AND "supportedPaymentSourceIndex" <= 24);

ALTER TABLE "Job" ADD CONSTRAINT "free_job_no_blockchain" CHECK ("jobType" <> 'FREE'::"JobType" OR "blockchainIdentifier" IS NULL AND "payByTime" IS NULL AND "submitResultTime" IS NULL AND "unlockTime" IS NULL AND "externalDisputeUnlockTime" IS NULL AND "sellerVkey" IS NULL AND "identifierFromPurchaser" IS NULL AND "transactionId" IS NULL);

ALTER TABLE "Job" ADD CONSTRAINT "paid_job_blockchain_required" CHECK ("jobType" <> 'PAID'::"JobType" OR "blockchainIdentifier" IS NOT NULL AND "payByTime" IS NOT NULL AND "submitResultTime" IS NOT NULL AND "unlockTime" IS NOT NULL AND "externalDisputeUnlockTime" IS NOT NULL AND "sellerVkey" IS NOT NULL AND "identifierFromPurchaser" IS NOT NULL AND "transactionId" IS NOT NULL);

ALTER TABLE "Tag" ADD CONSTRAINT "Tag_pkey" PRIMARY KEY (id);

ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_pkey" PRIMARY KEY (id);

ALTER TABLE "UnitValue" ADD CONSTRAINT "UnitValue_pkey" PRIMARY KEY (id);

ALTER TABLE "UserAgentRating" ADD CONSTRAINT "UserAgentRating_comment_length_check" CHECK (comment IS NULL OR length(comment) <= 1000);

ALTER TABLE "UserAgentRating" ADD CONSTRAINT "UserAgentRating_pkey" PRIMARY KEY (id);

ALTER TABLE "UserAgentRating" ADD CONSTRAINT "UserAgentRating_rating_check" CHECK (rating >= 1 AND rating <= 5);

ALTER TABLE "_AgentCategory" ADD CONSTRAINT "_AgentCategory_AB_pkey" PRIMARY KEY ("A", "B");

ALTER TABLE "_AgentMetadataOverrideToTag" ADD CONSTRAINT "_AgentMetadataOverrideToTag_AB_pkey" PRIMARY KEY ("A", "B");

ALTER TABLE "_AgentTag" ADD CONSTRAINT "_AgentTag_AB_pkey" PRIMARY KEY ("A", "B");

ALTER TABLE "blob" ADD CONSTRAINT "blob_pkey" PRIMARY KEY (id);

ALTER TABLE "coworker_usage" ADD CONSTRAINT "coworker_usage_pkey" PRIMARY KEY (id);

ALTER TABLE "credit_bucket" ADD CONSTRAINT "credit_bucket_owner_xor_check" CHECK ("userId" IS NOT NULL AND "organizationId" IS NULL OR "organizationId" IS NOT NULL AND "userId" IS NULL);

ALTER TABLE "credit_bucket" ADD CONSTRAINT "credit_bucket_pkey" PRIMARY KEY (id);

ALTER TABLE "credit_consumption" ADD CONSTRAINT "credit_consumption_pkey" PRIMARY KEY (id);

ALTER TABLE "jobEvent" ADD CONSTRAINT "jobEvent_pkey" PRIMARY KEY (id);

ALTER TABLE "jobInput" ADD CONSTRAINT "jobInput_pkey" PRIMARY KEY (id);

ALTER TABLE "jobPurchase" ADD CONSTRAINT "jobPurchase_pkey" PRIMARY KEY (id);

ALTER TABLE "link" ADD CONSTRAINT "link_pkey" PRIMARY KEY (id);

DO $link$ BEGIN EXECUTE replace('ALTER TABLE "soko_bot_delegation_job" ADD CONSTRAINT "soko_bot_delegation_job_network_check" CHECK (network = ''@network@''::text)', '@network@', current_schema()); END $link$;

ALTER TABLE "soko_bot_delegation_job" ADD CONSTRAINT "soko_bot_delegation_job_pkey" PRIMARY KEY ("delegationId", network);

ALTER TABLE "soko_bot_schedule" ADD CONSTRAINT "soko_bot_schedule_network_check" CHECK (network = ANY (ARRAY['mainnet'::text, 'preprod'::text]));

ALTER TABLE "soko_bot_schedule" ADD CONSTRAINT "soko_bot_schedule_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_schedule_run" ADD CONSTRAINT "soko_bot_schedule_run_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_schedule_run_change" ADD CONSTRAINT "soko_bot_schedule_run_change_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_usage" ADD CONSTRAINT "soko_bot_usage_pkey" PRIMARY KEY (id);

DO $link$ BEGIN EXECUTE replace('ALTER TABLE "task_event_charge" ADD CONSTRAINT "task_event_charge_network_check" CHECK (network = ''@network@''::text)', '@network@', current_schema()); END $link$;

ALTER TABLE "task_event_charge" ADD CONSTRAINT "task_event_charge_pkey" PRIMARY KEY ("taskEventId", network);

ALTER TABLE "task_payment_claim" ADD CONSTRAINT "task_payment_claim_pkey" PRIMARY KEY (id);

ALTER TABLE "task_payment_claim_action" ADD CONSTRAINT "task_payment_claim_action_pkey" PRIMARY KEY (id);

ALTER TABLE "task_x402_payment" ADD CONSTRAINT "task_x402_payment_nonce_payer_together_chk" CHECK (("payerAddress" IS NULL) = ("payloadNonce" IS NULL));

ALTER TABLE "task_x402_payment" ADD CONSTRAINT "task_x402_payment_pkey" PRIMARY KEY (id);

ALTER TABLE "task_x402_payment" ADD CONSTRAINT "task_x402_payment_replay_key_canonical_chk" CHECK ("caip2Network"::text = lower("caip2Network"::text) AND asset::text = lower(asset::text) AND ("payerAddress" IS NULL OR "payerAddress"::text = lower("payerAddress"::text)) AND ("payloadNonce" IS NULL OR "payloadNonce"::text = lower("payloadNonce"::text)));

ALTER TABLE "task_x402_payment_action" ADD CONSTRAINT "task_x402_payment_action_pkey" PRIMARY KEY (id);

CREATE UNIQUE INDEX "Agent_blockchainIdentifier_key" ON "Agent" USING btree ("blockchainIdentifier");

CREATE INDEX "Agent_isShown_status_idx" ON "Agent" USING btree ("isShown", status);

CREATE INDEX "Agent_jobCount_createdAt_id_idx" ON "Agent" USING btree ("jobCount" DESC, "createdAt" DESC, id DESC);

CREATE UNIQUE INDEX "Agent_pricingId_key" ON "Agent" USING btree ("pricingId");

CREATE UNIQUE INDEX "Agent_registryIdentity_key" ON "Agent" USING btree ("registryIdentity");

CREATE UNIQUE INDEX "AgentMetadataOverride_agentId_key" ON "AgentMetadataOverride" USING btree ("agentId");

CREATE INDEX "AgentPaymentSource_agentId_idx" ON "AgentPaymentSource" USING btree ("agentId");

CREATE UNIQUE INDEX "AgentPaymentSource_agentId_sourceIndex_key" ON "AgentPaymentSource" USING btree ("agentId", "sourceIndex");

CREATE INDEX "AgentPaymentSourceAmount_paymentSourceId_idx" ON "AgentPaymentSourceAmount" USING btree ("paymentSourceId");

CREATE UNIQUE INDEX "AgentPricing_agentFixedPricingId_key" ON "AgentPricing" USING btree ("agentFixedPricingId");

CREATE INDEX "AgentRegistrySpec_syncedAt_idx" ON "AgentRegistrySpec" USING btree ("syncedAt");

CREATE INDEX "Category_name_idx" ON "Category" USING btree (name);

CREATE INDEX "Category_priority_idx" ON "Category" USING btree (priority);

CREATE UNIQUE INDEX "Category_slug_key" ON "Category" USING btree (slug);

CREATE UNIQUE INDEX "CreditCost_unit_key" ON "CreditCost" USING btree (unit);

CREATE INDEX "ExampleOutput_agentId_idx" ON "ExampleOutput" USING btree ("agentId");

CREATE INDEX "ExampleOutput_metadataOverrideId_idx" ON "ExampleOutput" USING btree ("metadataOverrideId");

CREATE INDEX "Job_agentId_createdAt_idx" ON "Job" USING btree ("agentId", "createdAt");

CREATE INDEX "Job_agentId_idx" ON "Job" USING btree ("agentId");

CREATE UNIQUE INDEX "Job_blockchainIdentifier_key" ON "Job" USING btree ("blockchainIdentifier");

CREATE INDEX "Job_creatorCoworkerId_idx" ON "Job" USING btree ("creatorCoworkerId");

CREATE INDEX "Job_creatorSokoBotId_idx" ON "Job" USING btree ("creatorSokoBotId");

CREATE INDEX "Job_creatorUserId_idx" ON "Job" USING btree ("creatorUserId");

CREATE INDEX "Job_jobType_idx" ON "Job" USING btree ("jobType");

CREATE INDEX "Job_ownerId_idx" ON "Job" USING btree ("ownerId");

CREATE INDEX "Job_projectId_idx" ON "Job" USING btree ("projectId");

CREATE UNIQUE INDEX "Job_refundedTransactionId_key" ON "Job" USING btree ("refundedTransactionId");

CREATE INDEX "Job_taskId_idx" ON "Job" USING btree ("taskId");

CREATE UNIQUE INDEX "Job_transactionId_key" ON "Job" USING btree ("transactionId");

CREATE INDEX "Job_workspaceId_createdAt_idx" ON "Job" USING btree ("workspaceId", "createdAt" DESC);

CREATE INDEX "Job_workspaceId_idx" ON "Job" USING btree ("workspaceId");

CREATE UNIQUE INDEX "Job_x402AttemptId_key" ON "Job" USING btree ("x402AttemptId");

CREATE UNIQUE INDEX "Job_x402IdempotencyKey_key" ON "Job" USING btree ("x402IdempotencyKey");

CREATE UNIQUE INDEX "Tag_name_key" ON "Tag" USING btree (name);

CREATE INDEX "Transaction_userId_organizationId_idx" ON "Transaction" USING btree ("userId", "organizationId");

CREATE INDEX "UnitValue_agentFixedPricingId_idx" ON "UnitValue" USING btree ("agentFixedPricingId");

CREATE INDEX "UserAgentRating_agentId_createdAt_idx" ON "UserAgentRating" USING btree ("agentId", "createdAt" DESC);

CREATE INDEX "UserAgentRating_agentId_idx" ON "UserAgentRating" USING btree ("agentId");

CREATE INDEX "UserAgentRating_createdAt_idx" ON "UserAgentRating" USING btree ("createdAt" DESC);

CREATE UNIQUE INDEX "UserAgentRating_userId_agentId_key" ON "UserAgentRating" USING btree ("userId", "agentId");

CREATE INDEX "_AgentCategory_B_index" ON "_AgentCategory" USING btree ("B");

CREATE INDEX "_AgentMetadataOverrideToTag_B_index" ON "_AgentMetadataOverrideToTag" USING btree ("B");

CREATE INDEX "_AgentTag_B_index" ON "_AgentTag" USING btree ("B");

CREATE INDEX "blob_eventId_idx" ON blob USING btree ("eventId");

CREATE UNIQUE INDEX "blob_eventId_sourceUrl_key" ON blob USING btree ("eventId", "sourceUrl");

CREATE INDEX "blob_status_createdAt_idx" ON blob USING btree (status, "createdAt");

CREATE UNIQUE INDEX "coworker_usage_coworkerId_idempotencyKey_key" ON coworker_usage USING btree ("coworkerId", "idempotencyKey");

CREATE UNIQUE INDEX "coworker_usage_transactionId_key" ON coworker_usage USING btree ("transactionId");

CREATE INDEX "coworker_usage_userId_organizationId_createdAt_idx" ON coworker_usage USING btree ("userId", "organizationId", "createdAt");

CREATE INDEX "credit_bucket_activatesAt_idx" ON credit_bucket USING btree ("activatesAt");

CREATE INDEX "credit_bucket_expiresAt_idx" ON credit_bucket USING btree ("expiresAt");

CREATE INDEX "credit_bucket_projectId_idx" ON credit_bucket USING btree ("projectId");

CREATE UNIQUE INDEX "credit_bucket_referenceId_referenceType_key" ON credit_bucket USING btree ("referenceId", "referenceType");

CREATE UNIQUE INDEX "credit_bucket_sourceTransactionId_key" ON credit_bucket USING btree ("sourceTransactionId");

CREATE INDEX "credit_bucket_userId_organizationId_expiresAt_idx" ON credit_bucket USING btree ("userId", "organizationId", "expiresAt");

CREATE INDEX "credit_consumption_bucketId_idx" ON credit_consumption USING btree ("bucketId");

CREATE UNIQUE INDEX "credit_consumption_bucketId_transactionId_key" ON credit_consumption USING btree ("bucketId", "transactionId");

CREATE INDEX "credit_consumption_transactionId_idx" ON credit_consumption USING btree ("transactionId");

CREATE INDEX "jobEvent_jobId_createdAt_idx" ON "jobEvent" USING btree ("jobId", "createdAt" DESC);

CREATE INDEX "jobEvent_jobId_idx" ON "jobEvent" USING btree ("jobId");

CREATE INDEX "jobEvent_jobId_status_idx" ON "jobEvent" USING btree ("jobId", status);

CREATE UNIQUE INDEX "jobInput_eventId_key" ON "jobInput" USING btree ("eventId");

CREATE UNIQUE INDEX "jobPurchase_externalId_key" ON "jobPurchase" USING btree ("externalId");

CREATE INDEX "jobPurchase_jobId_idx" ON "jobPurchase" USING btree ("jobId");

CREATE UNIQUE INDEX "jobPurchase_jobId_key" ON "jobPurchase" USING btree ("jobId");

CREATE INDEX "link_eventId_idx" ON link USING btree ("eventId");

CREATE UNIQUE INDEX "link_eventId_url_key" ON link USING btree ("eventId", url);

CREATE INDEX "soko_bot_delegation_job_jobId_idx" ON soko_bot_delegation_job USING btree ("jobId");

CREATE INDEX "soko_bot_schedule_enabled_nextRunAt_idx" ON soko_bot_schedule USING btree (enabled, "nextRunAt");

CREATE INDEX "soko_bot_schedule_jobId_idx" ON soko_bot_schedule USING btree ("jobId");

CREATE UNIQUE INDEX "soko_bot_schedule_legacyScheduleId_key" ON soko_bot_schedule USING btree ("legacyScheduleId");

CREATE INDEX "soko_bot_schedule_requestedByUserId_createdAt_idx" ON soko_bot_schedule USING btree ("requestedByUserId", "createdAt" DESC);

CREATE UNIQUE INDEX "soko_bot_schedule_sokoBotId_systemKey_key" ON soko_bot_schedule USING btree ("sokoBotId", "systemKey");

CREATE INDEX "soko_bot_schedule_taskId_idx" ON soko_bot_schedule USING btree ("taskId");

CREATE UNIQUE INDEX "soko_bot_schedule_run_scheduleId_scheduledFor_key" ON soko_bot_schedule_run USING btree ("scheduleId", "scheduledFor");

CREATE INDEX "soko_bot_schedule_run_status_scheduledFor_idx" ON soko_bot_schedule_run USING btree (status, "scheduledFor");

CREATE UNIQUE INDEX "soko_bot_schedule_run_turnId_key" ON soko_bot_schedule_run USING btree ("turnId");

CREATE INDEX "soko_bot_schedule_run_change_originalAt_idx" ON soko_bot_schedule_run_change USING btree ("originalAt");

CREATE UNIQUE INDEX "soko_bot_schedule_run_change_scheduleId_originalAt_key" ON soko_bot_schedule_run_change USING btree ("scheduleId", "originalAt");

CREATE UNIQUE INDEX "soko_bot_usage_sokoBotId_idempotencyKey_key" ON soko_bot_usage USING btree ("sokoBotId", "idempotencyKey");

CREATE UNIQUE INDEX "soko_bot_usage_transactionId_key" ON soko_bot_usage USING btree ("transactionId");

CREATE INDEX "soko_bot_usage_userId_organizationId_createdAt_idx" ON soko_bot_usage USING btree ("userId", "organizationId", "createdAt");

CREATE INDEX "task_event_charge_transactionId_idx" ON task_event_charge USING btree ("transactionId");

CREATE UNIQUE INDEX "task_payment_claim_network_blockchainIdentifier_key" ON task_payment_claim USING btree (network, "blockchainIdentifier");

CREATE INDEX "task_payment_claim_network_reviewRequiredAt_nextAttemptAt_idx" ON task_payment_claim USING btree (network, "reviewRequiredAt", "nextAttemptAt");

CREATE INDEX "task_payment_claim_network_status_nextAttemptAt_idx" ON task_payment_claim USING btree (network, status, "nextAttemptAt");

CREATE UNIQUE INDEX "task_payment_claim_refundTransactionId_key" ON task_payment_claim USING btree ("refundTransactionId");

CREATE UNIQUE INDEX "task_payment_claim_taskEventId_key" ON task_payment_claim USING btree ("taskEventId");

CREATE UNIQUE INDEX "task_payment_claim_transactionId_key" ON task_payment_claim USING btree ("transactionId");

CREATE INDEX "task_payment_claim_action_claimId_createdAt_idx" ON task_payment_claim_action USING btree ("claimId", "createdAt");

CREATE INDEX "task_payment_claim_action_operatorId_createdAt_idx" ON task_payment_claim_action USING btree ("operatorId", "createdAt");

CREATE INDEX "task_x402_payment_agentId_status_idx" ON task_x402_payment USING btree ("agentId", status);

CREATE UNIQUE INDEX task_x402_payment_nonce_replay_uidx ON task_x402_payment USING btree ("caip2Network", asset, "payerAddress", "payloadNonce") WHERE "payloadNonce" IS NOT NULL;

CREATE UNIQUE INDEX "task_x402_payment_refundTransactionId_key" ON task_x402_payment USING btree ("refundTransactionId");

CREATE INDEX "task_x402_payment_status_validBefore_idx" ON task_x402_payment USING btree (status, "validBefore");

CREATE UNIQUE INDEX "task_x402_payment_taskEventId_key" ON task_x402_payment USING btree ("taskEventId");

CREATE UNIQUE INDEX "task_x402_payment_taskId_idempotencyKey_key" ON task_x402_payment USING btree ("taskId", "idempotencyKey");

CREATE UNIQUE INDEX "task_x402_payment_transactionId_key" ON task_x402_payment USING btree ("transactionId");

CREATE INDEX "task_x402_payment_validBefore_updatedAt_idx" ON task_x402_payment USING btree ("validBefore", "updatedAt") WHERE "xPaymentHeader" IS NOT NULL;

CREATE UNIQUE INDEX task_x402_payment_action_failure_payment_uidx ON task_x402_payment_action USING btree ("paymentId") WHERE action = 'failure'::text;

CREATE INDEX "task_x402_payment_action_operatorId_createdAt_idx" ON task_x402_payment_action USING btree ("operatorId", "createdAt");

CREATE INDEX "task_x402_payment_action_paymentId_createdAt_idx" ON task_x402_payment_action USING btree ("paymentId", "createdAt");

ALTER TABLE "Agent" ADD CONSTRAINT "Agent_pricingId_fkey" FOREIGN KEY ("pricingId") REFERENCES "AgentPricing"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "AgentMetadataOverride" ADD CONSTRAINT "AgentMetadataOverride_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "AgentPaymentSource" ADD CONSTRAINT "AgentPaymentSource_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "AgentPaymentSourceAmount" ADD CONSTRAINT "AgentPaymentSourceAmount_paymentSourceId_fkey" FOREIGN KEY ("paymentSourceId") REFERENCES "AgentPaymentSource"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "AgentPricing" ADD CONSTRAINT "AgentPricing_agentFixedPricingId_fkey" FOREIGN KEY ("agentFixedPricingId") REFERENCES "AgentFixedPricing"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "AgentRegistrySpec" ADD CONSTRAINT "AgentRegistrySpec_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ExampleOutput" ADD CONSTRAINT "ExampleOutput_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "ExampleOutput" ADD CONSTRAINT "ExampleOutput_metadataOverrideId_fkey" FOREIGN KEY ("metadataOverrideId") REFERENCES "AgentMetadataOverride"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "Job" ADD CONSTRAINT "Job_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "Job" ADD CONSTRAINT "Job_creatorCoworkerId_fkey" FOREIGN KEY ("creatorCoworkerId") REFERENCES shared.coworker(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "Job" ADD CONSTRAINT "Job_creatorSokoBotId_fkey" FOREIGN KEY ("creatorSokoBotId") REFERENCES shared.soko_bot(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "Job" ADD CONSTRAINT "Job_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES shared."user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "Job" ADD CONSTRAINT "Job_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES shared.organization(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "Job" ADD CONSTRAINT "Job_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES shared."user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "Job" ADD CONSTRAINT "Job_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES shared.project(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "Job" ADD CONSTRAINT "Job_refundedTransactionId_fkey" FOREIGN KEY ("refundedTransactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "Job" ADD CONSTRAINT "Job_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES shared.task(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "Job" ADD CONSTRAINT "Job_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "Job" ADD CONSTRAINT "Job_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES shared.workspace(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES shared.organization(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES shared."user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "UnitValue" ADD CONSTRAINT "UnitValue_agentFixedPricingId_fkey" FOREIGN KEY ("agentFixedPricingId") REFERENCES "AgentFixedPricing"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "UserAgentRating" ADD CONSTRAINT "UserAgentRating_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "UserAgentRating" ADD CONSTRAINT "UserAgentRating_userId_fkey" FOREIGN KEY ("userId") REFERENCES shared."user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "_AgentCategory" ADD CONSTRAINT "_AgentCategory_A_fkey" FOREIGN KEY ("A") REFERENCES "Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "_AgentCategory" ADD CONSTRAINT "_AgentCategory_B_fkey" FOREIGN KEY ("B") REFERENCES "Category"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "_AgentMetadataOverrideToTag" ADD CONSTRAINT "_AgentMetadataOverrideToTag_A_fkey" FOREIGN KEY ("A") REFERENCES "AgentMetadataOverride"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "_AgentMetadataOverrideToTag" ADD CONSTRAINT "_AgentMetadataOverrideToTag_B_fkey" FOREIGN KEY ("B") REFERENCES "Tag"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "_AgentTag" ADD CONSTRAINT "_AgentTag_A_fkey" FOREIGN KEY ("A") REFERENCES "Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "_AgentTag" ADD CONSTRAINT "_AgentTag_B_fkey" FOREIGN KEY ("B") REFERENCES "Tag"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "blob" ADD CONSTRAINT "blob_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "jobEvent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker_usage" ADD CONSTRAINT "coworker_usage_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES shared.coworker(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker_usage" ADD CONSTRAINT "coworker_usage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES shared.organization(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "coworker_usage" ADD CONSTRAINT "coworker_usage_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker_usage" ADD CONSTRAINT "coworker_usage_userId_fkey" FOREIGN KEY ("userId") REFERENCES shared."user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "credit_bucket" ADD CONSTRAINT "credit_bucket_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES shared.organization(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "credit_bucket" ADD CONSTRAINT "credit_bucket_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES shared.project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "credit_bucket" ADD CONSTRAINT "credit_bucket_sourceTransactionId_fkey" FOREIGN KEY ("sourceTransactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "credit_bucket" ADD CONSTRAINT "credit_bucket_userId_fkey" FOREIGN KEY ("userId") REFERENCES shared."user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "credit_consumption" ADD CONSTRAINT "credit_consumption_bucketId_fkey" FOREIGN KEY ("bucketId") REFERENCES credit_bucket(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "credit_consumption" ADD CONSTRAINT "credit_consumption_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "jobEvent" ADD CONSTRAINT "jobEvent_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "jobInput" ADD CONSTRAINT "jobInput_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "jobEvent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "jobPurchase" ADD CONSTRAINT "jobPurchase_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "link" ADD CONSTRAINT "link_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "jobEvent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_delegation_job" ADD CONSTRAINT "soko_bot_delegation_job_delegationId_network_fkey" FOREIGN KEY ("delegationId", network) REFERENCES shared.soko_bot_delegation(id, network) ON DELETE CASCADE;

ALTER TABLE "soko_bot_delegation_job" ADD CONSTRAINT "soko_bot_delegation_job_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_schedule" ADD CONSTRAINT "soko_bot_schedule_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_schedule" ADD CONSTRAINT "soko_bot_schedule_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES shared."user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_schedule" ADD CONSTRAINT "soko_bot_schedule_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES shared.soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_schedule" ADD CONSTRAINT "soko_bot_schedule_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES shared.task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_schedule" ADD CONSTRAINT "soko_bot_schedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES shared.workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_schedule_run" ADD CONSTRAINT "soko_bot_schedule_run_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES soko_bot_schedule(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_schedule_run" ADD CONSTRAINT "soko_bot_schedule_run_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES shared.soko_bot_turn(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_schedule_run_change" ADD CONSTRAINT "soko_bot_schedule_run_change_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES soko_bot_schedule(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_usage" ADD CONSTRAINT "soko_bot_usage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES shared.organization(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_usage" ADD CONSTRAINT "soko_bot_usage_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES shared.soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_usage" ADD CONSTRAINT "soko_bot_usage_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_usage" ADD CONSTRAINT "soko_bot_usage_userId_fkey" FOREIGN KEY ("userId") REFERENCES shared."user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_event_charge" ADD CONSTRAINT "task_event_charge_taskEventId_network_fkey" FOREIGN KEY ("taskEventId", network) REFERENCES shared."taskEvent"(id, network) ON DELETE CASCADE;

ALTER TABLE "task_event_charge" ADD CONSTRAINT "task_event_charge_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_payment_claim" ADD CONSTRAINT "task_payment_claim_refundTransactionId_fkey" FOREIGN KEY ("refundTransactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task_payment_claim" ADD CONSTRAINT "task_payment_claim_taskEventId_fkey" FOREIGN KEY ("taskEventId") REFERENCES shared."taskEvent"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_payment_claim" ADD CONSTRAINT "task_payment_claim_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task_x402_payment" ADD CONSTRAINT "task_x402_payment_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task_x402_payment" ADD CONSTRAINT "task_x402_payment_refundTransactionId_fkey" FOREIGN KEY ("refundTransactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task_x402_payment" ADD CONSTRAINT "task_x402_payment_taskEventId_fkey" FOREIGN KEY ("taskEventId") REFERENCES shared."taskEvent"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_x402_payment" ADD CONSTRAINT "task_x402_payment_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES shared.task(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task_x402_payment" ADD CONSTRAINT "task_x402_payment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

CREATE TRIGGER credit_cost_unit_canonical_write_trg BEFORE INSERT OR UPDATE OF unit ON "CreditCost" FOR EACH ROW EXECUTE FUNCTION canonicalize_credit_cost_unit_write();

CREATE TRIGGER history_job_sync AFTER INSERT OR DELETE OR UPDATE ON "Job" FOR EACH ROW EXECUTE FUNCTION sync_history_from_job();

CREATE TRIGGER job_project_workspace_placement BEFORE INSERT OR UPDATE OF "projectId", "workspaceId" ON "Job" FOR EACH ROW EXECUTE FUNCTION enforce_job_project_workspace_placement();

CREATE TRIGGER history_transaction_sync AFTER INSERT OR DELETE OR UPDATE ON "Transaction" FOR EACH ROW EXECUTE FUNCTION sync_history_from_transaction();

CREATE TRIGGER history_job_event_sync AFTER INSERT OR DELETE OR UPDATE ON "jobEvent" FOR EACH ROW EXECUTE FUNCTION sync_history_from_job_event();

CREATE TRIGGER history_job_input_sync AFTER INSERT OR DELETE OR UPDATE ON "jobInput" FOR EACH ROW EXECUTE FUNCTION sync_history_from_job_input();

CREATE TRIGGER history_job_purchase_sync AFTER INSERT OR DELETE OR UPDATE ON "jobPurchase" FOR EACH ROW EXECUTE FUNCTION sync_history_from_job_purchase();

CREATE TRIGGER history_task_event_charge_sync AFTER INSERT OR DELETE OR UPDATE ON task_event_charge FOR EACH ROW EXECUTE FUNCTION sync_history_from_task_event_charge();

CREATE TRIGGER task_x402_payment_failure_outcome_trg AFTER INSERT OR UPDATE OF status, "refundTransactionId" ON task_x402_payment FOR EACH ROW EXECUTE FUNCTION record_task_x402_payment_failure_outcome();

CREATE TRIGGER task_x402_payment_replay_key_canonical_trg BEFORE INSERT OR UPDATE OF "caip2Network", asset, "payerAddress", "payloadNonce" ON task_x402_payment FOR EACH ROW EXECUTE FUNCTION normalize_task_x402_payment_replay_key();

CREATE TRIGGER task_x402_payment_action_snapshot_write_trg BEFORE INSERT OR UPDATE OF "paymentId", "chargedOrganizationId", "chargeTransactionId", "refundTransactionId" ON task_x402_payment_action FOR EACH ROW EXECUTE FUNCTION complete_task_x402_payment_action_snapshot();

DO $cross$ BEGIN IF current_schema() = 'mainnet' THEN
ALTER TABLE "shared"."competitor_check" ADD CONSTRAINT "competitor_check_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES mainnet."Transaction"(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE "shared"."jobShare" ADD CONSTRAINT "jobShare_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES mainnet."Job"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "shared"."project_image_job" ADD CONSTRAINT "project_image_job_refundTransactionId_fkey" FOREIGN KEY ("refundTransactionId") REFERENCES mainnet."Transaction"(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE "shared"."project_image_job" ADD CONSTRAINT "project_image_job_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES mainnet."Transaction"(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE "shared"."seo_audit_chat_turn" ADD CONSTRAINT "seo_audit_chat_turn_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES mainnet."Transaction"(id) ON UPDATE CASCADE ON DELETE SET NULL;
END IF; END $cross$;
