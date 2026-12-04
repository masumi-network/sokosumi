-- CreateEnum
CREATE TYPE "EmailTemplateCategory" AS ENUM ('TRANSACTIONAL', 'MARKETING');

-- CreateEnum
CREATE TYPE "EmailTemplateStatus" AS ENUM ('DRAFT', 'NEEDS_APPROVAL', 'APPROVED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "EmailSequenceStatus" AS ENUM ('DRAFT', 'NEEDS_APPROVAL', 'ACTIVE', 'PAUSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "EmailTriggerType" AS ENUM ('MANUAL', 'EVENT', 'TABLE_ROW_CREATED', 'TABLE_ROW_UPDATED', 'SUBSCRIBER_ADDED');

-- CreateEnum
CREATE TYPE "EmailEnrollmentStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'EXITED', 'PAUSED', 'FAILED');

-- CreateEnum
CREATE TYPE "EmailDeliveryKind" AS ENUM ('TRANSACTIONAL', 'SEQUENCE');

-- CreateEnum
CREATE TYPE "EmailDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'SKIPPED', 'FAILED');

-- CreateTable
CREATE TABLE "email_template" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "newsletterId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "EmailTemplateCategory" NOT NULL DEFAULT 'TRANSACTIONAL',
    "triggerEvent" TEXT,
    "subjectTemplate" TEXT NOT NULL,
    "previewTextTemplate" TEXT,
    "template" TEXT NOT NULL DEFAULT 'TEXT',
    "content" JSONB NOT NULL DEFAULT '[]',
    "status" "EmailTemplateStatus" NOT NULL DEFAULT 'DRAFT',
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "creatorUserId" TEXT,
    "creatorCoworkerId" TEXT,
    "creatorSokoBotId" UUID,

    CONSTRAINT "email_template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_sequence" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "newsletterId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "EmailSequenceStatus" NOT NULL DEFAULT 'DRAFT',
    "triggerType" "EmailTriggerType" NOT NULL DEFAULT 'EVENT',
    "triggerConfig" JSONB NOT NULL DEFAULT '{}',
    "stopConditions" JSONB NOT NULL DEFAULT '[]',
    "quietHours" JSONB,
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "creatorUserId" TEXT,
    "creatorCoworkerId" TEXT,
    "creatorSokoBotId" UUID,

    CONSTRAINT "email_sequence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_sequence_step" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sequenceId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "delayMinutes" INTEGER NOT NULL DEFAULT 0,
    "templateId" UUID NOT NULL,
    "condition" JSONB,

    CONSTRAINT "email_sequence_step_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_enrollment" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sequenceId" UUID NOT NULL,
    "subscriberId" UUID NOT NULL,
    "status" "EmailEnrollmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "currentStepPosition" INTEGER NOT NULL DEFAULT 0,
    "nextRunAt" TIMESTAMP(3),
    "contextData" JSONB NOT NULL DEFAULT '{}',
    "exitReason" TEXT,
    "completedAt" TIMESTAMP(3),
    "exitedAt" TIMESTAMP(3),
    "leaseToken" UUID,
    "leaseExpiresAt" TIMESTAMP(3),
    "lastError" TEXT,

    CONSTRAINT "email_enrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_delivery" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "newsletterId" UUID NOT NULL,
    "templateId" UUID NOT NULL,
    "enrollmentId" UUID,
    "stepId" UUID,
    "subscriberId" UUID NOT NULL,
    "sendingDomainId" UUID,
    "idempotencyKey" TEXT NOT NULL,
    "kind" "EmailDeliveryKind" NOT NULL,
    "variables" JSONB NOT NULL DEFAULT '{}',
    "status" "EmailDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "providerMessageId" TEXT,
    "attemptedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "error" TEXT,
    "leaseToken" UUID,
    "leaseExpiresAt" TIMESTAMP(3),

    CONSTRAINT "email_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_template_newsletterId_key_key" ON "email_template"("newsletterId", "key");

-- CreateIndex
CREATE INDEX "email_template_projectId_status_idx" ON "email_template"("projectId", "status");

-- CreateIndex
CREATE INDEX "email_template_newsletterId_category_status_idx" ON "email_template"("newsletterId", "category", "status");

-- CreateIndex
CREATE INDEX "email_template_newsletterId_triggerEvent_status_idx" ON "email_template"("newsletterId", "triggerEvent", "status");

-- CreateIndex
CREATE INDEX "email_template_workspaceId_idx" ON "email_template"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "email_sequence_newsletterId_key_key" ON "email_sequence"("newsletterId", "key");

-- CreateIndex
CREATE INDEX "email_sequence_projectId_status_idx" ON "email_sequence"("projectId", "status");

-- CreateIndex
CREATE INDEX "email_sequence_newsletterId_status_triggerType_idx" ON "email_sequence"("newsletterId", "status", "triggerType");

-- CreateIndex
CREATE INDEX "email_sequence_workspaceId_idx" ON "email_sequence"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "email_sequence_step_sequenceId_position_key" ON "email_sequence_step"("sequenceId", "position");

-- CreateIndex
CREATE INDEX "email_sequence_step_templateId_idx" ON "email_sequence_step"("templateId");

-- CreateIndex
CREATE UNIQUE INDEX "email_enrollment_sequenceId_subscriberId_key" ON "email_enrollment"("sequenceId", "subscriberId");

-- CreateIndex
CREATE INDEX "email_enrollment_status_nextRunAt_idx" ON "email_enrollment"("status", "nextRunAt");

-- CreateIndex
CREATE INDEX "email_enrollment_status_leaseExpiresAt_idx" ON "email_enrollment"("status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "email_enrollment_subscriberId_status_idx" ON "email_enrollment"("subscriberId", "status");

-- CreateIndex
CREATE INDEX "email_enrollment_sequenceId_status_idx" ON "email_enrollment"("sequenceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "email_delivery_idempotencyKey_key" ON "email_delivery"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "email_delivery_providerMessageId_key" ON "email_delivery"("providerMessageId");

-- CreateIndex
CREATE INDEX "email_delivery_newsletterId_kind_status_idx" ON "email_delivery"("newsletterId", "kind", "status");

-- CreateIndex
CREATE INDEX "email_delivery_status_kind_createdAt_idx" ON "email_delivery"("status", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "email_delivery_status_leaseExpiresAt_idx" ON "email_delivery"("status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "email_delivery_templateId_status_idx" ON "email_delivery"("templateId", "status");

-- CreateIndex
CREATE INDEX "email_delivery_enrollmentId_idx" ON "email_delivery"("enrollmentId");

-- CreateIndex
CREATE INDEX "email_delivery_stepId_idx" ON "email_delivery"("stepId");

-- CreateIndex
CREATE INDEX "email_delivery_subscriberId_idx" ON "email_delivery"("subscriberId");

-- CreateIndex
CREATE INDEX "email_delivery_sendingDomainId_attemptedAt_idx" ON "email_delivery"("sendingDomainId", "attemptedAt");

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "newsletter_event" ADD COLUMN "deliveryId" UUID;

-- CreateIndex
CREATE INDEX "newsletter_event_deliveryId_idx" ON "newsletter_event"("deliveryId");

-- AddForeignKey
ALTER TABLE "newsletter_event" ADD CONSTRAINT "newsletter_event_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "email_delivery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_template" ADD CONSTRAINT "email_template_newsletterId_fkey" FOREIGN KEY ("newsletterId") REFERENCES "newsletter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_template" ADD CONSTRAINT "email_template_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_template" ADD CONSTRAINT "email_template_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_sequence" ADD CONSTRAINT "email_sequence_newsletterId_fkey" FOREIGN KEY ("newsletterId") REFERENCES "newsletter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_sequence" ADD CONSTRAINT "email_sequence_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_sequence" ADD CONSTRAINT "email_sequence_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_sequence_step" ADD CONSTRAINT "email_sequence_step_sequenceId_fkey" FOREIGN KEY ("sequenceId") REFERENCES "email_sequence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_sequence_step" ADD CONSTRAINT "email_sequence_step_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "email_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_enrollment" ADD CONSTRAINT "email_enrollment_sequenceId_fkey" FOREIGN KEY ("sequenceId") REFERENCES "email_sequence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_enrollment" ADD CONSTRAINT "email_enrollment_subscriberId_fkey" FOREIGN KEY ("subscriberId") REFERENCES "newsletter_subscriber"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_delivery" ADD CONSTRAINT "email_delivery_newsletterId_fkey" FOREIGN KEY ("newsletterId") REFERENCES "newsletter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_delivery" ADD CONSTRAINT "email_delivery_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "email_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_delivery" ADD CONSTRAINT "email_delivery_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "email_enrollment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_delivery" ADD CONSTRAINT "email_delivery_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "email_sequence_step"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_delivery" ADD CONSTRAINT "email_delivery_subscriberId_fkey" FOREIGN KEY ("subscriberId") REFERENCES "newsletter_subscriber"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_delivery" ADD CONSTRAINT "email_delivery_sendingDomainId_fkey" FOREIGN KEY ("sendingDomainId") REFERENCES "newsletter_sending_domain"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;
