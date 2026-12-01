CREATE SCHEMA "shared";
CREATE SCHEMA "mainnet";
CREATE SCHEMA "preprod";

ALTER TYPE "public"."SharedRole" SET SCHEMA "shared";
ALTER TABLE "public"."workspace" SET SCHEMA "shared";
ALTER TABLE "public"."taskEvent" SET SCHEMA "shared";
ALTER TABLE "public"."competitor_check" SET SCHEMA "shared";
ALTER TABLE "public"."soko_bot_delegation" SET SCHEMA "shared";
ALTER VIEW "public"."workspace_summary" SET SCHEMA "shared";

ALTER TYPE "public"."NetworkJobKind" SET SCHEMA "mainnet";
ALTER TABLE "public"."Transaction" SET SCHEMA "mainnet";
ALTER TABLE "public"."Job" SET SCHEMA "mainnet";
ALTER TABLE "public"."task_event_charge" SET SCHEMA "mainnet";
ALTER TABLE "public"."soko_bot_delegation_job" SET SCHEMA "mainnet";

CREATE TYPE "preprod"."NetworkJobKind" AS ENUM ('FREE', 'PAID');

CREATE TABLE "preprod"."Transaction" (
  "id" TEXT NOT NULL,
  "amountCents" BIGINT NOT NULL,
  CONSTRAINT "Transaction_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "preprod"."Job" (
  "id" TEXT NOT NULL,
  "workspaceId" UUID NOT NULL,
  "kind" "preprod"."NetworkJobKind" NOT NULL DEFAULT 'PAID',
  "transactionId" TEXT,
  CONSTRAINT "Job_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Job_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "shared"."workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Job_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "preprod"."Transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Job_transactionId_key" ON "preprod"."Job"("transactionId");

CREATE TABLE "preprod"."task_event_charge" (
  "taskEventId" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  CONSTRAINT "task_event_charge_pkey" PRIMARY KEY ("taskEventId", "network"),
  CONSTRAINT "task_event_charge_network_check" CHECK ("network" = 'preprod'),
  CONSTRAINT "task_event_charge_taskEventId_network_fkey" FOREIGN KEY ("taskEventId", "network") REFERENCES "shared"."taskEvent"("id", "network") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "task_event_charge_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "preprod"."Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "preprod"."soko_bot_delegation_job" (
  "delegationId" UUID NOT NULL,
  "network" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  CONSTRAINT "soko_bot_delegation_job_pkey" PRIMARY KEY ("delegationId", "network"),
  CONSTRAINT "soko_bot_delegation_job_network_check" CHECK ("network" = 'preprod'),
  CONSTRAINT "soko_bot_delegation_job_delegationId_network_fkey" FOREIGN KEY ("delegationId", "network") REFERENCES "shared"."soko_bot_delegation"("id", "network") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "soko_bot_delegation_job_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "preprod"."Job"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
