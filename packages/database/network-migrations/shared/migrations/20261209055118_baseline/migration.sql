CREATE EXTENSION "pg_trgm" WITH SCHEMA public;

CREATE EXTENSION "unaccent" WITH SCHEMA public;

CREATE EXTENSION "vector" WITH SCHEMA public;

SET check_function_bodies = off;

CREATE TYPE "AdFeedbackKind" AS ENUM ('THUMB', 'PAIRWISE');

CREATE TYPE "AdPairOutcome" AS ENUM ('A', 'B', 'TIE', 'BOTH_BAD');

CREATE TYPE "CalendarSourceType" AS ENUM ('WORKSPACE', 'PROJECT');

CREATE TYPE "CalendarVisibility" AS ENUM ('PRIVATE', 'BUSY', 'SHARED');

CREATE TYPE "Channel" AS ENUM ('SLACK', 'TEAMS', 'EMAIL', 'LINEAR', 'GITHUB', 'WHATSAPP', 'TELEGRAM', 'SIGNAL', 'CHAT', 'SOKOSUMI', 'UNKNOWN', 'DISCORD', 'MESSENGER');

CREATE TYPE "CompanyLeaveKind" AS ENUM ('HOLIDAY', 'SICK', 'OTHER');

CREATE TYPE "CompanyRoundStatus" AS ENUM ('PLANNED', 'OPEN', 'CLOSED');

CREATE TYPE "CompetitorPageKind" AS ENUM ('WEBSITE', 'PRICING');

CREATE TYPE "CompetitorSignalKind" AS ENUM ('WEBSITE_CHANGE', 'PRICE_CHANGE', 'NEWS', 'AD', 'SOCIAL');

CREATE TYPE "ContactActivityKind" AS ENUM ('CREATED', 'UPDATED', 'CHANNEL_ADDED', 'CHANNEL_REMOVED', 'MERGED', 'ARCHIVED', 'UNARCHIVED');

CREATE TYPE "ContactChannelSource" AS ENUM ('MANUAL', 'EMAIL', 'CALENDAR', 'SLACK', 'WEB_RESEARCH', 'IMPORT', 'OTHER', 'X');

CREATE TYPE "ContactChannelType" AS ENUM ('EMAIL', 'PHONE', 'SLACK', 'LINKEDIN', 'X', 'WEBSITE', 'TELEGRAM', 'WHATSAPP', 'GITHUB', 'OTHER');

CREATE TYPE "ContactImportanceSource" AS ENUM ('JEV', 'SOKO_BOT', 'MANUAL');

CREATE TYPE "ContactInteractionChannel" AS ENUM ('EMAIL', 'MEETING', 'SLACK', 'CALL', 'MANUAL', 'OTHER', 'X');

CREATE TYPE "ContactInteractionDirection" AS ENUM ('IN', 'OUT', 'BOTH');

CREATE TYPE "ContactKind" AS ENUM ('PERSON', 'ORGANIZATION');

CREATE TYPE "ContactStage" AS ENUM ('PROSPECT', 'LEAD', 'ACTIVE', 'PARTNER', 'INVESTOR', 'CUSTOMER', 'DORMANT', 'CONTACT', 'VENDOR', 'ADVISOR', 'COMMUNITY', 'PRESS', 'FRIEND');

CREATE TYPE "ContactSuggestionStatus" AS ENUM ('SUGGESTED', 'ADDED', 'DISMISSED');

CREATE TYPE "CoworkerWorkspaceAccessStatus" AS ENUM ('PENDING', 'GRANTED', 'DENIED', 'REVOKED');

CREATE TYPE "CusoEmailThreadState" AS ENUM ('ROUTED', 'NEEDS_CHOICE');

CREATE TYPE "DataRoomEventKind" AS ENUM ('ENTER', 'VIEW', 'DOWNLOAD', 'DOWNLOAD_ALL', 'ASK');

CREATE TYPE "DataRoomStorage" AS ENUM ('MOVING_IN', 'PRIVATE', 'MOVING_OUT');

CREATE TYPE "DriveShareKind" AS ENUM ('FILE', 'FOLDER');

CREATE TYPE "EnterpriseContractPeriodStatus" AS ENUM ('scheduled', 'active', 'expired', 'void');

CREATE TYPE "EnterpriseContractStatus" AS ENUM ('draft', 'active', 'completed', 'canceled');

CREATE TYPE "EvalResultStatus" AS ENUM ('PENDING', 'RUNNING', 'PASSED', 'FAILED', 'ERROR', 'SKIPPED');

CREATE TYPE "EvalRunStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'CANCELLED');

CREATE TYPE "EvalRunTrigger" AS ENUM ('DAILY', 'MANUAL');

CREATE TYPE "FileExtractionState" AS ENUM ('PENDING', 'RUNNING', 'INDEXED', 'PARTIAL', 'UNSUPPORTED', 'ENCRYPTED', 'QUARANTINED', 'FAILED');

CREATE TYPE "FileFieldOverrideDecision" AS ENUM ('PIN', 'REJECT', 'ALLOW');

CREATE TYPE "FileIndexArtifactState" AS ENUM ('ACTIVE', 'ABANDONED', 'PURGED');

CREATE TYPE "FileIndexJobPipeline" AS ENUM ('EXTRACT', 'SUGGEST');

CREATE TYPE "FileIndexJobState" AS ENUM ('QUEUED', 'LEASED', 'SUCCEEDED', 'FAILED', 'CANCELLED');

CREATE TYPE "FileLabelKind" AS ENUM ('TAG', 'CATEGORY');

CREATE TYPE "FileMetadataProvenance" AS ENUM ('MANUAL', 'MODEL', 'RULE');

CREATE TYPE "FileMetadataState" AS ENUM ('SUGGESTED', 'CONFIRMED', 'REJECTED');

CREATE TYPE "FileResourceLifecycle" AS ENUM ('PENDING', 'ACTIVE', 'TOMBSTONED');

CREATE TYPE "FileResultWindowKind" AS ENUM ('SEARCH', 'SELECTION');

CREATE TYPE "FileSourceKind" AS ENUM ('DRIVE_UPLOAD', 'TASK_OUTPUT', 'PROJECT_DOCUMENT', 'NATIVE_TABLE', 'STUDIO_ASSET');

CREATE TYPE "FileSourceScope" AS ENUM ('USER', 'ORGANIZATION');

CREATE TYPE "FundraisingStage" AS ENUM ('TO_RESEARCH', 'WARM_PATH', 'REACHED_OUT', 'MEETING', 'DATA_ROOM', 'DILIGENCE', 'COMMITTED', 'PASSED');

CREATE TYPE "GrantResumeStatus" AS ENUM ('DRAFT', 'READY');

CREATE TYPE "HistoryKind" AS ENUM ('TASK', 'JOB', 'IMAGE');

CREATE TYPE "NewsletterEventType" AS ENUM ('DELIVERED', 'OPENED', 'CLICKED', 'BOUNCED', 'COMPLAINED', 'UNSUBSCRIBED', 'SUBSCRIBED', 'CONFIRMED');

CREATE TYPE "NewsletterIssueStatus" AS ENUM ('DRAFT', 'NEEDS_APPROVAL', 'SCHEDULED', 'SENDING', 'SENT', 'FAILED', 'CANCELED');

CREATE TYPE "NewsletterSendStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED');

CREATE TYPE "NewsletterSendingDomainStatus" AS ENUM ('PENDING', 'VERIFIED', 'FAILED');

CREATE TYPE "NewsletterSubscriberSource" AS ENUM ('MANUAL', 'CSV_IMPORT', 'SIGNUP_FORM', 'API', 'CONTACTS');

CREATE TYPE "NewsletterSubscriberStatus" AS ENUM ('PENDING', 'ACTIVE', 'UNSUBSCRIBED', 'BOUNCED');

CREATE TYPE "NoticeKind" AS ENUM ('LEGAL_TERMS', 'ANNOUNCEMENT');

CREATE TYPE "NotificationKind" AS ENUM ('JOB', 'TASK', 'BILLING', 'SYSTEM', 'CHAT', 'PROJECT');

CREATE TYPE "PolarSubscriptionKind" AS ENUM ('CMO');

CREATE TYPE "ProjectAdMarketAdsJobStage" AS ENUM ('SERP', 'ADS', 'FAILED');

CREATE TYPE "ProjectCloseOperationState" AS ENUM ('CLOSING', 'CLOSE_FAILED', 'CLOSED');

CREATE TYPE "ProjectEventKind" AS ENUM ('CLOSE_REQUESTED', 'BATCH_FAILED', 'RETRY_REQUESTED', 'SERIES_RESOLVED', 'CLOSE_FINALIZED');

CREATE TYPE "ProjectImageInitialTurn" AS ENUM ('NONE', 'PENDING', 'CLAIMED', 'DELIVERING', 'DELIVERED', 'UNCERTAIN');

CREATE TYPE "ProjectImageJobKind" AS ENUM ('GENERATE', 'EDIT', 'TEXT_TO_VIDEO', 'IMAGE_TO_VIDEO', 'TALKING_VIDEO');

CREATE TYPE "ProjectImageJobStatus" AS ENUM ('PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED', 'SUBMISSION_UNCERTAIN', 'ORPHANED');

CREATE TYPE "ProjectImageMediaType" AS ENUM ('IMAGE', 'VIDEO');

CREATE TYPE "ProjectImageReviewDecision" AS ENUM ('APPROVED', 'REJECTED');

CREATE TYPE "ShareAccessType" AS ENUM ('PUBLIC', 'RESTRICTED');

CREATE TYPE "SocialCommentStatus" AS ENUM ('NEW', 'REPLIED', 'SKIPPED', 'OWNER');

CREATE TYPE "SocialPostStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'MISSED', 'CANCELED', 'NEEDS_APPROVAL');

CREATE TYPE "SokoBotActionDisposition" AS ENUM ('APPLIED', 'ALREADY_SATISFIED', 'REJECTED', 'UNKNOWN');

CREATE TYPE "SokoBotActionVerification" AS ENUM ('LOCAL_TRANSACTION', 'PROVIDER_ACK', 'READ_BACK', 'NONE');

CREATE TYPE "SokoBotAdminActionStatus" AS ENUM ('ATTEMPTED', 'SUCCEEDED', 'FAILED');

CREATE TYPE "SokoBotDecisionStatus" AS ENUM ('PENDING', 'PROCESSING', 'ACCEPTED', 'REJECTED', 'EXPIRED');

CREATE TYPE "SokoBotDelegationKind" AS ENUM ('TASK', 'JOB');

CREATE TYPE "SokoBotDeliveryStatus" AS ENUM ('PENDING', 'PERSISTED', 'PUBLISHED', 'SUPPRESSED', 'BLOCKED', 'DEAD_LETTER');

CREATE TYPE "SokoBotFulfillmentState" AS ENUM ('UNKNOWN', 'IN_PROGRESS', 'FULFILLED', 'PARTIAL', 'BLOCKED', 'FAILED', 'CANCELLED');

CREATE TYPE "SokoBotIntegrationStatus" AS ENUM ('PENDING', 'ACTIVE', 'FAILED', 'REVOKED');

CREATE TYPE "SokoBotModelEvaluationKind" AS ENUM ('JUDGE', 'ROUTER');

CREATE TYPE "SokoBotStatus" AS ENUM ('IDLE', 'RUNNING', 'PAUSED', 'ERROR');

CREATE TYPE "SokoBotToolCallStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');

CREATE TYPE "SokoBotTurnRoute" AS ENUM ('DIRECT_RESPONSE', 'CLARIFY', 'DELEGATE_TASK', 'HIRE_AGENT', 'MANAGE_WORK', 'MIXED');

CREATE TYPE "SokoBotTurnSource" AS ENUM ('CHAT', 'SCHEDULE', 'ADMIN_RETRY', 'EVENT', 'INGEST');

CREATE TYPE "SokoBotTurnStatus" AS ENUM ('QUEUED', 'STARTING', 'RUNNING', 'CANCEL_REQUESTED', 'COMPLETED', 'CANCELLED', 'FAILED');

CREATE TYPE "TagColor" AS ENUM ('gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink');

CREATE TYPE "TaskFileOrigin" AS ENUM ('USER_UPLOAD', 'TASK_OUTPUT');

CREATE TYPE "TaskFileStatus" AS ENUM ('PENDING', 'READY', 'FAILED');

CREATE TYPE "TaskLinkType" AS ENUM ('RELATES', 'BLOCKS', 'PARENT', 'DUPLICATE');

CREATE TYPE "TaskPriority" AS ENUM ('URGENT', 'HIGH', 'MEDIUM', 'LOW', 'NONE');

CREATE TYPE "TaskScheduleEndsMode" AS ENUM ('NEVER', 'ON', 'AFTER');

CREATE TYPE "TaskScheduleRunState" AS ENUM ('PLANNED', 'SKIPPED', 'CANCELED', 'RELEASED');

CREATE TYPE "TaskScheduleState" AS ENUM ('ACTIVE', 'PAUSED', 'ENDED');

CREATE TYPE "TaskStatus" AS ENUM ('DRAFT', 'QUEUED', 'READY', 'GRANT_PENDING', 'INPUT_REQUIRED', 'APPROVAL_REQUIRED', 'AUTHENTICATION_REQUIRED', 'OUT_OF_CREDITS', 'CREDITS_TOPPED_UP', 'RUNNING', 'AWAITING_EXTERNAL', 'COMPLETED', 'FAILED', 'CANCELED', 'CREATED');

CREATE TYPE "TaskVisibility" AS ENUM ('PUBLIC', 'PRIVATE');

CREATE TYPE "TaskWorkspaceTagDecisionState" AS ENUM ('JEV_SUGGESTED', 'JEV_DISMISSED');

CREATE TYPE "TaskWorkspaceTagState" AS ENUM ('MANUAL', 'JEV_ADDED');

CREATE TYPE "TrackedCompetitorSource" AS ENUM ('RESEARCH', 'MEMBER');

CREATE TYPE "TrendAccountStatus" AS ENUM ('ACTIVE', 'NOT_FOUND', 'PRIVATE', 'PAUSED');

CREATE TYPE "TrendPlatform" AS ENUM ('TIKTOK', 'INSTAGRAM', 'X', 'LINKEDIN', 'YOUTUBE', 'FACEBOOK', 'META_ADS');

CREATE TYPE "TrendSourceRole" AS ENUM ('COMPETITOR', 'CATEGORY_CREATOR', 'NICHE_SEED');

CREATE TYPE "VendorGrantStatus" AS ENUM ('PENDING', 'GRANTED', 'DENIED', 'REVOKED');

CREATE TYPE "VendorMemberInviteStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED', 'EXPIRED');

CREATE TYPE "VendorMemberRole" AS ENUM ('admin', 'developer');

CREATE TYPE "VendorPermission" AS ENUM ('workspace');

CREATE SEQUENCE "calendar_invalidation_revision_seq" AS integer START 1 INCREMENT 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;

CREATE SEQUENCE "table_change_sequence_seq" AS bigint START 1 INCREMENT 1 MINVALUE 1 MAXVALUE 9223372036854775807 CACHE 1 NO CYCLE;

CREATE TABLE "Lock" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "key" text NOT NULL,
  "isLocked" boolean DEFAULT false NOT NULL,
  "lockedAt" timestamp(3) without time zone,
  "lockedBy" text
);

CREATE TABLE "SokoBotEvaluationAllowance" (
  "id" text NOT NULL,
  "bindingHash" text NOT NULL,
  "calls" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "frozen" boolean DEFAULT false NOT NULL
);

CREATE TABLE "account" (
  "id" text NOT NULL,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamp(3) without time zone,
  "refreshTokenExpiresAt" timestamp(3) without time zone,
  "scope" text,
  "password" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "issuer" text,
  "providerHandle" text
);

CREATE TABLE "ad_eval" (
  "id" uuid NOT NULL,
  "assetId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "rubricVersion" text NOT NULL,
  "checks" jsonb NOT NULL,
  "judge" jsonb,
  "judgeModel" text,
  "overall" double precision,
  "costUsdMicros" bigint,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "latencyMs" integer
);

CREATE TABLE "ad_eval_daily_budget" (
  "day" date NOT NULL,
  "scope" text NOT NULL,
  "calls" integer DEFAULT 0 NOT NULL,
  "costUsdMicros" bigint DEFAULT 0 NOT NULL,
  "workspaceId" uuid
);

CREATE TABLE "ad_event" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "assetId" uuid NOT NULL,
  "userId" text,
  "type" text NOT NULL,
  "meta" jsonb,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "ad_feedback" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "userId" text NOT NULL,
  "kind" "AdFeedbackKind" NOT NULL,
  "assetId" uuid NOT NULL,
  "otherAssetId" uuid,
  "thumb" integer,
  "outcome" "AdPairOutcome",
  "reasons" text[] DEFAULT ARRAY[]::text[],
  "comment" text,
  "batchId" uuid,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "agent_input_inference" (
  "schemaHash" character varying(64) NOT NULL,
  "inferableInputIds" text[],
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "apikey" (
  "id" text NOT NULL,
  "name" text,
  "start" text,
  "prefix" text,
  "key" text NOT NULL,
  "referenceId" text NOT NULL,
  "refillInterval" integer,
  "refillAmount" integer,
  "lastRefillAt" timestamp(3) without time zone,
  "enabled" boolean,
  "rateLimitEnabled" boolean,
  "rateLimitTimeWindow" integer,
  "rateLimitMax" integer,
  "requestCount" integer,
  "remaining" integer,
  "lastRequest" timestamp(3) without time zone,
  "expiresAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "permissions" text,
  "metadata" text,
  "configId" text DEFAULT 'default'::text NOT NULL
);

CREATE TABLE "badge_campaign" (
  "id" text NOT NULL,
  "feature" text NOT NULL,
  "startsAt" timestamp(3) without time zone NOT NULL,
  "endsAt" timestamp(3) without time zone NOT NULL,
  "createdById" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "badge_campaign_seen" (
  "userId" text NOT NULL,
  "campaignId" text NOT NULL,
  "seenAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "brand_brain" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "projectId" uuid NOT NULL,
  "body" jsonb NOT NULL,
  "updatedAt" timestamp(3) without time zone,
  "confirmedAt" timestamp(3) without time zone,
  "confirmedByUserId" text
);

CREATE TABLE "calendar_event" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "userId" text NOT NULL,
  "title" text NOT NULL,
  "startsAt" timestamp(3) without time zone NOT NULL,
  "endsAt" timestamp(3) without time zone NOT NULL,
  "allDay" boolean DEFAULT false NOT NULL,
  "location" text,
  "description" text,
  "guests" text[] DEFAULT ARRAY[]::text[],
  "visibility" "CalendarVisibility" DEFAULT 'BUSY'::"CalendarVisibility" NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "calendar_invalidation_outbox" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "workspaceId" uuid NOT NULL,
  "projectId" uuid,
  "dedupeKey" text NOT NULL,
  "calendarRevision" integer NOT NULL,
  "payload" jsonb NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "nextAttemptAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "publishedAt" timestamp(3) without time zone,
  "lastError" text,
  "failedAt" timestamp(3) without time zone
);

CREATE TABLE "chat_catch_up_summary" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "scope" text NOT NULL,
  "messageIds" text[],
  "content" jsonb NOT NULL,
  "model" text NOT NULL,
  "costUsd" double precision,
  "generatedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "chat_message_signal" (
  "id" uuid NOT NULL,
  "messageId" uuid NOT NULL,
  "roomId" uuid NOT NULL,
  "state" text DEFAULT 'pending'::text NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "lease" text,
  "availableAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "probabilities" jsonb,
  "addressedUserIds" text[] DEFAULT ARRAY[]::text[],
  "commitmentDueAt" timestamp(3) without time zone,
  "loopClosedAt" timestamp(3) without time zone,
  "loopTaskId" uuid,
  "model" text,
  "version" text,
  "taggedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "chat_message_signal_correction" (
  "id" uuid NOT NULL,
  "signalId" uuid NOT NULL,
  "userId" text NOT NULL,
  "tag" text NOT NULL,
  "applies" boolean NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "chat_room" (
  "id" uuid NOT NULL,
  "organizationId" text,
  "name" text NOT NULL,
  "slug" text,
  "kind" text DEFAULT 'channel'::text NOT NULL,
  "directKey" text,
  "topic" text,
  "archivedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "createdByUserId" text NOT NULL,
  "providerConversationId" text,
  "discoverability" text,
  "groupName" text
);

CREATE TABLE "chat_room_coworker_member" (
  "id" uuid NOT NULL,
  "roomId" uuid NOT NULL,
  "coworkerId" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "chat_room_guest_invitation" (
  "id" uuid NOT NULL,
  "roomId" uuid NOT NULL,
  "email" text NOT NULL,
  "inviterId" text NOT NULL,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "acceptedAt" timestamp(3) without time zone,
  "acceptedByUserId" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "chat_room_guest_invite_link" (
  "id" uuid NOT NULL,
  "token" text NOT NULL,
  "roomId" uuid NOT NULL,
  "createdByUserId" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "expiresAt" timestamp(3) without time zone,
  "revokedAt" timestamp(3) without time zone,
  "maxUses" integer,
  "useCount" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "chat_room_mention" (
  "id" uuid NOT NULL,
  "messageId" uuid NOT NULL,
  "coworkerId" text,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "error" text,
  "providerConversationId" text,
  "providerResponseId" text,
  "responseMessageId" uuid,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "chainDepth" integer DEFAULT 0 NOT NULL,
  "sokoBotId" uuid,
  "network" text,
  "preprodGeneration" integer
);

CREATE TABLE "chat_room_message" (
  "id" uuid NOT NULL,
  "roomId" uuid NOT NULL,
  "parentMessageId" uuid,
  "senderUserId" text,
  "senderCoworkerId" text,
  "content" text NOT NULL,
  "metadata" jsonb,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "clientMessageId" text,
  "responsesApiResponseId" text,
  "editedAt" timestamp(3) without time zone,
  "deletedAt" timestamp(3) without time zone,
  "senderSokoBotId" uuid
);

CREATE TABLE "chat_room_message_skill" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "messageId" uuid NOT NULL,
  "position" integer NOT NULL,
  "skillId" text NOT NULL,
  "name" text NOT NULL,
  "content" text NOT NULL
);

CREATE TABLE "chat_room_pinned_message" (
  "id" uuid NOT NULL,
  "roomId" uuid NOT NULL,
  "messageId" uuid NOT NULL,
  "pinnedByUserId" text,
  "pinnedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "chat_room_reaction" (
  "id" uuid NOT NULL,
  "messageId" uuid NOT NULL,
  "userId" text NOT NULL,
  "emoji" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "chat_room_read_state" (
  "id" uuid NOT NULL,
  "roomId" uuid NOT NULL,
  "userId" text NOT NULL,
  "lastReadAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "markedUnreadAt" timestamp(3) without time zone
);

CREATE TABLE "chat_room_saved_message" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "messageId" uuid NOT NULL,
  "savedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "chat_room_soko_bot_member" (
  "id" uuid NOT NULL,
  "roomId" uuid NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "chat_room_thread_read_state" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "parentMessageId" uuid NOT NULL,
  "lastReadAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "mutedAt" timestamp(3) without time zone
);

CREATE TABLE "chat_room_user_member" (
  "id" uuid NOT NULL,
  "roomId" uuid NOT NULL,
  "userId" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "starredAt" timestamp(3) without time zone,
  "mutedAt" timestamp(3) without time zone,
  "access" text DEFAULT 'member'::text NOT NULL
);

CREATE TABLE "chat_room_user_mention" (
  "id" uuid NOT NULL,
  "messageId" uuid NOT NULL,
  "userId" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "cmo_picture_pick" (
  "id" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "marketingStrategyId" uuid NOT NULL,
  "pieceId" text NOT NULL,
  "slot" integer NOT NULL,
  "visualKey" text NOT NULL,
  "candidateJobIds" uuid[],
  "chosenJobId" uuid,
  "reason" text NOT NULL,
  "startedAt" timestamp(3) without time zone NOT NULL,
  "pickedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "costUsd" double precision DEFAULT 0 NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "cmo_upgrade_seen" (
  "userId" text NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "versionId" text NOT NULL,
  "seenAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "company_compensation" (
  "personId" uuid NOT NULL,
  "salary" integer,
  "currency" text,
  "equity" text,
  "lastChangeAt" date,
  "history" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "contractFileId" uuid,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "company_leave" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "personId" uuid NOT NULL,
  "startsOn" date NOT NULL,
  "endsOn" date NOT NULL,
  "kind" "CompanyLeaveKind" DEFAULT 'HOLIDAY'::"CompanyLeaveKind" NOT NULL,
  "note" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "company_people" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "name" text NOT NULL,
  "roleTitle" text,
  "startDate" date,
  "employmentType" text,
  "location" text,
  "userId" text,
  "managerId" uuid,
  "notes" text,
  "allowanceDays" integer,
  "email" text,
  "phone" text,
  "dateOfBirth" date,
  "idNumbers" text,
  "emergencyContact" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "company_profile" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "legal" jsonb NOT NULL,
  "tradingName" text,
  "headcount" integer,
  "description" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "company_round" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "name" text NOT NULL,
  "targetUsd" integer,
  "preMoneyUsd" integer,
  "instrument" text,
  "status" "CompanyRoundStatus" DEFAULT 'PLANNED'::"CompanyRoundStatus" NOT NULL,
  "closeDate" date,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "competitor_check" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "projectId" uuid NOT NULL,
  "day" text NOT NULL,
  "finishedAt" timestamp(3) without time zone,
  "competitorCount" integer DEFAULT 0 NOT NULL,
  "signalCount" integer DEFAULT 0 NOT NULL,
  "sources" jsonb,
  "costUsd" double precision DEFAULT 0 NOT NULL,
  "chargedCents" bigint DEFAULT 0 NOT NULL,
  "transactionId" text
);

CREATE TABLE "competitor_feed" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "checkDay" text NOT NULL,
  "items" jsonb NOT NULL,
  "openQuestions" text[] DEFAULT ARRAY[]::text[],
  "authorTurnId" uuid
);

CREATE TABLE "competitor_page_snapshot" (
  "id" uuid NOT NULL,
  "competitorId" uuid NOT NULL,
  "kind" "CompetitorPageKind" NOT NULL,
  "url" text NOT NULL,
  "text" text NOT NULL,
  "fetchedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "competitor_signal" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "competitorId" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "kind" "CompetitorSignalKind" NOT NULL,
  "summary" text NOT NULL,
  "observedAt" timestamp(3) without time zone NOT NULL,
  "sourceUrl" text,
  "sourceTitle" text,
  "sourcePublisher" text,
  "quote" text,
  "raw" jsonb NOT NULL,
  "dedupeKey" text NOT NULL
);

CREATE TABLE "contact" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "name" text NOT NULL,
  "organization" text,
  "role" text,
  "location" text,
  "summary" text,
  "whyInteresting" text,
  "stage" "ContactStage" DEFAULT 'CONTACT'::"ContactStage" NOT NULL,
  "nextStep" text,
  "followUpAt" date,
  "avatarUrl" text,
  "customFields" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "firstContactAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "lastContactAt" timestamp(3) without time zone,
  "interactionCount" integer DEFAULT 0 NOT NULL,
  "mergedIntoId" uuid,
  "createdByUserId" text,
  "createdBySokoBotId" uuid,
  "version" integer DEFAULT 1 NOT NULL,
  "archivedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "enrichedAt" timestamp(3) without time zone,
  "awaitingReplySince" timestamp(3) without time zone,
  "classifiedAt" timestamp(3) without time zone,
  "kind" "ContactKind" DEFAULT 'PERSON'::"ContactKind" NOT NULL,
  "lastInboundAt" timestamp(3) without time zone,
  "userId" text
);

CREATE TABLE "contact_activity" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "contactId" uuid NOT NULL,
  "userId" text,
  "sokoBotId" uuid,
  "kind" "ContactActivityKind" NOT NULL,
  "changes" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "contact_capture_state" (
  "id" uuid NOT NULL,
  "integrationId" uuid NOT NULL,
  "backfillFloor" timestamp(3) without time zone NOT NULL,
  "backfillCompletedAt" timestamp(3) without time zone,
  "cursor" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "lastRunAt" timestamp(3) without time zone,
  "lastError" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "contact_channel" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "contactId" uuid NOT NULL,
  "type" "ContactChannelType" NOT NULL,
  "value" text NOT NULL,
  "label" text,
  "isPrimary" boolean DEFAULT false NOT NULL,
  "source" "ContactChannelSource" DEFAULT 'MANUAL'::"ContactChannelSource" NOT NULL,
  "sourceUrl" text,
  "verified" boolean DEFAULT false NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "followers" integer
);

CREATE TABLE "contact_company" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "key" text NOT NULL,
  "name" text NOT NULL,
  "domain" text,
  "website" text,
  "description" text,
  "industry" text,
  "size" text,
  "headquarters" text,
  "linkedinUrl" text,
  "whyItMatters" text,
  "enrichedAt" timestamp(3) without time zone,
  "inactiveSince" timestamp(3) without time zone,
  "version" integer DEFAULT 1 NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "aliases" text[] DEFAULT ARRAY[]::text[],
  "lookupFailures" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "contact_company_list" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "name" text NOT NULL,
  "nameKey" text NOT NULL,
  "color" text NOT NULL,
  "description" text,
  "createdByUserId" text,
  "createdBySokoBotId" uuid,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "contact_company_list_member" (
  "listId" uuid NOT NULL,
  "companyId" uuid NOT NULL,
  "addedByUserId" text,
  "addedBySokoBotId" uuid,
  "addedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "contact_interaction" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "contactId" uuid NOT NULL,
  "userId" text,
  "sokoBotId" uuid,
  "occurredAt" timestamp(3) without time zone NOT NULL,
  "channel" "ContactInteractionChannel" NOT NULL,
  "direction" "ContactInteractionDirection",
  "summary" text NOT NULL,
  "sourceRef" text,
  "sourceUrl" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "contact_linkedin_connection" (
  "workspaceId" uuid NOT NULL,
  "contactId" uuid NOT NULL,
  "userId" text NOT NULL,
  "connectedOn" date,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "contact_list" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "name" text NOT NULL,
  "nameKey" text NOT NULL,
  "color" text NOT NULL,
  "description" text,
  "smartFilter" jsonb,
  "createdByUserId" text,
  "createdBySokoBotId" uuid,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "createdAutomatically" boolean DEFAULT false NOT NULL
);

CREATE TABLE "contact_list_member" (
  "listId" uuid NOT NULL,
  "contactId" uuid NOT NULL,
  "addedByUserId" text,
  "addedBySokoBotId" uuid,
  "addedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "addedAutomatically" boolean DEFAULT false NOT NULL
);

CREATE TABLE "contact_not_duplicate" (
  "workspaceId" uuid NOT NULL,
  "contactId" uuid NOT NULL,
  "otherContactId" uuid NOT NULL,
  "createdByUserId" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "contact_people_search" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "listId" uuid,
  "query" text NOT NULL,
  "requested" integer NOT NULL,
  "found" integer DEFAULT 0 NOT NULL,
  "chargedCents" bigint DEFAULT 0 NOT NULL,
  "transactionId" text,
  "costUsdMicros" integer DEFAULT 0 NOT NULL,
  "createdByUserId" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "contactId" uuid,
  "sokoBotId" uuid
);

CREATE TABLE "contact_score" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "contactId" uuid NOT NULL,
  "userId" text NOT NULL,
  "familiarity" integer DEFAULT 0 NOT NULL,
  "importance" integer,
  "importanceSource" "ContactImportanceSource",
  "importanceReason" text,
  "importanceJudgedAt" timestamp(3) without time zone,
  "importanceJudgedAtCount" integer DEFAULT 0 NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "contact_search" (
  "contactId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "document" text NOT NULL,
  "search_vector" tsvector,
  "embedding" public.vector(768),
  "embeddedHash" text,
  "updatedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "contact_suggestion" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "listId" uuid NOT NULL,
  "searchId" uuid NOT NULL,
  "profileKey" text NOT NULL,
  "profileUrl" text NOT NULL,
  "name" text NOT NULL,
  "role" text,
  "organization" text,
  "location" text,
  "reason" text NOT NULL,
  "status" "ContactSuggestionStatus" DEFAULT 'SUGGESTED'::"ContactSuggestionStatus" NOT NULL,
  "contactId" uuid,
  "decidedByUserId" text,
  "decidedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "contact_x_follow" (
  "contactId" uuid NOT NULL,
  "userId" text NOT NULL,
  "followsUser" boolean DEFAULT false NOT NULL,
  "followedByUser" boolean DEFAULT false NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "coworker" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "url" text,
  "description" text,
  "image" text,
  "caption" text,
  "archivedAt" timestamp(3) without time zone,
  "isWhitelisted" boolean DEFAULT false NOT NULL,
  "baseURL" text,
  "capabilities" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "metadata" jsonb,
  "priority" integer DEFAULT 0 NOT NULL,
  "vendorId" uuid NOT NULL,
  "sokoBotId" uuid
);

CREATE TABLE "coworker_api_key" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "name" text,
  "keyHash" text NOT NULL,
  "keyStart" text NOT NULL,
  "expiresAt" timestamp(3) without time zone,
  "revokedAt" timestamp(3) without time zone,
  "coworkerId" text,
  "sokoBotId" uuid,
  "lastUsedAt" timestamp(3) without time zone
);

CREATE TABLE "coworker_assignment" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "coworkerId" text NOT NULL,
  "userId" text NOT NULL
);

CREATE TABLE "coworker_workspace_access" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "coworkerId" text NOT NULL,
  "workspaceId" uuid NOT NULL,
  "status" "CoworkerWorkspaceAccessStatus" DEFAULT 'PENDING'::"CoworkerWorkspaceAccessStatus" NOT NULL,
  "requestedByUserId" text,
  "resolvedAt" timestamp(3) without time zone,
  "resolvedById" text
);

CREATE TABLE "cuso_email_ask_opt_in" (
  "userId" text NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "cuso_email_thread" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "sokoBotId" uuid,
  "roomId" uuid,
  "rootChatMessageId" uuid,
  "state" "CusoEmailThreadState" NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "askKey" text,
  "askEmailId" text,
  "choiceEmailId" text,
  "resendInboxId" text NOT NULL,
  "resendThreadId" text
);

CREATE TABLE "data_room" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "workspaceId" uuid NOT NULL,
  "sourceScope" "FileSourceScope" NOT NULL,
  "ownerId" text NOT NULL,
  "folderPath" text NOT NULL,
  "storage" "DataRoomStorage" DEFAULT 'MOVING_IN'::"DataRoomStorage" NOT NULL,
  "createdByUserId" text NOT NULL,
  "token" text NOT NULL,
  "title" text,
  "logoFileId" uuid,
  "allowedDomains" text[] DEFAULT ARRAY[]::text[],
  "expiresAt" timestamp(3) without time zone,
  "allowDownload" boolean DEFAULT false NOT NULL,
  "watermark" boolean DEFAULT true NOT NULL,
  "notifyOnFirstVisit" boolean DEFAULT true NOT NULL,
  "welcomeNote" text,
  "company" jsonb
);

CREATE TABLE "data_room_colleague" (
  "roomId" uuid NOT NULL,
  "userId" text NOT NULL,
  "addedByUserId" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "data_room_entry" (
  "roomId" uuid NOT NULL,
  "path" text NOT NULL,
  "position" integer NOT NULL
);

CREATE TABLE "data_room_event" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "roomId" uuid NOT NULL,
  "memberId" uuid,
  "kind" "DataRoomEventKind" NOT NULL,
  "path" text
);

CREATE TABLE "data_room_member" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "roomId" uuid NOT NULL,
  "email" text NOT NULL,
  "name" text,
  "invitedByUserId" text,
  "expiresAt" timestamp(3) without time zone,
  "revokedAt" timestamp(3) without time zone,
  "folderPaths" text[] DEFAULT ARRAY[]::text[],
  "firstVisitAt" timestamp(3) without time zone,
  "lastVisitAt" timestamp(3) without time zone,
  "previousVisitAt" timestamp(3) without time zone,
  "codeHash" text,
  "codeExpiresAt" timestamp(3) without time zone,
  "codeAttempts" integer DEFAULT 0 NOT NULL,
  "sessionVersion" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "data_room_question" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "roomId" uuid NOT NULL,
  "memberId" uuid NOT NULL,
  "path" text NOT NULL,
  "body" text NOT NULL,
  "answer" text,
  "answeredByUserId" text,
  "answeredAt" timestamp(3) without time zone,
  "sharedAt" timestamp(3) without time zone
);

CREATE TABLE "data_table" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "projectId" uuid,
  "title" text NOT NULL,
  "description" text DEFAULT ''::text NOT NULL,
  "createdBy" text NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "archivedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "drive_google_sheet" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "resourceId" uuid NOT NULL,
  "spreadsheetId" text NOT NULL,
  "contentHash" text NOT NULL,
  "syncedAt" timestamp(3) without time zone NOT NULL,
  "lastError" text
);

CREATE TABLE "drive_share" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "token" text NOT NULL,
  "workspaceId" uuid NOT NULL,
  "sourceScope" "FileSourceScope" NOT NULL,
  "ownerId" text NOT NULL,
  "kind" "DriveShareKind" NOT NULL,
  "resourceId" uuid,
  "folderPath" text,
  "passwordHash" text,
  "failedUnlocks" integer DEFAULT 0 NOT NULL,
  "unlockLockedAt" timestamp(3) without time zone,
  "createdByUserId" text NOT NULL
);

CREATE TABLE "enterprise_contract" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "organizationId" text NOT NULL,
  "status" "EnterpriseContractStatus" DEFAULT 'draft'::"EnterpriseContractStatus" NOT NULL,
  "periodCount" integer NOT NULL,
  "activatedAt" timestamp(3) without time zone,
  "canceledAt" timestamp(3) without time zone,
  "seats" integer NOT NULL,
  "centsPerMonth" bigint NOT NULL,
  "oneTimeCents" bigint,
  "oneTimeExpiresAt" timestamp(3) without time zone,
  "paymentReference" text,
  "notes" text,
  "externalReference" text
);

CREATE TABLE "enterprise_contract_period" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "contractId" uuid NOT NULL,
  "periodStart" timestamp(3) without time zone NOT NULL,
  "periodEnd" timestamp(3) without time zone NOT NULL,
  "centsToGrant" bigint NOT NULL,
  "purchasedSeats" integer NOT NULL,
  "status" "EnterpriseContractPeriodStatus" DEFAULT 'scheduled'::"EnterpriseContractPeriodStatus" NOT NULL
);

CREATE TABLE "eval_lane" (
  "lane" integer NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "userId" text NOT NULL,
  "organizationId" text NOT NULL,
  "workspaceId" uuid NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "cusoBotId" uuid,
  "cusoProjectId" uuid,
  "world" jsonb NOT NULL
);

CREATE TABLE "eval_result" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "runId" uuid NOT NULL,
  "caseId" text NOT NULL,
  "suite" text NOT NULL,
  "repeat" integer NOT NULL,
  "position" integer NOT NULL,
  "status" "EvalResultStatus" DEFAULT 'PENDING'::"EvalResultStatus" NOT NULL,
  "startedAt" timestamp(3) without time zone,
  "finishedAt" timestamp(3) without time zone,
  "turnId" uuid,
  "state" jsonb,
  "checks" jsonb,
  "judge" jsonb,
  "judgeModel" text,
  "output" jsonb,
  "error" text,
  "costUsdMicros" bigint,
  "durationMs" integer
);

CREATE TABLE "eval_run" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "startedAt" timestamp(3) without time zone,
  "finishedAt" timestamp(3) without time zone,
  "trigger" "EvalRunTrigger" NOT NULL,
  "status" "EvalRunStatus" DEFAULT 'QUEUED'::"EvalRunStatus" NOT NULL,
  "suites" text[],
  "caseIds" text[],
  "repeats" integer NOT NULL,
  "commitSha" text,
  "commitMessage" text,
  "prNumber" integer,
  "environment" text NOT NULL,
  "label" text,
  "startedByUserId" text,
  "models" jsonb
);

CREATE TABLE "file_authorization_admission" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "workspaceId" uuid NOT NULL,
  "actorFingerprint" text NOT NULL,
  "epochVector" text NOT NULL,
  "purpose" text NOT NULL,
  "payloadDigest" text NOT NULL,
  "provider" text NOT NULL,
  "model" text NOT NULL,
  "inputTokens" integer NOT NULL,
  "admittedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "dispatchedAt" timestamp(3) without time zone,
  "outcome" text,
  "costUsd" numeric(12,6)
);

CREATE TABLE "file_chunk" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "versionId" uuid NOT NULL,
  "chunkId" text NOT NULL,
  "ordinal" integer NOT NULL,
  "anchor" jsonb,
  "text" text NOT NULL,
  "evidenceScopeId" uuid NOT NULL,
  "scopeVersion" integer NOT NULL,
  "inputDigest" text NOT NULL,
  "search_vector" tsvector
);

CREATE TABLE "file_collection" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "workspaceId" uuid NOT NULL,
  "ownerUserId" text NOT NULL,
  "name" text NOT NULL,
  "definition" jsonb NOT NULL,
  "sortBy" text,
  "sortOrder" text,
  "isShared" boolean DEFAULT false NOT NULL,
  "definitionVersion" integer DEFAULT 1 NOT NULL
);

CREATE TABLE "file_evidence_scope" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "workspaceId" uuid NOT NULL,
  "sourceKind" "FileSourceKind" NOT NULL,
  "sourceScope" "FileSourceScope" NOT NULL,
  "sourceId" text NOT NULL,
  "actorKinds" text[],
  "scopeVersion" integer DEFAULT 1 NOT NULL,
  "backfillCursor" text,
  "backfilledAt" timestamp(3) without time zone
);

CREATE TABLE "file_field_override" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "resourceId" uuid NOT NULL,
  "field" text NOT NULL,
  "labelId" uuid,
  "decision" "FileFieldOverrideDecision" NOT NULL,
  "evidenceScopeId" uuid NOT NULL,
  "contentRevision" integer NOT NULL,
  "vocabularyVersion" integer NOT NULL,
  "decidedByUserId" text NOT NULL,
  "decidedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "file_index_artifact" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "jobId" uuid NOT NULL,
  "attempt" integer NOT NULL,
  "fence" integer NOT NULL,
  "namespace" text NOT NULL,
  "kind" text NOT NULL,
  "state" "FileIndexArtifactState" DEFAULT 'ACTIVE'::"FileIndexArtifactState" NOT NULL,
  "purgedAt" timestamp(3) without time zone
);

CREATE TABLE "file_index_job" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "resourceId" uuid NOT NULL,
  "pipeline" "FileIndexJobPipeline" NOT NULL,
  "dedupeKey" text NOT NULL,
  "contentRevision" integer NOT NULL,
  "requiredScopeVersion" integer NOT NULL,
  "desiredGeneration" integer NOT NULL,
  "state" "FileIndexJobState" DEFAULT 'QUEUED'::"FileIndexJobState" NOT NULL,
  "attempt" integer DEFAULT 0 NOT NULL,
  "fence" integer DEFAULT 0 NOT NULL,
  "leaseOwner" text,
  "leaseExpiresAt" timestamp(3) without time zone,
  "runAfter" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "lastError" text,
  "completedAt" timestamp(3) without time zone,
  "revivals" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "file_label" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "resourceId" uuid NOT NULL,
  "labelId" uuid NOT NULL,
  "state" "FileMetadataState" NOT NULL,
  "provenance" "FileMetadataProvenance" NOT NULL,
  "evidenceScopeId" uuid NOT NULL,
  "evidenceDigest" text,
  "evidenceSnippet" text,
  "evidenceAnchor" jsonb,
  "contentRevision" integer NOT NULL,
  "vocabularyVersion" integer NOT NULL,
  "decidedByUserId" text,
  "decidedAt" timestamp(3) without time zone
);

CREATE TABLE "file_lineage" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "workspaceId" uuid NOT NULL,
  "sourceKind" "FileSourceKind" NOT NULL,
  "sourceScope" "FileSourceScope" NOT NULL,
  "rootId" text NOT NULL,
  "groupRevision" integer DEFAULT 1 NOT NULL
);

CREATE TABLE "file_project_link" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "resourceId" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "state" "FileMetadataState" NOT NULL,
  "provenance" "FileMetadataProvenance" NOT NULL,
  "evidenceScopeId" uuid NOT NULL,
  "evidenceDigest" text,
  "evidenceSnippet" text,
  "contentRevision" integer NOT NULL,
  "decidedByUserId" text,
  "decidedAt" timestamp(3) without time zone
);

CREATE TABLE "file_resource" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "workspaceId" uuid NOT NULL,
  "sourceKind" "FileSourceKind" NOT NULL,
  "sourceScope" "FileSourceScope" NOT NULL,
  "sourceId" text NOT NULL,
  "ownerUserId" text,
  "ownerOrganizationId" text,
  "sourceTaskId" text,
  "sourceProjectId" uuid,
  "displayName" text NOT NULL,
  "normalizedName" text NOT NULL,
  "mimeType" text,
  "sizeBytes" integer,
  "contentRevision" integer DEFAULT 1 NOT NULL,
  "metadataRevision" integer DEFAULT 1 NOT NULL,
  "aclRevision" integer DEFAULT 1 NOT NULL,
  "lifecycle" "FileResourceLifecycle" DEFAULT 'PENDING'::"FileResourceLifecycle" NOT NULL,
  "tombstonedAt" timestamp(3) without time zone,
  "lineageId" uuid,
  "sourceSequence" bigint
);

CREATE TABLE "file_result_window" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "workspaceId" uuid NOT NULL,
  "kind" "FileResultWindowKind" NOT NULL,
  "actorFingerprint" text NOT NULL,
  "bindingDigest" text NOT NULL,
  "epochVector" text NOT NULL,
  "entries" jsonb NOT NULL,
  "truncated" boolean DEFAULT false NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "rankingMode" text DEFAULT 'deterministic'::text NOT NULL
);

CREATE TABLE "file_version" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "resourceId" uuid NOT NULL,
  "revision" integer NOT NULL,
  "objectKey" text NOT NULL,
  "etag" text,
  "checksum" text,
  "sizeBytes" integer,
  "mimeType" text,
  "extractionState" "FileExtractionState" DEFAULT 'PENDING'::"FileExtractionState" NOT NULL,
  "extractionCoverage" double precision,
  "extractionReason" text,
  "extractorVersion" text,
  "textRevision" integer DEFAULT 0 NOT NULL,
  "indexGeneration" integer DEFAULT 1 NOT NULL
);

CREATE TABLE "fundraising_portfolio_company" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "contactId" uuid NOT NULL,
  "name" text NOT NULL,
  "website" text,
  "round" text,
  "date" text,
  "amountUsd" integer,
  "sourceUrl" text NOT NULL,
  "fetchedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "fundraising_prospect" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "contactId" uuid NOT NULL,
  "stage" "FundraisingStage" DEFAULT 'TO_RESEARCH'::"FundraisingStage" NOT NULL,
  "stageChangedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "ownerUserId" text,
  "ticketSize" text,
  "thesis" text,
  "committedUsd" integer,
  "notes" text,
  "source" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "lastDraftAt" timestamp(3) without time zone,
  "lastDraftSubject" text,
  "introAskedAt" timestamp(3) without time zone,
  "introDeclinedAt" timestamp(3) without time zone,
  "introMadeAt" timestamp(3) without time zone,
  "introViaContactId" uuid,
  "introViaUserId" text
);

CREATE TABLE "geocoded_place" (
  "query" text NOT NULL,
  "label" text,
  "latitude" double precision,
  "longitude" double precision,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "hermesMessage" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "role" text NOT NULL,
  "content" text NOT NULL,
  "kind" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "steps" jsonb,
  "durationMs" integer
);

CREATE TABLE "hermesPendingConnection" (
  "connectionId" text NOT NULL,
  "userId" text NOT NULL,
  "provider" text NOT NULL,
  "mode" text NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "history" (
  "id" text NOT NULL,
  "kind" "HistoryKind" NOT NULL,
  "entityId" text NOT NULL,
  "userId" text,
  "workspaceId" uuid,
  "organizationId" text,
  "title" text NOT NULL,
  "description" text,
  "status" text NOT NULL,
  "sortAt" timestamp(3) without time zone NOT NULL,
  "amount" bigint,
  "projectId" uuid,
  "agentId" text,
  "coworkerId" text,
  "bucketSlug" text,
  "archivedAt" timestamp(3) without time zone,
  "sokoBotId" uuid,
  "network" text
);

CREATE TABLE "invitation" (
  "id" text NOT NULL,
  "organizationId" text NOT NULL,
  "email" text NOT NULL,
  "role" text,
  "status" text NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "inviterId" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "jobShare" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "jobId" text,
  "token" text NOT NULL,
  "allowSearchIndexing" boolean DEFAULT true NOT NULL,
  "taskId" text,
  "projectId" uuid
);

CREATE TABLE "jwks" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "publicKey" text NOT NULL,
  "privateKey" text NOT NULL,
  "expiresAt" timestamp(3) without time zone,
  "alg" text,
  "crv" text
);

CREATE TABLE "marketing_strategy" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "plan" jsonb NOT NULL,
  "authorSokoBotId" uuid,
  "authorUserId" text,
  "authorTurnId" uuid,
  "approvedAt" timestamp(3) without time zone,
  "approvedByUserId" text,
  "monthReview" jsonb
);

CREATE TABLE "marketing_strategy_file" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "marketingStrategyId" uuid NOT NULL,
  "entryId" text NOT NULL,
  "fileResourceId" uuid NOT NULL,
  "mediaFileIds" text[] DEFAULT ARRAY[]::text[],
  "adAccountId" uuid,
  "adCampaignId" text,
  "searchAd" jsonb,
  "adReview" jsonb,
  "metaPackage" jsonb
);

CREATE TABLE "member" (
  "id" text NOT NULL,
  "userId" text NOT NULL,
  "organizationId" text NOT NULL,
  "role" text DEFAULT 'member'::text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "seatAssignedAt" timestamp(3) without time zone
);

CREATE TABLE "newsletter" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "name" text NOT NULL,
  "senderName" text NOT NULL,
  "replyTo" text NOT NULL,
  "brand" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "welcomeEmailEnabled" boolean DEFAULT false NOT NULL,
  "welcomeSubject" text,
  "welcomeBody" text,
  "publicSlug" text NOT NULL,
  "contactListId" uuid
);

CREATE TABLE "newsletter_event" (
  "id" uuid NOT NULL,
  "newsletterId" uuid NOT NULL,
  "issueId" uuid,
  "subscriberId" uuid,
  "sendId" uuid,
  "type" "NewsletterEventType" NOT NULL,
  "url" text,
  "occurredAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "providerEventId" text,
  "bounceType" text
);

CREATE TABLE "newsletter_issue" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "newsletterId" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "subject" text NOT NULL,
  "previewText" text,
  "template" text DEFAULT 'TEXT'::text NOT NULL,
  "content" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" "NewsletterIssueStatus" DEFAULT 'DRAFT'::"NewsletterIssueStatus" NOT NULL,
  "scheduledAt" timestamp(3) without time zone,
  "timezone" text,
  "sentAt" timestamp(3) without time zone,
  "approvedByUserId" text,
  "approvedAt" timestamp(3) without time zone,
  "creatorUserId" text,
  "creatorCoworkerId" text,
  "creatorSokoBotId" uuid,
  "taskId" text,
  "publicSlug" text NOT NULL,
  "revision" integer DEFAULT 0 NOT NULL,
  "leaseToken" uuid,
  "leaseExpiresAt" timestamp(3) without time zone,
  "lastError" text
);

CREATE TABLE "newsletter_send" (
  "id" uuid NOT NULL,
  "issueId" uuid NOT NULL,
  "subscriberId" uuid NOT NULL,
  "providerMessageId" text,
  "status" "NewsletterSendStatus" DEFAULT 'QUEUED'::"NewsletterSendStatus" NOT NULL,
  "sentAt" timestamp(3) without time zone,
  "error" text,
  "sendingDomainId" uuid,
  "attemptedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "newsletter_sending_domain" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "domain" text NOT NULL,
  "fromAddress" text NOT NULL,
  "resendDomainId" text NOT NULL,
  "status" "NewsletterSendingDomainStatus" DEFAULT 'PENDING'::"NewsletterSendingDomainStatus" NOT NULL,
  "dnsRecords" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "lastCheckedAt" timestamp(3) without time zone,
  "failureReason" text,
  "projectId" uuid NOT NULL,
  "warmupStartedAt" timestamp(3) without time zone,
  "warmupPausedAt" timestamp(3) without time zone,
  "warmupPauseReason" text,
  "warmupSentOnDayUtc" timestamp(3) without time zone,
  "warmupSentCount" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "newsletter_subscriber" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "newsletterId" uuid NOT NULL,
  "email" text NOT NULL,
  "name" text,
  "status" "NewsletterSubscriberStatus" DEFAULT 'PENDING'::"NewsletterSubscriberStatus" NOT NULL,
  "source" "NewsletterSubscriberSource" DEFAULT 'MANUAL'::"NewsletterSubscriberSource" NOT NULL,
  "consentAt" timestamp(3) without time zone,
  "confirmedAt" timestamp(3) without time zone,
  "unsubscribedAt" timestamp(3) without time zone,
  "bouncedAt" timestamp(3) without time zone,
  "welcomeSentAt" timestamp(3) without time zone,
  "welcomeLeaseExpiresAt" timestamp(3) without time zone,
  "contactId" uuid
);

CREATE TABLE "notice" (
  "id" text NOT NULL,
  "kind" "NoticeKind" DEFAULT 'ANNOUNCEMENT'::"NoticeKind" NOT NULL,
  "bodyMarkdown" text NOT NULL,
  "effectiveAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "isActive" boolean DEFAULT true NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "noticeAcknowledgment" (
  "id" text NOT NULL,
  "userId" text NOT NULL,
  "noticeId" text NOT NULL,
  "acknowledgedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "notification" (
  "id" text NOT NULL,
  "userId" text NOT NULL,
  "kind" "NotificationKind" NOT NULL,
  "referenceId" text NOT NULL,
  "eventId" text NOT NULL,
  "messageKey" text NOT NULL,
  "messageParams" text NOT NULL,
  "metadata" text,
  "isRead" boolean DEFAULT false NOT NULL,
  "readAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "inApp" boolean DEFAULT true NOT NULL,
  "emailId" text,
  "emailScheduledAt" timestamp(3) without time zone,
  "workspaceId" uuid,
  "organizationId" text,
  "publishId" text,
  "publishPush" boolean,
  "publishCreated" boolean,
  "publishQueuedAt" timestamp(3) without time zone,
  "publishNextAttemptAt" timestamp(3) without time zone,
  "network" text
);

CREATE TABLE "notification_preference" (
  "id" text NOT NULL,
  "userId" text NOT NULL,
  "category" text NOT NULL,
  "channel" text NOT NULL,
  "enabled" boolean NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "oauthAccessToken" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "token" text NOT NULL,
  "referenceId" text,
  "scopes" text[],
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "clientId" text NOT NULL,
  "sessionId" text,
  "refreshId" text,
  "userId" text,
  "revoked" timestamp(3) without time zone,
  "authorizationCodeId" text,
  "resources" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "requestedUserInfoClaims" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "confirmation" jsonb
);

CREATE TABLE "oauthClient" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp(3) without time zone,
  "clientId" text NOT NULL,
  "clientSecret" text,
  "disabled" boolean DEFAULT false NOT NULL,
  "skipConsent" boolean,
  "enableEndSession" boolean,
  "scopes" text[],
  "userId" text,
  "name" text,
  "uri" text,
  "icon" text,
  "contacts" text[],
  "tos" text,
  "policy" text,
  "softwareId" text,
  "softwareVersion" text,
  "softwareStatement" text,
  "redirectUris" text[],
  "postLogoutRedirectUris" text[],
  "tokenEndpointAuthMethod" text,
  "grantTypes" text[],
  "responseTypes" text[],
  "referenceId" text,
  "metadata" jsonb,
  "requirePKCE" boolean,
  "clientDiscoveryId" text,
  "subjectType" text,
  "clientCredentialsScopes" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "backchannelLogoutUri" text,
  "backchannelLogoutSessionRequired" boolean,
  "applicationType" text,
  "jwks" text,
  "jwksUri" text,
  "dpopBoundAccessTokens" boolean DEFAULT false NOT NULL,
  "signUpOrigin" text
);

CREATE TABLE "oauthClientAssertion" (
  "id" text NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "oauthClientResource" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP,
  "clientId" text NOT NULL,
  "resourceId" text NOT NULL,
  "metadata" jsonb
);

CREATE TABLE "oauthConsent" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "userId" text,
  "clientId" text NOT NULL,
  "referenceId" text,
  "scopes" text[],
  "resources" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "requestedUserInfoClaims" text[] DEFAULT ARRAY[]::text[] NOT NULL
);

CREATE TABLE "oauthRefreshToken" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "token" text NOT NULL,
  "clientId" text NOT NULL,
  "sessionId" text,
  "userId" text NOT NULL,
  "referenceId" text,
  "scopes" text[],
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "revoked" timestamp(3) without time zone,
  "authTime" timestamp(3) without time zone,
  "authorizationCodeId" text,
  "resources" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "requestedUserInfoClaims" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "confirmation" jsonb,
  "rotatedAt" timestamp(3) without time zone,
  "rotationReplayResponse" text,
  "rotationReplayExpiresAt" timestamp(3) without time zone
);

CREATE TABLE "oauthResource" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp(3) without time zone,
  "identifier" text NOT NULL,
  "name" text NOT NULL,
  "accessTokenTtl" integer,
  "refreshTokenTtl" integer,
  "signingAlgorithm" text,
  "signingKeyId" text,
  "allowedScopes" text[],
  "customClaims" jsonb,
  "dpopBoundAccessTokensRequired" boolean DEFAULT false NOT NULL,
  "disabled" boolean DEFAULT false NOT NULL,
  "policyVersion" integer DEFAULT 1 NOT NULL,
  "metadata" jsonb
);

CREATE TABLE "omi_daily_summary" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "date" text NOT NULL,
  "headline" text NOT NULL,
  "summary" text NOT NULL,
  "highlights" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "actionItems" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "snippetCount" integer DEFAULT 0 NOT NULL,
  "lastSnippetAt" timestamp(3) without time zone,
  "costUsd" double precision DEFAULT 0 NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "omi_snippet" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "externalId" text,
  "sessionId" text,
  "source" text NOT NULL,
  "recordedAt" timestamp(3) without time zone NOT NULL,
  "durationSeconds" integer,
  "audioBlobUrl" text,
  "transcript" text NOT NULL,
  "title" text,
  "summary" text,
  "keyPoints" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "actionItems" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "category" text,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "error" text,
  "costUsd" double precision,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "organization" (
  "id" text NOT NULL,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "logo" text,
  "metadata" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "stripeCustomerId" text,
  "preprodEnabled" boolean DEFAULT false NOT NULL
);

CREATE TABLE "organizationInviteLink" (
  "id" text NOT NULL,
  "token" text NOT NULL,
  "organizationId" text NOT NULL,
  "role" text DEFAULT 'member'::text NOT NULL,
  "createdByUserId" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "revokedAt" timestamp(3) without time zone,
  "maxUses" integer,
  "useCount" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "passkey" (
  "id" text NOT NULL,
  "name" text,
  "publicKey" text NOT NULL,
  "userId" text NOT NULL,
  "credentialID" text NOT NULL,
  "counter" integer NOT NULL,
  "deviceType" text NOT NULL,
  "backedUp" boolean NOT NULL,
  "transports" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "aaguid" text
);

CREATE TABLE "polar_order" (
  "polarOrderId" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "refundedAt" timestamp(3) without time zone
);

CREATE TABLE "polar_subscription" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "kind" "PolarSubscriptionKind" NOT NULL,
  "projectId" uuid,
  "organizationId" text NOT NULL,
  "polarSubscriptionId" text NOT NULL,
  "polarProductId" text NOT NULL,
  "tier" text NOT NULL,
  "interval" text NOT NULL,
  "status" text NOT NULL,
  "currentPeriodStart" timestamp(3) without time zone NOT NULL,
  "currentPeriodEnd" timestamp(3) without time zone NOT NULL,
  "cancelAtPeriodEnd" boolean DEFAULT false NOT NULL,
  "pendingPolarProductId" text,
  "lastPaidOrderId" text,
  "lastPaidAt" timestamp(3) without time zone,
  "lastPaidOrderRefundedAt" timestamp(3) without time zone,
  "endedAt" timestamp(3) without time zone,
  "polarEventAt" timestamp(3) without time zone NOT NULL,
  "planChangeClaimedAt" timestamp(3) without time zone,
  "revokeFailures" integer DEFAULT 0 NOT NULL,
  "revokeOwedAt" timestamp(3) without time zone
);

CREATE TABLE "preprod_access_change" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "targetType" text NOT NULL,
  "targetId" text NOT NULL,
  "enabled" boolean NOT NULL,
  "operatorId" text NOT NULL,
  "reason" character varying(500) NOT NULL
);

CREATE TABLE "project" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "workspaceId" uuid NOT NULL,
  "name" text NOT NULL,
  "briefing" text,
  "briefingUrl" text,
  "contextMd" text,
  "contextMdUrl" text,
  "contextMdUpdatedAt" timestamp(3) without time zone,
  "contextMdModel" text,
  "contextMdUpdatingSince" timestamp(3) without time zone,
  "contextMdVersion" integer DEFAULT 0 NOT NULL,
  "websiteUrl" text,
  "logo" text,
  "designMdUrl" text,
  "designMdExtractionId" text,
  "filesToken" text,
  "projectRevision" integer DEFAULT 0 NOT NULL,
  "calendarRevision" integer DEFAULT 0 NOT NULL,
  "closingAt" timestamp(3) without time zone,
  "closedAt" timestamp(3) without time zone,
  "latestUpdateMd" text,
  "latestUpdateMdUpdatedAt" timestamp(3) without time zone,
  "identifier" text,
  "taskCounter" integer DEFAULT 0 NOT NULL,
  "sitePlatform" text,
  "postingInstructionsMd" text,
  "studioLogoPosition" text,
  "studioBrandLook" jsonb,
  "studioBrandLookRevision" integer DEFAULT 0 NOT NULL,
  "presenterFileId" uuid,
  "presenterConsentAt" timestamp(3) without time zone,
  "competitorChecksSince" timestamp(3) without time zone,
  "testCopyOfProjectId" uuid,
  "testCopyTornDownAt" timestamp(3) without time zone,
  "cmoPendingAdBudget" jsonb,
  "cmoPictureStyle" text,
  "cmoPictureStyleSource" text,
  "studioBrandAssets" jsonb,
  "cmoVideoSettings" jsonb,
  "cmoChannelReviews" jsonb
);

CREATE TABLE "project_ad_account" (
  "id" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "connectionId" uuid NOT NULL,
  "provider" text NOT NULL,
  "externalAccountId" text NOT NULL,
  "loginCustomerId" text,
  "name" text NOT NULL,
  "currency" text NOT NULL,
  "timeZone" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "project_ad_connection" (
  "id" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "provider" text NOT NULL,
  "composioConnectedAccountId" text NOT NULL,
  "connectorUserId" text NOT NULL,
  "status" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "project_ad_market_ads_job" (
  "projectId" uuid NOT NULL,
  "requestKey" text NOT NULL,
  "stage" "ProjectAdMarketAdsJobStage" NOT NULL,
  "pendingTaskIds" text[],
  "collected" jsonb NOT NULL,
  "startedAt" timestamp(3) without time zone NOT NULL,
  "nextCheckAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "project_ad_market_profile" (
  "projectId" uuid NOT NULL,
  "keywords" text[],
  "locationCode" integer NOT NULL,
  "languageCode" text NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "project_ad_market_snapshot" (
  "id" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "kind" text NOT NULL,
  "requestKey" text NOT NULL,
  "payload" jsonb NOT NULL,
  "fetchedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "project_close_operation" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "state" "ProjectCloseOperationState" DEFAULT 'CLOSING'::"ProjectCloseOperationState" NOT NULL,
  "cutoffAt" timestamp(3) without time zone NOT NULL,
  "actorUserId" text,
  "reason" text,
  "seriesCursor" text,
  "attempts" integer DEFAULT 0 NOT NULL,
  "leaseToken" uuid,
  "leasedAt" timestamp(3) without time zone,
  "nextAttemptAt" timestamp(3) without time zone,
  "failureSummary" jsonb,
  "completedAt" timestamp(3) without time zone
);

CREATE TABLE "project_event" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "projectId" uuid NOT NULL,
  "closeOperationId" uuid,
  "eventKey" text NOT NULL,
  "kind" "ProjectEventKind" NOT NULL,
  "actorUserId" text,
  "reason" text,
  "payload" jsonb,
  "notificationHandledAt" timestamp(3) without time zone
);

CREATE TABLE "project_hide" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "projectId" uuid NOT NULL,
  "hiddenAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "project_identifier_alias" (
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "workspaceId" uuid NOT NULL,
  "identifier" text NOT NULL,
  "projectId" uuid NOT NULL
);

CREATE TABLE "project_image_asset" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "projectId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "jobId" uuid NOT NULL,
  "rootId" uuid NOT NULL,
  "parentId" uuid,
  "version" integer NOT NULL,
  "model" text NOT NULL,
  "prompt" text NOT NULL,
  "settings" jsonb NOT NULL,
  "blobPathname" text NOT NULL,
  "contentType" text NOT NULL,
  "width" integer NOT NULL,
  "height" integer NOT NULL,
  "bytes" integer NOT NULL,
  "checksum" text NOT NULL,
  "durationSeconds" integer,
  "mediaType" "ProjectImageMediaType" DEFAULT 'IMAGE'::"ProjectImageMediaType" NOT NULL,
  "backdropBlobPathname" text,
  "backdropContentType" text,
  "hiddenAt" timestamp(3) without time zone,
  "aiGenerated" boolean DEFAULT false NOT NULL
);

CREATE TABLE "project_image_headline" (
  "assetId" uuid NOT NULL,
  "text" text,
  "revision" integer DEFAULT 1 NOT NULL
);

CREATE TABLE "project_image_job" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "sessionId" uuid,
  "requestedByUserId" text NOT NULL,
  "kind" "ProjectImageJobKind" NOT NULL,
  "model" text NOT NULL,
  "prompt" text NOT NULL,
  "settings" jsonb NOT NULL,
  "referenceAssetIds" uuid[],
  "parentAssetId" uuid,
  "status" "ProjectImageJobStatus" DEFAULT 'PENDING'::"ProjectImageJobStatus" NOT NULL,
  "idempotencyKey" text NOT NULL,
  "submitLeaseAt" timestamp(3) without time zone,
  "submitAttempts" integer DEFAULT 0 NOT NULL,
  "falRequestId" text,
  "error" text,
  "submittedAt" timestamp(3) without time zone,
  "settledAt" timestamp(3) without time zone,
  "polledAt" timestamp(3) without time zone,
  "cancelRequestedAt" timestamp(3) without time zone,
  "lastPollError" text,
  "pollFailures" integer DEFAULT 0 NOT NULL,
  "settleLeaseAt" timestamp(3) without time zone,
  "settleLeaseOwner" text,
  "unreachableSource" text,
  "statusUnreachableSince" timestamp(3) without time zone,
  "resultUnreachableSince" timestamp(3) without time zone,
  "authUnreachableSince" timestamp(3) without time zone,
  "chargedCents" bigint,
  "transactionId" text,
  "refundTransactionId" text,
  "failureReason" text,
  "referenceFileIds" uuid[] DEFAULT ARRAY[]::uuid[],
  "productId" uuid,
  "productName" text,
  "batchId" uuid,
  "exportHeadline" text,
  "batchSlotId" uuid,
  "useProductCutout" boolean DEFAULT false NOT NULL,
  "productCutoutChecksum" text,
  "creativeDirection" text,
  "templateId" text,
  "variationIndex" integer,
  "lettering" text DEFAULT 'overlay'::text NOT NULL,
  "letteringQuoteCents" bigint,
  "referenceLibraryIds" uuid[] DEFAULT ARRAY[]::uuid[],
  "voiceBlobPathname" text,
  "pendingMediaUrl" text,
  "presenterConsentAt" timestamp(3) without time zone,
  "styleLayoutOnly" boolean DEFAULT false NOT NULL,
  "brandReferenceCount" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "project_image_prompt_snapshot" (
  "jobId" uuid NOT NULL,
  "finalPrompt" text NOT NULL,
  "templateId" text,
  "templateVersion" text,
  "creativeDirection" text,
  "variationIndex" integer,
  "brandContextHash" text NOT NULL,
  "brandLook" jsonb,
  "assemblyVersion" text NOT NULL,
  "experimentArm" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "route" text
);

CREATE TABLE "project_image_review" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "assetId" uuid NOT NULL,
  "decision" "ProjectImageReviewDecision" NOT NULL,
  "feedback" text,
  "decidedByUserId" text NOT NULL,
  "decidedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "project_image_session" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "createdByUserId" text NOT NULL,
  "eveSessionId" text NOT NULL,
  "title" text,
  "lastActivityAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "clientIntentId" text,
  "initialTurn" "ProjectImageInitialTurn" DEFAULT 'NONE'::"ProjectImageInitialTurn" NOT NULL,
  "initialTurnLeaseAt" timestamp(3) without time zone,
  "initialTurnLeaseOwner" text
);

CREATE TABLE "project_seo_action_task" (
  "id" uuid NOT NULL,
  "projectId" uuid,
  "observationId" uuid NOT NULL,
  "actionId" text NOT NULL,
  "taskId" text NOT NULL,
  "idempotencyKey" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "auditId" uuid
);

CREATE TABLE "project_seo_analysis" (
  "id" uuid NOT NULL,
  "projectId" uuid,
  "idempotencyKey" text NOT NULL,
  "requestHash" text NOT NULL,
  "kind" text NOT NULL,
  "status" text DEFAULT 'requested'::text NOT NULL,
  "taskId" text,
  "pageIds" uuid[],
  "scopeVersion" integer DEFAULT 0 NOT NULL,
  "request" jsonb NOT NULL,
  "requestedBy" text NOT NULL,
  "failureReason" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "auditId" uuid
);

CREATE TABLE "project_seo_audit_action_status" (
  "id" uuid NOT NULL,
  "observationId" uuid NOT NULL,
  "actionId" text NOT NULL,
  "status" text NOT NULL,
  "checkedObservationId" uuid NOT NULL,
  "pairs" jsonb NOT NULL,
  "closedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "project_seo_competitor" (
  "id" uuid NOT NULL,
  "projectId" uuid,
  "url" text NOT NULL,
  "confirmed" boolean DEFAULT false NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "auditId" uuid
);

CREATE TABLE "project_seo_derivation" (
  "id" uuid NOT NULL,
  "observationId" uuid NOT NULL,
  "feed" text NOT NULL,
  "state" text DEFAULT 'pending'::text NOT NULL,
  "reason" text,
  "attempts" integer DEFAULT 0 NOT NULL,
  "claimId" uuid,
  "claimedUntil" timestamp(3) without time zone,
  "input" jsonb,
  "result" jsonb,
  "resultAt" timestamp(3) without time zone,
  "rulesVersion" integer,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "project_seo_impact_verdict" (
  "id" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "changeSource" text NOT NULL,
  "suggestionId" uuid,
  "changedAt" timestamp(3) without time zone NOT NULL,
  "changeEarliest" timestamp(3) without time zone,
  "changeLatest" timestamp(3) without time zone,
  "pageUrl" text NOT NULL,
  "title" text,
  "kind" text,
  "property" text,
  "state" text DEFAULT 'waiting_crawl'::text NOT NULL,
  "reason" text,
  "lastInspectedAt" timestamp(3) without time zone,
  "crawledAt" timestamp(3) without time zone,
  "windowStart" date,
  "windowEnd" date,
  "attempts" integer DEFAULT 0 NOT NULL,
  "waits" integer DEFAULT 0 NOT NULL,
  "taskId" text,
  "input" jsonb,
  "verdict" jsonb,
  "verdictAt" timestamp(3) without time zone,
  "closingEvidence" jsonb,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "claimId" uuid,
  "claimedUntil" timestamp(3) without time zone,
  "measuredUrl" text,
  "recheckAuditId" uuid
);

CREATE TABLE "project_seo_keyword" (
  "id" uuid NOT NULL,
  "projectId" uuid,
  "keyword" text NOT NULL,
  "keywordKey" text NOT NULL,
  "countryCode" text NOT NULL,
  "languageCode" text NOT NULL,
  "pageId" uuid,
  "priority" text DEFAULT 'medium'::text NOT NULL,
  "saved" boolean DEFAULT true NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "auditId" uuid
);

CREATE TABLE "project_seo_observation" (
  "id" uuid NOT NULL,
  "projectId" uuid,
  "kind" text NOT NULL,
  "source" text NOT NULL,
  "sourceKey" text NOT NULL,
  "sourceTaskId" text,
  "sourceFileId" text,
  "ownerId" text,
  "pageIds" uuid[],
  "scopeVersion" integer DEFAULT 0 NOT NULL,
  "artifactHash" text NOT NULL,
  "payload" jsonb NOT NULL,
  "observedAt" timestamp(3) without time zone NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "auditId" uuid,
  "visibility" text DEFAULT 'PRIVATE'::text NOT NULL,
  "needsAuditRecheck" boolean DEFAULT false NOT NULL,
  "checkSummary" jsonb
);

CREATE TABLE "project_seo_page" (
  "id" uuid NOT NULL,
  "projectId" uuid,
  "url" text NOT NULL,
  "label" text DEFAULT ''::text NOT NULL,
  "relationship" text DEFAULT 'primary'::text NOT NULL,
  "relatedToPageId" uuid,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "auditId" uuid
);

CREATE TABLE "project_seo_rank_point" (
  "id" uuid NOT NULL,
  "observationId" uuid NOT NULL,
  "key" text NOT NULL,
  "observedAt" timestamp(3) without time zone NOT NULL,
  "position" double precision,
  "positionStatus" text NOT NULL,
  "checkedResults" double precision,
  "device" text
);

CREATE TABLE "project_seo_research" (
  "id" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "kind" text NOT NULL,
  "key" text NOT NULL,
  "payload" jsonb NOT NULL,
  "observedAt" timestamp(3) without time zone NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "project_seo_scope" (
  "id" uuid NOT NULL,
  "projectId" uuid,
  "name" text NOT NULL,
  "pageIds" uuid[],
  "version" integer DEFAULT 1 NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "auditId" uuid
);

CREATE TABLE "project_seo_suggestion" (
  "id" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "kind" text NOT NULL,
  "key" text NOT NULL,
  "source" text NOT NULL,
  "observationId" uuid,
  "title" text NOT NULL,
  "keyword" text,
  "pageUrl" text,
  "why" text NOT NULL,
  "body" text NOT NULL,
  "newText" text,
  "draft" text,
  "evidence" jsonb NOT NULL,
  "status" text DEFAULT 'open'::text NOT NULL,
  "doneAt" timestamp(3) without time zone,
  "checkedAt" timestamp(3) without time zone,
  "verifiedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "currentText" text,
  "element" text
);

CREATE TABLE "project_social_connection" (
  "id" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  "provider" text NOT NULL,
  "externalAccountId" text NOT NULL,
  "externalHandle" text,
  "composioConnectedAccountId" text NOT NULL,
  "status" text NOT NULL,
  "activeExternalAccountKey" text,
  "connectorUserId" text NOT NULL,
  "connectedAt" timestamp(3) without time zone,
  "disconnectedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "displayName" text,
  "avatarUrl" text,
  "statistics" jsonb,
  "performanceRefreshAttemptedAt" timestamp(3) without time zone,
  "performanceHeadFetchedAt" timestamp(3) without time zone,
  "performanceRefreshRequestedAt" timestamp(3) without time zone,
  "subscriptionType" text,
  "zernioProfileId" text,
  "executorProjectId" uuid
);

CREATE TABLE "project_social_connection_audit" (
  "id" uuid NOT NULL,
  "projectSocialConnectionId" uuid NOT NULL,
  "action" text NOT NULL,
  "actorId" text NOT NULL,
  "externalAccountId" text NOT NULL,
  "externalHandle" text,
  "providerOutcome" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "connectedAccountId" text,
  "zernioProfileId" text
);

CREATE TABLE "project_social_connection_intent" (
  "connectionId" text NOT NULL,
  "projectId" uuid NOT NULL,
  "initiatingUserId" text NOT NULL,
  "provider" text NOT NULL,
  "action" text NOT NULL,
  "socialConnectionId" uuid,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "authConfigId" text NOT NULL,
  "callbackRedeemedAt" timestamp(3) without time zone,
  "zernioConnectionId" text
);

CREATE TABLE "project_social_queue_slot" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "name" text NOT NULL,
  "weekday" integer NOT NULL,
  "minutesFromMidnight" integer NOT NULL,
  "timezone" text NOT NULL
);

CREATE TABLE "project_star" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "projectId" uuid NOT NULL,
  "starredAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "project_studio_product_catalog" (
  "projectId" uuid NOT NULL,
  "products" jsonb NOT NULL,
  "revision" integer NOT NULL
);

CREATE TABLE "project_trend_source" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "trendAccountId" uuid NOT NULL,
  "trackedCompetitorId" uuid,
  "role" "TrendSourceRole" NOT NULL,
  "addedBy" text NOT NULL,
  "removedAt" timestamp(3) without time zone
);

CREATE TABLE "push_device_consent" (
  "id" uuid NOT NULL,
  "userId" text NOT NULL,
  "channel" text NOT NULL,
  "revision" integer DEFAULT 0 NOT NULL,
  "revokedAt" timestamp(3) without time zone,
  "revocationCompletedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "push_device_registration" (
  "channel" text NOT NULL,
  "deviceId" text NOT NULL,
  "consentId" uuid NOT NULL,
  "revision" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "rateLimit" (
  "id" text NOT NULL,
  "key" text,
  "count" integer,
  "lastRequest" bigint
);

CREATE TABLE "reference_image" (
  "id" uuid NOT NULL,
  "libraryPath" text NOT NULL,
  "pathname" text NOT NULL,
  "width" integer NOT NULL,
  "height" integer NOT NULL,
  "title" text NOT NULL,
  "maker" text NOT NULL,
  "date" text NOT NULL,
  "source" text NOT NULL,
  "credit" text NOT NULL,
  "kind" text NOT NULL,
  "era" text NOT NULL,
  "description" text NOT NULL,
  "subjects" text[],
  "technique" text NOT NULL,
  "layout" text NOT NULL,
  "lettering" text NOT NULL,
  "palette" text[],
  "mood" text[],
  "suits" text[],
  "textAmount" text NOT NULL,
  "usable" integer NOT NULL,
  "embedding" public.vector(768),
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "composition" text
);

CREATE TABLE "seo_alert_handled" (
  "alertId" uuid NOT NULL,
  "runId" uuid NOT NULL,
  "reasons" text[],
  "note" text,
  "handledBy" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "handledAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "seo_audit" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "projectId" uuid,
  "name" text NOT NULL,
  "createdById" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "deletedAt" timestamp(3) without time zone,
  "archivedAt" timestamp(3) without time zone,
  "archivedTaskIds" text[] DEFAULT ARRAY[]::text[],
  "idempotencyKey" text,
  "requestHash" text
);

CREATE TABLE "seo_audit_chat_turn" (
  "id" uuid NOT NULL,
  "auditId" uuid NOT NULL,
  "userId" text NOT NULL,
  "idempotencyKey" text NOT NULL,
  "requestHash" text NOT NULL,
  "question" text NOT NULL,
  "response" text,
  "actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "scopeSnapshot" jsonb NOT NULL,
  "status" text DEFAULT 'running'::text NOT NULL,
  "model" text NOT NULL,
  "costUsd" double precision DEFAULT 0 NOT NULL,
  "leaseExpiresAt" timestamp(3) without time zone NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "completedAt" timestamp(3) without time zone,
  "visibility" text DEFAULT 'PRIVATE'::text NOT NULL,
  "usage" jsonb,
  "transactionId" text
);

CREATE TABLE "seo_connection" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "workspaceId" uuid NOT NULL,
  "userId" text NOT NULL,
  "provider" text NOT NULL,
  "status" text DEFAULT 'INHERIT'::text NOT NULL,
  "revision" integer DEFAULT 0 NOT NULL,
  "composioAccountId" text,
  "entityId" text,
  "authConfigId" text,
  "connectedAt" timestamp(3) without time zone,
  "accountCheckedAt" timestamp(3) without time zone,
  "accountEmail" text,
  "accountName" text,
  "accountPictureUrl" text
);

CREATE TABLE "seo_connection_intent" (
  "connectionId" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "workspaceId" uuid NOT NULL,
  "userId" text NOT NULL,
  "provider" text NOT NULL,
  "toolkit" text NOT NULL,
  "authConfigId" text NOT NULL,
  "connectorEntityId" text NOT NULL,
  "executorEntityId" text NOT NULL,
  "expectedRevision" integer NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "callbackRedeemedAt" timestamp(3) without time zone,
  "finalizedAt" timestamp(3) without time zone
);

CREATE TABLE "session" (
  "id" text NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "token" text NOT NULL,
  "createdAt" timestamp(3) without time zone NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL,
  "activeOrganizationId" text,
  "impersonatedBy" text
);

CREATE TABLE "sign_up_context" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "userId" text NOT NULL,
  "origin" text NOT NULL,
  "entries" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "clientId" text
);

CREATE TABLE "skill_catalog_entry" (
  "id" text NOT NULL,
  "source" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "installs" integer DEFAULT 0 NOT NULL,
  "rank" integer,
  "markdown" text,
  "markdownFetchedAt" timestamp(3) without time zone,
  "refreshedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "social_account_post" (
  "id" uuid NOT NULL,
  "connectionId" uuid NOT NULL,
  "externalId" text NOT NULL,
  "text" text NOT NULL,
  "publishedAt" timestamp(3) without time zone,
  "url" text,
  "metrics" jsonb NOT NULL,
  "additionalMetrics" jsonb NOT NULL,
  "fetchedAt" timestamp(3) without time zone NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "contentType" text DEFAULT 'unknown'::text NOT NULL,
  "postKind" text DEFAULT 'unknown'::text NOT NULL,
  "media" jsonb DEFAULT '[]'::jsonb NOT NULL
);

CREATE TABLE "social_comment" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "socialPostId" uuid NOT NULL,
  "provider" text NOT NULL,
  "externalCommentId" text NOT NULL,
  "authorName" text,
  "authorExternalId" text,
  "text" text NOT NULL,
  "commentedAt" timestamp(3) without time zone,
  "status" "SocialCommentStatus" DEFAULT 'NEW'::"SocialCommentStatus" NOT NULL,
  "reply" text,
  "replyExternalId" text,
  "note" text,
  "handledAt" timestamp(3) without time zone
);

CREATE TABLE "social_performance_snapshot" (
  "id" uuid NOT NULL,
  "connectionId" uuid NOT NULL,
  "date" date NOT NULL,
  "metrics" jsonb NOT NULL,
  "fetchedAt" timestamp(3) without time zone NOT NULL,
  "profileFetchedAt" timestamp(3) without time zone
);

CREATE TABLE "social_post" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "socialConnectionId" uuid,
  "provider" text NOT NULL,
  "text" text NOT NULL,
  "status" "SocialPostStatus" DEFAULT 'DRAFT'::"SocialPostStatus" NOT NULL,
  "scheduledAt" timestamp(3) without time zone,
  "timezone" text,
  "creatorUserId" text,
  "creatorCoworkerId" text,
  "creatorSokoBotId" uuid,
  "scheduledByUserId" text,
  "canceledAt" timestamp(3) without time zone,
  "publishedAt" timestamp(3) without time zone,
  "publishedExternalId" text,
  "publishedUrl" text,
  "lastError" text,
  "revision" integer DEFAULT 0 NOT NULL,
  "attemptCount" integer DEFAULT 0 NOT NULL,
  "lastAttemptAt" timestamp(3) without time zone,
  "leaseExpiresAt" timestamp(3) without time zone,
  "leaseToken" text,
  "nextAttemptAt" timestamp(3) without time zone,
  "media" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "scheduledByCoworkerId" text,
  "statistics" jsonb,
  "firstComment" text,
  "publishingThreadPartPosition" integer,
  "quotedPostId" uuid,
  "needsAttentionReason" text,
  "marketingStrategyId" uuid,
  "planning" jsonb,
  "firstCommentStatus" text
);

CREATE TABLE "social_post_publish_attempt" (
  "id" uuid NOT NULL,
  "socialPostId" uuid NOT NULL,
  "attempt" integer NOT NULL,
  "trigger" text NOT NULL,
  "actorUserId" text,
  "startedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "finishedAt" timestamp(3) without time zone,
  "outcome" text,
  "errorKind" text,
  "providerOutcome" text,
  "toolSlug" text,
  "externalId" text
);

CREATE TABLE "social_post_thread_part" (
  "id" uuid NOT NULL,
  "postId" uuid NOT NULL,
  "position" integer NOT NULL,
  "text" text NOT NULL,
  "media" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "externalPostId" text,
  "publishedAt" timestamp(3) without time zone,
  "error" text
);

CREATE TABLE "soko_bot" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "archivedAt" timestamp(3) without time zone,
  "name" text,
  "userId" text,
  "avatarSeed" text,
  "personalityTone" integer,
  "personalityDetail" integer,
  "personalityStyle" integer,
  "lastPolledAt" timestamp(3) without time zone,
  "lastInboxMessageAt" timestamp(3) without time zone,
  "lastSeenInboxAt" timestamp(3) without time zone,
  "consecutivePollErrors" integer DEFAULT 0 NOT NULL,
  "status" "SokoBotStatus" DEFAULT 'IDLE'::"SokoBotStatus" NOT NULL,
  "adminPausedAt" timestamp(3) without time zone,
  "eveSessionId" text,
  "runtimeVersion" text,
  "runtimeDeployment" text,
  "lastSandboxId" text,
  "lastSandboxStatus" text,
  "memoryVersion" integer DEFAULT 0 NOT NULL,
  "memoryHash" text,
  "lastActivityAt" timestamp(3) without time zone,
  "lastTurnAt" timestamp(3) without time zone,
  "lastSucceededAt" timestamp(3) without time zone,
  "lastFailedAt" timestamp(3) without time zone,
  "consecutiveTurnFailures" integer DEFAULT 0 NOT NULL,
  "avatarImageUrl" text,
  "versionId" text,
  "workspaceId" uuid NOT NULL,
  "ingestTimezone" text DEFAULT 'Europe/Berlin'::text NOT NULL,
  "lastBriefingAt" timestamp(3) without time zone,
  "followWholeBoard" boolean DEFAULT true NOT NULL,
  "proactivePaused" boolean DEFAULT false NOT NULL,
  "proactiveDailyLimit" integer DEFAULT 20 NOT NULL,
  "deletedAt" timestamp(3) without time zone,
  "createdByUserId" text,
  "projectId" uuid,
  "sharedRoomId" uuid,
  "mailAutoRead" boolean DEFAULT false NOT NULL,
  "avatarCode" text,
  "sandboxSetupCommands" text[] DEFAULT ARRAY[]::text[],
  "joinsTeamStandup" boolean DEFAULT false NOT NULL,
  "leftTeamStandupAt" timestamp(3) without time zone,
  "shareWorkContextInStandup" boolean DEFAULT true NOT NULL,
  "meetingPrepInBrief" boolean DEFAULT true NOT NULL,
  "meetingGuestResearch" boolean DEFAULT true NOT NULL,
  "meetingResearchCredits" integer DEFAULT 50 NOT NULL,
  "dailyCreditCap" integer
);

CREATE TABLE "soko_bot_account_question" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "turnId" uuid NOT NULL,
  "requestedByUserId" text,
  "destinationRoomId" uuid,
  "provider" text NOT NULL,
  "optionIds" uuid[],
  "shownAt" timestamp(3) without time zone,
  "answeredTurnId" uuid
);

CREATE TABLE "soko_bot_admin_action" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "operationId" text NOT NULL,
  "status" "SokoBotAdminActionStatus" NOT NULL,
  "sokoBotId" text NOT NULL,
  "userId" text NOT NULL,
  "operatorId" text NOT NULL,
  "action" text NOT NULL,
  "targetId" text,
  "reason" text NOT NULL,
  "before" jsonb,
  "after" jsonb,
  "errorKind" text,
  "errorDetail" text,
  "requestId" text,
  "traceId" text
);

CREATE TABLE "soko_bot_authored_version" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "summary" text DEFAULT ''::text NOT NULL,
  "model" text NOT NULL,
  "inferenceRegion" text,
  "systemPrompt" text NOT NULL,
  "skills" text[],
  "capabilities" text[],
  "archivedAt" timestamp(3) without time zone,
  "createdById" text
);

CREATE TABLE "soko_bot_authority_spend" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "grantId" text NOT NULL,
  "operationKey" text,
  "turnId" uuid NOT NULL,
  "toolCallId" text NOT NULL,
  "capability" text NOT NULL,
  "images" integer DEFAULT 0 NOT NULL,
  "videos" integer DEFAULT 0 NOT NULL,
  "credits" double precision DEFAULT 0 NOT NULL,
  "status" text DEFAULT 'RESERVED'::text NOT NULL
);

CREATE TABLE "soko_bot_context_snapshot" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "generatedAt" timestamp(3) without time zone NOT NULL,
  "turnId" uuid NOT NULL,
  "schemaVersion" integer NOT NULL,
  "hash" text NOT NULL,
  "packet" jsonb NOT NULL,
  "byteSize" integer NOT NULL,
  "tokenEstimate" integer NOT NULL,
  "counts" jsonb NOT NULL,
  "omissions" jsonb NOT NULL
);

CREATE TABLE "soko_bot_delegation" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "turnId" uuid NOT NULL,
  "toolCallId" text NOT NULL,
  "kind" "SokoBotDelegationKind" NOT NULL,
  "action" text NOT NULL,
  "outcome" text,
  "error" text,
  "taskId" text,
  "lastSeenStatus" text,
  "lastSeenEventId" text,
  "lastSeenEventAt" timestamp(3) without time zone,
  "followUp" text,
  "followUpTurnId" uuid,
  "followUpAllows" jsonb,
  "authority" jsonb,
  "network" text,
  "preprodGeneration" integer
);

CREATE TABLE "soko_bot_delivery" (
  "id" uuid NOT NULL,
  "turnId" uuid NOT NULL,
  "destinationKind" text DEFAULT 'CHAT_ROOM'::text NOT NULL,
  "destinationId" text DEFAULT 'NONE'::text NOT NULL,
  "purpose" text DEFAULT 'FINAL'::text NOT NULL,
  "roomId" uuid,
  "messageId" uuid,
  "status" "SokoBotDeliveryStatus" DEFAULT 'PENDING'::"SokoBotDeliveryStatus" NOT NULL,
  "reason" text,
  "lastErrorCategory" text,
  "attempts" integer DEFAULT 0 NOT NULL,
  "leaseToken" text,
  "leaseUntil" timestamp(3) without time zone,
  "nextAttemptAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "publishedAt" timestamp(3) without time zone
);

CREATE TABLE "soko_bot_effect_outbox" (
  "id" uuid NOT NULL,
  "receiptId" uuid NOT NULL,
  "purpose" text NOT NULL,
  "payload" jsonb NOT NULL,
  "status" "SokoBotDeliveryStatus" DEFAULT 'PENDING'::"SokoBotDeliveryStatus" NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "leaseToken" text,
  "leaseUntil" timestamp(3) without time zone,
  "nextAttemptAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "lastErrorCategory" text,
  "reason" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "publishedAt" timestamp(3) without time zone
);

CREATE TABLE "soko_bot_event" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "turnId" uuid NOT NULL,
  "eveEventId" text NOT NULL,
  "eveStartIndex" integer NOT NULL,
  "sequence" integer NOT NULL,
  "type" text NOT NULL,
  "summary" text,
  "payload" jsonb,
  "toolName" text,
  "toolCallId" text,
  "toolStatus" text,
  "durationMs" integer,
  "providerAt" timestamp(3) without time zone
);

CREATE TABLE "soko_bot_event_inbox" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "botId" uuid NOT NULL,
  "eventId" text NOT NULL,
  "entityId" text NOT NULL,
  "purpose" text NOT NULL,
  "turnId" uuid NOT NULL,
  "designatedHandlerBotId" uuid,
  "network" text
);

CREATE TABLE "soko_bot_installed_skill" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "userId" text NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "description" text NOT NULL,
  "markdown" text NOT NULL,
  "sourceUrl" text NOT NULL,
  "sourceRef" text
);

CREATE TABLE "soko_bot_integration" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "provider" text NOT NULL,
  "composioAccountId" text NOT NULL,
  "status" "SokoBotIntegrationStatus" DEFAULT 'PENDING'::"SokoBotIntegrationStatus" NOT NULL,
  "connectedAt" timestamp(3) without time zone,
  "lastError" text,
  "cursor" jsonb,
  "lastIngestAt" timestamp(3) without time zone,
  "name" text,
  "logoUrl" text,
  "lastErrorAt" timestamp(3) without time zone,
  "pendingComposioAccountId" text,
  "connectorUserId" text,
  "calendarVisibility" "CalendarVisibility" DEFAULT 'BUSY'::"CalendarVisibility" NOT NULL,
  "hiddenCalendarEventIds" text[] DEFAULT ARRAY[]::text[] NOT NULL
);

CREATE TABLE "soko_bot_intent" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "roomId" uuid,
  "requesterId" text NOT NULL,
  "parentIntentId" uuid,
  "originatingTurnId" uuid NOT NULL,
  "desiredOutcome" text NOT NULL,
  "targetIds" jsonb NOT NULL,
  "allowedActions" jsonb NOT NULL,
  "acceptanceCriteria" jsonb NOT NULL,
  "evidenceIds" jsonb NOT NULL,
  "revision" integer DEFAULT 1 NOT NULL,
  "state" text DEFAULT 'ACTIVE'::text NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "soko_bot_intent_outcome" (
  "id" uuid NOT NULL,
  "intentId" uuid NOT NULL,
  "intentRevision" integer NOT NULL,
  "evidenceRevision" text NOT NULL,
  "state" "SokoBotFulfillmentState" DEFAULT 'UNKNOWN'::"SokoBotFulfillmentState" NOT NULL,
  "criteriaResults" jsonb NOT NULL,
  "evidenceIds" jsonb NOT NULL,
  "remainingSteps" jsonb NOT NULL,
  "blockerKind" text,
  "verifierVersion" text NOT NULL,
  "assessedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "soko_bot_lab_run" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "userId" text NOT NULL,
  "turnId" uuid NOT NULL,
  "scenarioId" text NOT NULL,
  "versionId" text NOT NULL,
  "passed" integer NOT NULL,
  "total" integer NOT NULL,
  "checks" jsonb NOT NULL,
  "judge" jsonb,
  "judgeModel" text
);

CREATE TABLE "soko_bot_legacy_message" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "userId" text NOT NULL,
  "role" text NOT NULL,
  "content" text NOT NULL,
  "kind" text,
  "stepCount" integer DEFAULT 0 NOT NULL,
  "durationMs" integer
);

CREATE TABLE "soko_bot_mail_draft" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "provider" text NOT NULL,
  "draftId" text NOT NULL,
  "to" text[],
  "subject" text NOT NULL,
  "turnId" text NOT NULL,
  "sentAt" timestamp(3) without time zone,
  "sentByTurnId" text
);

CREATE TABLE "soko_bot_mcp_server" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "name" text NOT NULL,
  "url" text NOT NULL,
  "authKind" text NOT NULL,
  "credentialCiphertext" text,
  "credentialKeyId" text,
  "tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "toolsRefreshedAt" timestamp(3) without time zone,
  "lastError" text,
  "createdByUserId" text NOT NULL
);

CREATE TABLE "soko_bot_memory_revision" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "version" integer NOT NULL,
  "hash" text NOT NULL,
  "markdown" text NOT NULL,
  "source" text NOT NULL,
  "sourceTurnId" uuid
);

CREATE TABLE "soko_bot_model_call" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "turnId" uuid NOT NULL,
  "role" text NOT NULL,
  "label" text,
  "requestedModel" text NOT NULL,
  "answeredModel" text,
  "provider" text,
  "region" text,
  "zeroDataRetention" boolean,
  "inputTokens" integer DEFAULT 0 NOT NULL,
  "cacheReadTokens" integer DEFAULT 0 NOT NULL,
  "cacheWriteTokens" integer DEFAULT 0 NOT NULL,
  "outputTokens" integer DEFAULT 0 NOT NULL,
  "costUsdMicros" bigint DEFAULT 0 NOT NULL,
  "generationId" text,
  "failed" boolean DEFAULT false NOT NULL
);

CREATE TABLE "soko_bot_model_evaluation" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "kind" "SokoBotModelEvaluationKind" NOT NULL,
  "label" text NOT NULL,
  "inUseModel" text,
  "models" jsonb NOT NULL,
  "cases" jsonb NOT NULL
);

CREATE TABLE "soko_bot_nudge" (
  "id" uuid NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "key" text NOT NULL,
  "lastAt" timestamp(3) without time zone NOT NULL,
  "acknowledgedAt" timestamp(3) without time zone,
  "escalationCount" integer DEFAULT 0 NOT NULL,
  "expiresAt" timestamp(3) without time zone,
  "lastDeliveredAt" timestamp(3) without time zone,
  "lastDeliveryId" uuid,
  "nextCheckAt" timestamp(3) without time zone,
  "pendingTurnId" uuid,
  "resolvedAt" timestamp(3) without time zone,
  "revision" integer DEFAULT 1 NOT NULL,
  "snoozedUntil" timestamp(3) without time zone,
  "state" text DEFAULT 'ACTIVE'::text NOT NULL
);

CREATE TABLE "soko_bot_pending_decision" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "turnId" uuid NOT NULL,
  "requestedByUserId" text,
  "workspaceId" uuid NOT NULL,
  "toolName" text NOT NULL,
  "proposal" jsonb NOT NULL,
  "reason" text NOT NULL,
  "status" "SokoBotDecisionStatus" DEFAULT 'PENDING'::"SokoBotDecisionStatus" NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "resolvedAt" timestamp(3) without time zone,
  "resolvedByUserId" text,
  "resultingTurnId" uuid,
  "resultingEntityId" text,
  "intentId" uuid
);

CREATE TABLE "soko_bot_runtime_event" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "turnId" uuid NOT NULL,
  "sessionId" text NOT NULL,
  "startIndex" integer NOT NULL,
  "eventId" text NOT NULL,
  "type" text NOT NULL,
  "data" jsonb NOT NULL,
  "occurredAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "soko_bot_secret" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "name" text NOT NULL,
  "ciphertext" text NOT NULL,
  "keyId" text NOT NULL,
  "shellAccess" boolean DEFAULT false NOT NULL,
  "createdByUserId" text NOT NULL
);

CREATE TABLE "soko_bot_setting" (
  "id" text DEFAULT 'singleton'::text NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "defaultVersionId" text,
  "disabledAt" timestamp(3) without time zone,
  "disabledByUserId" text,
  "disabledReason" text,
  "standupPausedAt" timestamp(3) without time zone
);

CREATE TABLE "soko_bot_task_action_claim" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "taskId" text NOT NULL,
  "triggeringEventId" text NOT NULL,
  "actionKind" text NOT NULL,
  "handlerBotId" uuid NOT NULL,
  "turnId" uuid NOT NULL,
  "receiptId" uuid,
  "fencingToken" integer DEFAULT 1 NOT NULL,
  "leaseExpiresAt" timestamp(3) without time zone
);

CREATE TABLE "soko_bot_task_watch" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "taskId" text NOT NULL,
  "lastSeenEventAt" timestamp(3) without time zone NOT NULL,
  "lastSeenStatus" text,
  "lastSeenEventId" text
);

CREATE TABLE "soko_bot_tool_call" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "turnId" uuid NOT NULL,
  "toolCallId" text NOT NULL,
  "capability" text NOT NULL,
  "inputHash" text NOT NULL,
  "status" "SokoBotToolCallStatus" DEFAULT 'PENDING'::"SokoBotToolCallStatus" NOT NULL,
  "result" jsonb,
  "errorKind" text,
  "errorDetail" text,
  "input" jsonb,
  "actorBotId" uuid,
  "committedAt" timestamp(3) without time zone,
  "disposition" "SokoBotActionDisposition",
  "effectEventId" text,
  "observedVersion" text,
  "operationKey" text,
  "targetId" text,
  "verification" "SokoBotActionVerification" DEFAULT 'NONE'::"SokoBotActionVerification" NOT NULL,
  "replayedReceiptId" uuid
);

CREATE TABLE "soko_bot_turn" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "requestedByUserId" text,
  "workspaceId" uuid NOT NULL,
  "source" "SokoBotTurnSource" NOT NULL,
  "status" "SokoBotTurnStatus" DEFAULT 'QUEUED'::"SokoBotTurnStatus" NOT NULL,
  "route" "SokoBotTurnRoute",
  "clientTurnId" text NOT NULL,
  "userMessage" text NOT NULL,
  "finalAnswer" text,
  "classification" jsonb,
  "classifierModel" text,
  "classifierVersion" text,
  "classifierLatencyMs" integer,
  "classificationFailed" boolean DEFAULT false NOT NULL,
  "capabilityNames" text[] NOT NULL,
  "eveSessionId" text,
  "eveTurnId" text,
  "eveStreamIndex" integer DEFAULT '-1'::integer NOT NULL,
  "activeUiStreamId" text,
  "continuationTokenCiphertext" text,
  "continuationTokenKeyId" text,
  "modelId" text,
  "runtimeVersion" text,
  "usage" jsonb,
  "costUsdMicros" bigint,
  "leaseToken" text,
  "leaseExpiresAt" timestamp(3) without time zone,
  "reconcilerHeartbeatAt" timestamp(3) without time zone,
  "deadlineAt" timestamp(3) without time zone NOT NULL,
  "cancellationRequestedAt" timestamp(3) without time zone,
  "startedAt" timestamp(3) without time zone,
  "completedAt" timestamp(3) without time zone,
  "durationMs" integer,
  "errorKind" text,
  "errorDetail" text,
  "chatMentionId" uuid,
  "chatResponseMessageId" uuid,
  "askedByUserId" text,
  "versionId" text,
  "qualityScore" integer,
  "qualityVerdict" jsonb,
  "qualityModel" text,
  "judgedAt" timestamp(3) without time zone,
  "ownerFeedback" integer,
  "ownerFeedbackAt" timestamp(3) without time zone,
  "chainDepth" integer DEFAULT 0 NOT NULL,
  "overheadCostUsdMicros" bigint DEFAULT 0 NOT NULL,
  "destinationAudience" jsonb,
  "destinationRoomId" uuid,
  "fulfillmentState" "SokoBotFulfillmentState" DEFAULT 'UNKNOWN'::"SokoBotFulfillmentState" NOT NULL,
  "intentId" uuid,
  "intentRevision" integer,
  "responseContract" jsonb,
  "parentTurnId" uuid,
  "backgroundTitle" text,
  "runnerDiagnosticAt" timestamp(3) without time zone,
  "modelReason" text,
  "network" text,
  "preprodGeneration" integer,
  "question" text
);

CREATE TABLE "soko_bot_watch" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "sokoBotId" uuid NOT NULL,
  "turnId" uuid NOT NULL,
  "kind" text NOT NULL,
  "targetId" text NOT NULL,
  "projectId" text,
  "then" text NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "status" text DEFAULT 'WAITING'::text NOT NULL,
  "outcome" text,
  "firedAt" timestamp(3) without time zone,
  "firedTurnId" uuid,
  "authority" jsonb
);

CREATE TABLE "subscription" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "plan" text NOT NULL,
  "referenceId" text NOT NULL,
  "stripeCustomerId" text,
  "stripeSubscriptionId" text,
  "status" text DEFAULT 'incomplete'::text NOT NULL,
  "periodStart" timestamp(3) without time zone,
  "periodEnd" timestamp(3) without time zone,
  "trialStart" timestamp(3) without time zone,
  "trialEnd" timestamp(3) without time zone,
  "cancelAtPeriodEnd" boolean DEFAULT false,
  "cancelAt" timestamp(3) without time zone,
  "canceledAt" timestamp(3) without time zone,
  "endedAt" timestamp(3) without time zone,
  "seats" integer,
  "billingInterval" text,
  "stripeScheduleId" text
);

CREATE TABLE "sync_metadata" (
  "id" text NOT NULL,
  "key" text NOT NULL,
  "lastSyncedAt" timestamp(3) without time zone NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "cursorId" text
);

CREATE TABLE "table_change" (
  "id" uuid NOT NULL,
  "tableId" uuid NOT NULL,
  "batchId" uuid NOT NULL,
  "actorId" text NOT NULL,
  "actorKind" text NOT NULL,
  "taskId" text,
  "rowId" uuid,
  "columnId" uuid,
  "before" jsonb NOT NULL,
  "after" jsonb NOT NULL,
  "evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "sequence" bigint DEFAULT nextval('table_change_sequence_seq'::regclass) NOT NULL
);

CREATE TABLE "table_column" (
  "id" uuid NOT NULL,
  "tableId" uuid NOT NULL,
  "name" text NOT NULL,
  "description" text DEFAULT ''::text NOT NULL,
  "type" text NOT NULL,
  "options" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "position" integer NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "width" integer,
  "wrap" boolean,
  "defaultValue" jsonb
);

CREATE TABLE "table_operation" (
  "id" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "actorId" text NOT NULL,
  "key" text NOT NULL,
  "requestHash" text NOT NULL,
  "tableId" uuid NOT NULL,
  "result" jsonb NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "table_row" (
  "id" uuid NOT NULL,
  "tableId" uuid NOT NULL,
  "values" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "archivedAt" timestamp(3) without time zone,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "position" double precision DEFAULT EXTRACT(epoch FROM clock_timestamp()) NOT NULL
);

CREATE TABLE "table_task_scope" (
  "id" uuid NOT NULL,
  "tableId" uuid NOT NULL,
  "taskId" text NOT NULL,
  "rowIds" text[],
  "columnIds" text[],
  "createdBy" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE "table_view" (
  "id" uuid NOT NULL,
  "tableId" uuid NOT NULL,
  "name" text NOT NULL,
  "definition" jsonb NOT NULL,
  "version" integer DEFAULT 1 NOT NULL
);

CREATE TABLE "task" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "ownerId" text,
  "name" text NOT NULL,
  "description" text,
  "status" "TaskStatus" DEFAULT 'DRAFT'::"TaskStatus" NOT NULL,
  "assigneeId" text,
  "organizationId" text,
  "archivedAt" timestamp(3) without time zone,
  "workspaceId" uuid NOT NULL,
  "projectId" uuid,
  "pendingVendorGrantId" uuid,
  "grantResumeStatus" "GrantResumeStatus",
  "creatorUserId" text,
  "creatorCoworkerId" text,
  "creatorSokoBotId" uuid,
  "assigneeSokoBotId" uuid,
  "assigneeUserId" text,
  "visibility" "TaskVisibility" DEFAULT 'PUBLIC'::"TaskVisibility" NOT NULL,
  "runAt" timestamp(3) without time zone,
  "scheduleId" uuid,
  "automaticTags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "manualTags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "rejectedTags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "tagContentRevision" integer DEFAULT 1 NOT NULL,
  "tagClassificationState" text DEFAULT 'unclassified'::text NOT NULL,
  "tagClassificationAttempts" integer DEFAULT 0 NOT NULL,
  "tagClassificationLease" text,
  "tagClassificationAvailableAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "tagVocabularyVersion" integer DEFAULT 1 NOT NULL,
  "priority" "TaskPriority" DEFAULT 'NONE'::"TaskPriority" NOT NULL,
  "number" integer,
  "dueOn" date,
  "parentTaskId" text,
  "position" double precision,
  "previousAutomaticTags" text[] DEFAULT ARRAY[]::text[] NOT NULL
);

CREATE TABLE "taskEvent" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "taskId" text NOT NULL,
  "status" "TaskStatus",
  "comment" text,
  "userId" text,
  "coworkerId" text,
  "authenticationUrl" text,
  "channel" "Channel" DEFAULT 'SOKOSUMI'::"Channel" NOT NULL,
  "cents" bigint,
  "sokoBotId" uuid,
  "network" text
);

CREATE TABLE "task_due_date_change" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "taskId" text NOT NULL,
  "fromDueOn" date NOT NULL,
  "toDueOn" date NOT NULL,
  "actorUserId" text
);

CREATE TABLE "task_event_mention" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "taskEventId" text NOT NULL,
  "taskId" text NOT NULL,
  "userId" text NOT NULL,
  "answeredAt" timestamp(3) without time zone
);

CREATE TABLE "task_file" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "taskId" text NOT NULL,
  "name" text NOT NULL,
  "fileUrl" text,
  "mimeType" text,
  "size" bigint,
  "uploadedByUserId" text,
  "uploadedByCoworkerId" text,
  "sourceUrl" text,
  "status" "TaskFileStatus" DEFAULT 'READY'::"TaskFileStatus" NOT NULL,
  "origin" "TaskFileOrigin" DEFAULT 'USER_UPLOAD'::"TaskFileOrigin" NOT NULL,
  "uploadedBySokoBotId" uuid
);

CREATE TABLE "task_follower" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "taskId" text NOT NULL,
  "userId" text NOT NULL
);

CREATE TABLE "task_identifier_alias" (
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "projectId" uuid NOT NULL,
  "number" integer NOT NULL,
  "taskId" text NOT NULL
);

CREATE TABLE "task_link" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "fromTaskId" text NOT NULL,
  "toTaskId" text NOT NULL,
  "type" "TaskLinkType" NOT NULL,
  "note" text
);

CREATE TABLE "task_moment_delivery" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "userId" text NOT NULL,
  "taskId" text NOT NULL,
  "momentKey" text NOT NULL,
  "channel" text NOT NULL,
  "retryAt" timestamp(3) without time zone
);

CREATE TABLE "task_participant" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "taskId" text NOT NULL,
  "userId" text NOT NULL
);

CREATE TABLE "task_schedule" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "workspaceId" uuid NOT NULL,
  "organizationId" text,
  "ownerId" text,
  "creatorUserId" text,
  "creatorCoworkerId" text,
  "creatorSokoBotId" uuid,
  "state" "TaskScheduleState" DEFAULT 'ACTIVE'::"TaskScheduleState" NOT NULL,
  "expr" text NOT NULL,
  "timezone" text NOT NULL,
  "intervalDays" integer,
  "anchorAt" timestamp(3) without time zone NOT NULL,
  "ruleEffectiveFrom" timestamp(3) without time zone NOT NULL,
  "endsMode" "TaskScheduleEndsMode" DEFAULT 'NEVER'::"TaskScheduleEndsMode" NOT NULL,
  "endsOn" timestamp(3) without time zone,
  "targetRunCount" integer,
  "releasedCount" integer DEFAULT 0 NOT NULL,
  "nextRunAt" timestamp(3) without time zone,
  "revision" integer DEFAULT 0 NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "projectId" uuid,
  "visibility" "TaskVisibility" DEFAULT 'PUBLIC'::"TaskVisibility" NOT NULL,
  "assigneeId" text,
  "assigneeSokoBotId" uuid,
  "assigneeUserId" text,
  "epochId" uuid NOT NULL
);

CREATE TABLE "task_schedule_create_operation" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "workspaceId" uuid NOT NULL,
  "operationId" uuid NOT NULL,
  "requestFingerprint" text NOT NULL,
  "scheduleId" uuid NOT NULL
);

CREATE TABLE "task_schedule_run" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "releasedTaskId" text,
  "epochId" uuid NOT NULL,
  "originalScheduledAt" timestamp(3) without time zone NOT NULL,
  "effectiveScheduledAt" timestamp(3) without time zone NOT NULL,
  "state" "TaskScheduleRunState" NOT NULL,
  "sourceWorkspaceId" uuid NOT NULL,
  "sourceType" "CalendarSourceType" NOT NULL,
  "sourceProjectId" uuid,
  "actorUserId" text,
  "timezone" text NOT NULL,
  "scheduleId" uuid NOT NULL,
  "actorCoworkerId" text,
  "manual" boolean DEFAULT false NOT NULL
);

CREATE TABLE "task_view_preference" (
  "id" uuid NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "userId" text NOT NULL,
  "workspaceId" uuid NOT NULL,
  "query" character varying(1000) NOT NULL
);

CREATE TABLE "task_workspace_tag" (
  "taskId" text NOT NULL,
  "labelId" uuid NOT NULL,
  "state" "TaskWorkspaceTagState" DEFAULT 'MANUAL'::"TaskWorkspaceTagState" NOT NULL
);

CREATE TABLE "task_workspace_tag_decision" (
  "taskId" text NOT NULL,
  "labelId" uuid NOT NULL,
  "state" "TaskWorkspaceTagDecisionState" NOT NULL
);

CREATE TABLE "team_standup" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "organizationId" text NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "roomId" uuid,
  "timeOfDay" text DEFAULT '09:00'::text NOT NULL,
  "weekdays" integer[] DEFAULT ARRAY[1, 2, 3, 4, 5],
  "timezone" text DEFAULT 'Europe/Berlin'::text NOT NULL,
  "costCapUsdMicros" bigint DEFAULT 100000 NOT NULL,
  "nextRunAt" timestamp(3) without time zone,
  "lastRunAt" timestamp(3) without time zone,
  "weekInReviewWeekday" integer DEFAULT 1 NOT NULL,
  "weekInReviewNextRunAt" timestamp(3) without time zone
);

CREATE TABLE "team_standup_run" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "standupId" uuid NOT NULL,
  "scheduledFor" timestamp(3) without time zone NOT NULL,
  "status" text NOT NULL,
  "messageId" uuid,
  "lines" jsonb,
  "matches" jsonb,
  "costUsdMicros" bigint DEFAULT 0 NOT NULL,
  "error" text,
  "kind" text DEFAULT 'DAILY'::text NOT NULL
);

CREATE TABLE "tracked_competitor" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "projectId" uuid NOT NULL,
  "name" text NOT NULL,
  "nameKey" text NOT NULL,
  "researchKey" text,
  "websiteUrl" text,
  "pricingUrl" text,
  "instagramHandle" text,
  "facebookHandle" text,
  "source" "TrackedCompetitorSource" NOT NULL,
  "memberEditedAt" timestamp(3) without time zone,
  "removedAt" timestamp(3) without time zone,
  "removals" integer DEFAULT 0 NOT NULL,
  "linkedinHandle" text,
  "tiktokHandle" text,
  "xHandle" text,
  "youtubeHandle" text
);

CREATE TABLE "trend_account" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "platform" "TrendPlatform" NOT NULL,
  "canonicalHandle" text NOT NULL,
  "externalAccountId" text,
  "displayName" text,
  "profileUrl" text,
  "followerCount" bigint,
  "status" "TrendAccountStatus" DEFAULT 'ACTIVE'::"TrendAccountStatus" NOT NULL,
  "baselinePostCount" integer DEFAULT 0 NOT NULL,
  "medianPrimary" double precision,
  "medianSecondary" double precision,
  "baselineUpdatedAt" timestamp(3) without time zone,
  "lastPolledAt" timestamp(3) without time zone,
  "nextPollAt" timestamp(3) without time zone,
  "pollLeaseUntil" timestamp(3) without time zone,
  "consecutiveErrors" integer DEFAULT 0 NOT NULL,
  "lastError" text
);

CREATE TABLE "trend_account_niche" (
  "id" uuid NOT NULL,
  "trendAccountId" uuid NOT NULL,
  "gtmModel" text NOT NULL,
  "nicheKey" text NOT NULL,
  "isCuratedSeed" boolean DEFAULT false NOT NULL
);

CREATE TABLE "trend_pattern" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "trendPostId" uuid NOT NULL,
  "platform" "TrendPlatform" NOT NULL,
  "patternTitle" text NOT NULL,
  "hookType" text NOT NULL,
  "formatArchetype" text NOT NULL,
  "hookTemplate" text NOT NULL,
  "structureSteps" jsonb NOT NULL,
  "visualMechanics" text NOT NULL,
  "ctaMechanism" text NOT NULL,
  "whyItWorked" text NOT NULL,
  "nicheTags" text[] DEFAULT ARRAY[]::text[],
  "isNonRepeatableNoise" boolean DEFAULT false NOT NULL,
  "extractionModel" text NOT NULL,
  "extractionCostUsd" double precision DEFAULT 0 NOT NULL
);

CREATE TABLE "trend_post" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "trendAccountId" uuid NOT NULL,
  "platform" "TrendPlatform" NOT NULL,
  "externalPostId" text NOT NULL,
  "postUrl" text NOT NULL,
  "publishedAt" timestamp(3) without time zone NOT NULL,
  "format" text NOT NULL,
  "caption" text,
  "thumbnailUrl" text,
  "durationSec" integer,
  "views" bigint,
  "likes" integer,
  "comments" integer,
  "shares" integer,
  "saves" integer,
  "adActiveDays" integer,
  "adEuReach" bigint,
  "primaryMetric" double precision,
  "secondaryMetric" double precision,
  "primaryMultiple" double precision,
  "breakoutScore" double precision,
  "isBreakout" boolean DEFAULT false NOT NULL,
  "metricsRefreshedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "transcript" text
);

CREATE TABLE "user" (
  "id" text NOT NULL,
  "name" text NOT NULL,
  "email" text NOT NULL,
  "emailVerified" boolean NOT NULL,
  "image" text,
  "createdAt" timestamp(3) without time zone NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "stripeCustomerId" text,
  "marketingOptIn" boolean DEFAULT false NOT NULL,
  "termsAccepted" boolean DEFAULT false NOT NULL,
  "notificationsOptIn" boolean DEFAULT true NOT NULL,
  "role" text DEFAULT 'user'::text NOT NULL,
  "banned" boolean DEFAULT false,
  "banReason" text,
  "banExpires" timestamp(3) without time zone,
  "preferredOrganizationId" text,
  "logo" text,
  "metadata" text,
  "pushOptIn" boolean DEFAULT false NOT NULL,
  "hideRoomUnreadCount" boolean DEFAULT false NOT NULL,
  "firstName" text,
  "lastName" text,
  "tagDirectMessages" boolean DEFAULT false NOT NULL,
  "hideWeekFromStandup" boolean DEFAULT false NOT NULL,
  "preprodEnabled" boolean DEFAULT false NOT NULL
);

CREATE TABLE "utmAttribution" (
  "id" text NOT NULL,
  "userId" text NOT NULL,
  "utmSource" text NOT NULL,
  "utmMedium" text,
  "utmCampaign" text,
  "utmTerm" text,
  "utmContent" text,
  "referrer" text,
  "landingPage" text,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "capturedAt" timestamp(3) without time zone NOT NULL,
  "convertedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE "vendor" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "logoLight" text,
  "logoDark" text,
  "createdByUserId" text,
  "listed" boolean DEFAULT true NOT NULL
);

CREATE TABLE "vendor_grant" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "vendorId" uuid NOT NULL,
  "workspaceId" uuid NOT NULL,
  "permission" "VendorPermission" NOT NULL,
  "status" "VendorGrantStatus" DEFAULT 'PENDING'::"VendorGrantStatus" NOT NULL,
  "resolvedAt" timestamp(3) without time zone,
  "resolvedById" text,
  "requestedByUserId" text,
  "grantedOnWorkspaceCreate" boolean DEFAULT false NOT NULL
);

CREATE TABLE "vendor_member" (
  "id" text NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "vendorId" uuid NOT NULL,
  "userId" text NOT NULL,
  "role" "VendorMemberRole" NOT NULL
);

CREATE TABLE "vendor_member_invite" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "vendorId" uuid NOT NULL,
  "email" text NOT NULL,
  "role" "VendorMemberRole" NOT NULL,
  "status" "VendorMemberInviteStatus" DEFAULT 'PENDING'::"VendorMemberInviteStatus" NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "invitedById" text,
  "acceptedByUserId" text,
  "resolvedAt" timestamp(3) without time zone
);

CREATE TABLE "verification" (
  "id" text NOT NULL,
  "identifier" text NOT NULL,
  "value" text NOT NULL,
  "expiresAt" timestamp(3) without time zone NOT NULL,
  "createdAt" timestamp(3) without time zone,
  "updatedAt" timestamp(3) without time zone
);

CREATE TABLE "workspace" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "userId" text,
  "organizationId" text,
  "calendarRevision" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "workspace_ad_data_consent" (
  "workspaceId" uuid NOT NULL,
  "shareForImprovement" boolean DEFAULT false NOT NULL,
  "allowTraining" boolean DEFAULT false NOT NULL,
  "decidedByUserId" text NOT NULL,
  "decidedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "policyVersion" text NOT NULL
);

CREATE TABLE "workspace_label" (
  "id" uuid NOT NULL,
  "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) without time zone NOT NULL,
  "workspaceId" uuid NOT NULL,
  "kind" "FileLabelKind" NOT NULL,
  "displayName" text NOT NULL,
  "normalizedName" text NOT NULL,
  "description" text,
  "aliases" text[],
  "mergedIntoId" uuid,
  "archivedAt" timestamp(3) without time zone,
  "vocabularyVersion" integer DEFAULT 1 NOT NULL,
  "createdByUserId" text,
  "color" "TagColor",
  "isTaskPreset" boolean DEFAULT false NOT NULL,
  "customColor" character varying(7)
);

CREATE OR REPLACE FUNCTION calendar_access_cleanup_on_member_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  organization_workspace_id UUID;
  pending_notification_emails JSONB;
BEGIN
  SELECT id INTO organization_workspace_id
  FROM shared."workspace"
  WHERE "organizationId" = OLD."organizationId";

  IF organization_workspace_id IS NULL THEN
    RETURN OLD;
  END IF;

  -- Hold the same lock as the publisher across cleanup and the revoke event,
  -- so no stale membership snapshot can fan out after removal commits.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'calendar-members:' || organization_workspace_id::TEXT,
      0
    )
  );

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', id,
    'emailId', "emailId",
    'emailScheduledAt', "emailScheduledAt"
  )), '[]'::jsonb)
  INTO pending_notification_emails
  FROM shared."notification"
  WHERE "userId" = OLD."userId"
    AND "workspaceId" = organization_workspace_id
    AND "emailId" IS NOT NULL
    AND "emailScheduledAt" > CURRENT_TIMESTAMP;

  DELETE FROM shared."notification"
  WHERE "userId" = OLD."userId"
    AND "workspaceId" = organization_workspace_id;

  PERFORM shared.enqueue_calendar_invalidation(
    organization_workspace_id,
    NULL,
    NULL,
    jsonb_build_object(
      'kind', 'calendar_access_revoked',
      'userId', OLD."userId",
      'organizationId', OLD."organizationId",
      'pendingNotificationEmails', pending_notification_emails
    )
  );

  RETURN OLD;
END;
$function$
;

CREATE OR REPLACE FUNCTION calendar_membership_fence_on_member_insert()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  organization_workspace_id UUID;
BEGIN
  SELECT id INTO organization_workspace_id
  FROM shared."workspace"
  WHERE "organizationId" = NEW."organizationId";

  IF organization_workspace_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended(
        'calendar-members:' || organization_workspace_id::TEXT,
        0
      )
    );
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION cancel_grant_pending_tasks_on_grant_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE shared."task"
  SET
    "status" = 'CANCELED'::shared."TaskStatus",
    "grantResumeStatus" = NULL,
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE "pendingVendorGrantId" = OLD."id"
    AND "status"::text = 'GRANT_PENDING'
    AND "archivedAt" IS NULL;

  RETURN OLD;
END;
$function$
;

CREATE OR REPLACE FUNCTION chat_room_external_discoverability_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD."discoverability" IS DISTINCT FROM 'external' THEN
    RETURN NEW;
  END IF;

  IF NEW."discoverability" IS NOT DISTINCT FROM 'external' THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM shared."chat_room_user_member" m
    WHERE m."roomId" = OLD."id"
      AND m."access" = 'guest'
  ) THEN
    RAISE EXCEPTION 'cannot change discoverability while guest members remain'
      USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM shared."chat_room_guest_invitation" i
    WHERE i."roomId" = OLD."id"
      AND i."status" = 'pending'
      AND i."expiresAt" > NOW()
  ) THEN
    RAISE EXCEPTION 'cannot change discoverability while pending guest invitations remain'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION chat_room_guest_access_external_only()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  room_discoverability text;
BEGIN
  IF NEW."access" = 'guest' THEN
    SELECT r."discoverability"
    INTO room_discoverability
    FROM shared."chat_room" r
    WHERE r."id" = NEW."roomId"
    FOR UPDATE;

    IF room_discoverability IS DISTINCT FROM 'external' THEN
      RAISE EXCEPTION 'guest access is only allowed on external channels'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION chat_room_guest_invitation_external_only()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  room_discoverability text;
  room_kind text;
BEGIN
  SELECT r."discoverability", r."kind"
  INTO room_discoverability, room_kind
  FROM shared."chat_room" r
  WHERE r."id" = NEW."roomId"
  FOR UPDATE;

  IF room_discoverability IS DISTINCT FROM 'external'
    OR room_kind IS DISTINCT FROM 'channel' THEN
    RAISE EXCEPTION 'guest invitations are only allowed on external channels'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION chat_room_hard_leave_on_organization_member_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  actor_name text;
  left_room_ids uuid[];
BEGIN
  SELECT COALESCE(NULLIF(BTRIM(u."name"), ''), 'Someone')
  INTO actor_name
  FROM shared."user" u
  WHERE u."id" = OLD."userId";

  IF actor_name IS NULL THEN
    actor_name := 'Someone';
  END IF;

  SELECT COALESCE(array_agg(m."roomId"), ARRAY[]::uuid[])
  INTO left_room_ids
  FROM shared."chat_room_user_member" m
  INNER JOIN shared."chat_room" r ON r."id" = m."roomId"
  WHERE m."userId" = OLD."userId"
    AND r."organizationId" = OLD."organizationId";

  IF cardinality(left_room_ids) = 0 THEN
    RETURN OLD;
  END IF;

  -- Channel timeline "left" for the leaver (same shape as app membership status).
  INSERT INTO shared."chat_room_message" (
    "id",
    "roomId",
    "content",
    "senderUserId",
    "senderCoworkerId",
    "metadata",
    "createdAt"
  )
  SELECT
    gen_random_uuid(),
    r."id",
    actor_name || ' left',
    NULL,
    NULL,
    jsonb_build_object(
      'membership',
      jsonb_build_object(
        'action', 'left',
        'subject',
        jsonb_build_object(
          'type', 'user',
          'id', OLD."userId",
          'name', actor_name
        )
      )
    ),
    CURRENT_TIMESTAMP
  FROM shared."chat_room" r
  WHERE r."id" = ANY (left_room_ids)
    AND r."kind" = 'channel';

  -- Status insert is raw SQL (no Prisma @updatedAt). Bump room activity so
  -- lists ordered by updatedAt surface the leave.
  UPDATE shared."chat_room" r
  SET "updatedAt" = CURRENT_TIMESTAMP
  WHERE r."id" = ANY (left_room_ids)
    AND r."kind" = 'channel';

  DELETE FROM shared."chat_room_read_state" rs
  WHERE rs."userId" = OLD."userId"
    AND rs."roomId" = ANY (left_room_ids);

  DELETE FROM shared."chat_room_user_member" m
  WHERE m."userId" = OLD."userId"
    AND m."roomId" = ANY (left_room_ids);

  -- Rooms left with zero humans: kill pending guest invites / live invite
  -- links so force-archive cannot leave accept-able pending invites hanging
  -- (accept already rejects archived rooms; this cleans status).
  UPDATE shared."chat_room_guest_invitation" gi
  SET
    "status" = 'revoked',
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE gi."status" = 'pending'
    AND gi."roomId" = ANY (left_room_ids)
    AND NOT EXISTS (
      SELECT 1
      FROM shared."chat_room_user_member" m
      WHERE m."roomId" = gi."roomId"
    );

  UPDATE shared."chat_room_guest_invite_link" l
  SET "revokedAt" = CURRENT_TIMESTAMP
  WHERE l."revokedAt" IS NULL
    AND l."roomId" = ANY (left_room_ids)
    AND NOT EXISTS (
      SELECT 1
      FROM shared."chat_room_user_member" m
      WHERE m."roomId" = l."roomId"
    );

  -- Soft-archive channels left with zero humans (restorable). A shared Soko
  -- Bot's room stays open: the join trigger only adds members to an
  -- unarchived room, so archiving it would lock out everyone who joins later.
  UPDATE shared."chat_room" r
  SET
    "archivedAt" = CURRENT_TIMESTAMP,
    "updatedAt" = CURRENT_TIMESTAMP
  WHERE r."id" = ANY (left_room_ids)
    AND r."kind" = 'channel'
    AND r."archivedAt" IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM shared."chat_room_user_member" m
      WHERE m."roomId" = r."id"
    )
    AND NOT EXISTS (
      SELECT 1
      FROM shared."soko_bot" b
      WHERE b."sharedRoomId" = r."id"
    );

  -- Empty directs: hard-delete. Soft-archive would keep directKey and block
  -- create-or-get; product archive API already forbids archiving directs.
  DELETE FROM shared."chat_room" r
  WHERE r."id" = ANY (left_room_ids)
    AND r."kind" = 'direct'
    AND NOT EXISTS (
      SELECT 1
      FROM shared."chat_room_user_member" m
      WHERE m."roomId" = r."id"
    );

  RETURN OLD;
END;
$function$
;

CREATE OR REPLACE FUNCTION chat_room_join_shared_soko_bot_rooms_on_member_insert()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  joined_room_ids uuid[];
BEGIN
  PERFORM 1 FROM shared."organization" WHERE "id" = NEW."organizationId" FOR SHARE;

  WITH joined AS (
    INSERT INTO shared."chat_room_user_member" ("id", "roomId", "userId", "access", "createdAt")
    SELECT gen_random_uuid(), r."id", NEW."userId", 'member', CURRENT_TIMESTAMP
    FROM shared."soko_bot" b
    JOIN shared."workspace" w ON w."id" = b."workspaceId"
    JOIN shared."chat_room" r ON r."id" = b."sharedRoomId"
    WHERE b."userId" IS NULL
      AND b."deletedAt" IS NULL
      AND w."organizationId" = NEW."organizationId"
      AND r."organizationId" = NEW."organizationId"
      AND r."kind" = 'channel'
      AND r."archivedAt" IS NULL
    ON CONFLICT ("roomId", "userId") DO NOTHING
    RETURNING "roomId"
  )
  SELECT COALESCE(array_agg("roomId"), ARRAY[]::uuid[])
  INTO joined_room_ids
  FROM joined;

  IF cardinality(joined_room_ids) = 0 THEN
    RETURN NEW;
  END IF;

  -- A newcomer starts caught up: what was said before they joined was not
  -- addressed to them.
  INSERT INTO shared."chat_room_read_state" ("id", "roomId", "userId", "lastReadAt", "createdAt", "updatedAt")
  SELECT gen_random_uuid(), room_id, NEW."userId", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  FROM unnest(joined_room_ids) AS room_id
  ON CONFLICT ("roomId", "userId") DO NOTHING;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION clear_moved_task_workspace_tags()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    DELETE FROM shared."task_workspace_tag" WHERE "taskId" = NEW.id;
    DELETE FROM shared."task_workspace_tag_decision" WHERE "taskId" = NEW.id;
    RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION contact_search_on_channel_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  PERFORM shared.contact_search_refresh(id)
  FROM (SELECT DISTINCT "contactId" AS id FROM old_rows) touched;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION contact_search_on_channel_insert()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  PERFORM shared.contact_search_refresh(id)
  FROM (SELECT DISTINCT "contactId" AS id FROM new_rows) touched;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION contact_search_on_channel_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  PERFORM shared.contact_search_refresh(id)
  FROM (
    SELECT o."contactId" AS id FROM old_rows o JOIN new_rows n USING ("id")
    WHERE o."contactId" <> n."contactId" OR o."value" <> n."value"
    UNION
    SELECT n."contactId" FROM old_rows o JOIN new_rows n USING ("id")
    WHERE o."contactId" <> n."contactId" OR o."value" <> n."value"
  ) touched;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION contact_search_on_contact()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  PERFORM shared.contact_search_refresh(NEW."id");
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION contact_search_refresh(target uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO shared."contact_search" ("contactId", "workspaceId", "document", "search_vector", "updatedAt")
  SELECT c."id", c."workspaceId", d.document, to_tsvector('simple', d.document), CURRENT_TIMESTAMP
  FROM shared."contact" c
  CROSS JOIN LATERAL (
    SELECT lower(public.unaccent(concat_ws(E'\n',
      c."name", c."organization", c."role", c."location",
      lower(c."stage"::text),
      CASE WHEN c."kind" = 'ORGANIZATION' THEN 'organization company' END,
      c."summary", c."whyInteresting", c."nextStep",
      (SELECT string_agg(ch."value" || ' ' || regexp_replace(ch."value", '[@./:_-]+', ' ', 'g'), ' ')
         FROM shared."contact_channel" ch WHERE ch."contactId" = c."id")
    ))) AS document
  ) d
  WHERE c."id" = target
  ON CONFLICT ("contactId") DO UPDATE
    SET "document" = EXCLUDED."document",
        "search_vector" = EXCLUDED."search_vector",
        "updatedAt" = EXCLUDED."updatedAt"
    WHERE "contact_search"."document" IS DISTINCT FROM EXCLUDED."document";
END;
$function$
;

CREATE OR REPLACE FUNCTION enforce_task_project_workspace_placement()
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
      RAISE EXCEPTION 'task projectId must reference a project in the same workspace as workspaceId'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION enqueue_calendar_feature_invalidation(old_workspace_id uuid, new_workspace_id uuid, old_project_id uuid, new_project_id uuid, invalidation_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF old_workspace_id IS NOT DISTINCT FROM new_workspace_id THEN
    IF new_workspace_id IS NOT NULL THEN
      PERFORM shared.enqueue_calendar_invalidation(
        new_workspace_id,
        old_project_id,
        new_project_id,
        invalidation_payload
      );
    END IF;
    RETURN;
  END IF;

  IF old_workspace_id IS NOT NULL THEN
    PERFORM shared.enqueue_calendar_invalidation(
      old_workspace_id,
      old_project_id,
      NULL,
      invalidation_payload
    );
  END IF;
  IF new_workspace_id IS NOT NULL THEN
    PERFORM shared.enqueue_calendar_invalidation(
      new_workspace_id,
      NULL,
      new_project_id,
      invalidation_payload
    );
  END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION enqueue_calendar_invalidation(target_workspace_id uuid, old_project_id uuid, new_project_id uuid, invalidation_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
  invalidation_id UUID := gen_random_uuid();
  transaction_dedupe_key TEXT;
  project_ids UUID[] := ARRAY(
    SELECT DISTINCT project_id
    FROM unnest(ARRAY[old_project_id, new_project_id]) AS project_id
    WHERE project_id IS NOT NULL
  );
  workspace_revision INTEGER;
BEGIN
  transaction_dedupe_key := txid_current()::TEXT || CASE
    WHEN invalidation_payload->>'kind' = 'calendar_access_revoked'
      THEN ':calendar-revoke:' || target_workspace_id::TEXT || ':' ||
        COALESCE(invalidation_payload->>'userId', invalidation_id::TEXT)
    ELSE ':calendar:' || target_workspace_id::TEXT
  END;

  -- One transaction can touch thousands of occurrence rows. Keep one durable
  -- workspace invalidation and merge the affected Project scopes into it.
  IF invalidation_payload->>'kind' = 'calendar_access_revoked' THEN
    PERFORM 1
    FROM shared."calendar_invalidation_outbox"
    WHERE "dedupeKey" = transaction_dedupe_key;
    IF FOUND THEN
      RETURN;
    END IF;
  ELSE
    UPDATE shared."calendar_invalidation_outbox" AS existing
    SET
      "projectId" = NULL,
      payload = existing.payload || jsonb_build_object(
        'kind', 'calendar_changed',
        'projectIds', ARRAY(
          SELECT DISTINCT project_id
          FROM (
            SELECT jsonb_array_elements_text(
              COALESCE(existing.payload->'projectIds', '[]'::JSONB)
            )::UUID AS project_id
            UNION ALL
            SELECT unnest(project_ids)
          ) AS affected_projects
        )
      )
    WHERE existing."dedupeKey" = transaction_dedupe_key;

    IF FOUND THEN
      RETURN;
    END IF;
  END IF;

  PERFORM 1
  FROM shared."workspace"
  WHERE id = target_workspace_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- A global sequence gives every committed invalidation a monotonic token
  -- without taking parent-row locks after a Task/occurrence row is locked.
  workspace_revision := nextval(
    'shared.calendar_invalidation_revision_seq'
  );

  INSERT INTO shared."calendar_invalidation_outbox" (
    id,
    "createdAt",
    "workspaceId",
    "projectId",
    "dedupeKey",
    "calendarRevision",
    payload,
    attempts,
    "nextAttemptAt"
  ) VALUES (
    invalidation_id,
    CURRENT_TIMESTAMP,
    target_workspace_id,
    CASE
      WHEN old_project_id IS NOT DISTINCT FROM new_project_id
        THEN new_project_id
      ELSE NULL
    END,
    transaction_dedupe_key,
    workspace_revision,
    invalidation_payload || jsonb_build_object(
      'workspaceId', target_workspace_id,
      'calendarRevision', workspace_revision,
      'projectIds', project_ids
    ),
    0,
    CURRENT_TIMESTAMP
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION erase_calendar_outbox_for_workspace_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  DELETE FROM shared."calendar_invalidation_outbox"
  WHERE "workspaceId" = OLD.id;
  RETURN OLD;
END;
$function$
;

CREATE OR REPLACE FUNCTION history_bucket_slug_from_metadata(metadata jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT COALESCE(
    shared.history_slugify(metadata ->> 'coworker_slug'),
    shared.history_slugify(metadata ->> 'coworker_name'),
    shared.history_slugify(metadata ->> 'model_name')
  );
$function$
;

CREATE OR REPLACE FUNCTION history_image_amount(job_id uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE
AS $function$
  SELECT GREATEST(
    COALESCE(j."chargedCents", 0)
      - COALESCE(
          (
            SELECT t."amount"
            FROM mainnet."Transaction" AS t
            WHERE t."id" = j."refundTransactionId"
          ),
          0
        ),
    0
  )::BIGINT
  FROM shared."project_image_job" AS j
  WHERE j."id" = job_id;
$function$
;

CREATE OR REPLACE FUNCTION history_slugify(value text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT NULLIF(
    regexp_replace(
      regexp_replace(lower(btrim(value)), '[^a-z0-9]+', '-', 'g'),
      '(^-+|-+$)',
      '',
      'g'
    ),
    ''
  );
$function$
;

CREATE OR REPLACE FUNCTION history_task_amount(task_id text)
 RETURNS bigint
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(SUM(t."amount" * -1), 0)::BIGINT
  FROM shared."taskEvent" AS e
  JOIN mainnet."task_event_charge" AS c ON c."taskEventId" = e."id"
  JOIN mainnet."Transaction" AS t ON t."id" = c."transactionId"
  WHERE e."taskId" = task_id
    AND t."amount" < 0;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_calendar_for_contact_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."followUpAt" IS NOT DISTINCT FROM NEW."followUpAt" THEN
      RETURN NULL;
    END IF;
  ELSIF COALESCE(NEW."followUpAt", OLD."followUpAt") IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM shared.enqueue_calendar_feature_invalidation(
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."workspaceId" END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."workspaceId" END,
    NULL,
    NULL,
    jsonb_build_object(
      'kind', 'contact_changed',
      'operation', lower(TG_OP),
      'contactId', COALESCE(NEW.id, OLD.id)
    )
  );
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_calendar_for_marketing_strategy_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  target_workspace_id UUID;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."approvedAt" IS NULL THEN RETURN NULL; END IF;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD."approvedAt" IS NULL THEN RETURN NULL; END IF;
  ELSIF (OLD."approvedAt" IS NULL AND NEW."approvedAt" IS NULL)
    OR ROW(OLD."approvedAt", OLD.plan)
      IS NOT DISTINCT FROM ROW(NEW."approvedAt", NEW.plan) THEN
    RETURN NULL;
  END IF;

  SELECT "workspaceId" INTO target_workspace_id
  FROM shared."project"
  WHERE id = COALESCE(NEW."projectId", OLD."projectId");
  IF target_workspace_id IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM shared.enqueue_calendar_invalidation(
    target_workspace_id,
    COALESCE(NEW."projectId", OLD."projectId"),
    NULL,
    jsonb_build_object(
      'kind', 'marketing_strategy_changed',
      'operation', lower(TG_OP),
      'strategyId', COALESCE(NEW.id, OLD.id)
    )
  );
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_calendar_for_marketing_strategy_file_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  strategy_id UUID := COALESCE(NEW."marketingStrategyId", OLD."marketingStrategyId");
  target_workspace_id UUID;
  target_project_id UUID;
BEGIN
  SELECT project.id, project."workspaceId"
  INTO target_project_id, target_workspace_id
  FROM shared."marketing_strategy" AS strategy
  JOIN shared."project" ON project.id = strategy."projectId"
  WHERE strategy.id = strategy_id AND strategy."approvedAt" IS NOT NULL;
  IF target_workspace_id IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM shared.enqueue_calendar_invalidation(
    target_workspace_id,
    target_project_id,
    NULL,
    jsonb_build_object(
      'kind', 'marketing_strategy_changed',
      'operation', lower(TG_OP),
      'strategyId', strategy_id
    )
  );
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_calendar_for_newsletter_issue_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(
    OLD."scheduledAt", OLD."sentAt", OLD.status, OLD.subject,
    OLD."projectId", OLD."workspaceId"
  ) IS NOT DISTINCT FROM ROW(
    NEW."scheduledAt", NEW."sentAt", NEW.status, NEW.subject,
    NEW."projectId", NEW."workspaceId"
  ) THEN
    RETURN NULL;
  END IF;

  PERFORM shared.enqueue_calendar_feature_invalidation(
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."workspaceId" END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."workspaceId" END,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."projectId" END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."projectId" END,
    jsonb_build_object(
      'kind', 'newsletter_issue_changed',
      'operation', lower(TG_OP),
      'issueId', COALESCE(NEW.id, OLD.id)
    )
  );
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_calendar_for_project_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  workspace_id UUID;
  project_id UUID;
  old_project_id UUID;
  new_project_id UUID;
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(
    OLD.name, OLD.logo, OLD."closingAt", OLD."closedAt"
  ) IS NOT DISTINCT FROM ROW(
    NEW.name, NEW.logo, NEW."closingAt", NEW."closedAt"
  ) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    workspace_id := OLD."workspaceId";
    project_id := OLD.id;
  ELSIF TG_OP = 'INSERT' THEN
    workspace_id := NEW."workspaceId";
    project_id := NEW.id;
    new_project_id := NEW.id;
  ELSE
    workspace_id := NEW."workspaceId";
    project_id := NEW.id;
    old_project_id := OLD.id;
    new_project_id := NEW.id;
  END IF;

  PERFORM shared.enqueue_calendar_invalidation(
    workspace_id,
    old_project_id,
    new_project_id,
    jsonb_build_object(
      'kind', 'project_changed',
      'operation', lower(TG_OP),
      'projectId', project_id,
      'before', CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE jsonb_build_object(
        'name', OLD.name,
        'logoUrl', OLD.logo,
        'closingAt', OLD."closingAt",
        'closedAt', OLD."closedAt"
      ) END,
      'after', CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE jsonb_build_object(
        'name', NEW.name,
        'logoUrl', NEW.logo,
        'closingAt', NEW."closingAt",
        'closedAt', NEW."closedAt"
      ) END
    )
  );

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_calendar_for_run_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  workspace_id UUID;
  old_workspace_id UUID;
  new_workspace_id UUID;
  old_project_id UUID;
  new_project_id UUID;
  run_id UUID;
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(
    OLD."scheduleId", OLD."releasedTaskId", OLD."epochId",
    OLD."originalScheduledAt", OLD."effectiveScheduledAt", OLD.state,
    OLD."sourceWorkspaceId", OLD."sourceType", OLD."sourceProjectId",
    OLD."actorUserId"
  ) IS NOT DISTINCT FROM ROW(
    NEW."scheduleId", NEW."releasedTaskId", NEW."epochId",
    NEW."originalScheduledAt", NEW."effectiveScheduledAt", NEW.state,
    NEW."sourceWorkspaceId", NEW."sourceType", NEW."sourceProjectId",
    NEW."actorUserId"
  ) THEN
    RETURN NEW;
  END IF;

  IF TG_OP <> 'INSERT' THEN
    old_workspace_id := OLD."sourceWorkspaceId";
    old_project_id := OLD."sourceProjectId";
    run_id := OLD.id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    new_workspace_id := NEW."sourceWorkspaceId";
    new_project_id := NEW."sourceProjectId";
    run_id := NEW.id;
  END IF;

  IF old_workspace_id IS DISTINCT FROM new_workspace_id THEN
    IF old_workspace_id IS NOT NULL THEN
      PERFORM shared.enqueue_calendar_invalidation(
        old_workspace_id,
        old_project_id,
        NULL,
        jsonb_build_object(
          'kind', 'occurrence_changed',
          'operation', lower(TG_OP),
          'occurrenceId', run_id
        )
      );
    END IF;

    IF new_workspace_id IS NOT NULL THEN
      PERFORM shared.enqueue_calendar_invalidation(
        new_workspace_id,
        NULL,
        new_project_id,
        jsonb_build_object(
          'kind', 'occurrence_changed',
          'operation', lower(TG_OP),
          'occurrenceId', run_id
        )
      );
    END IF;
  ELSE
    workspace_id := COALESCE(new_workspace_id, old_workspace_id);
    PERFORM shared.enqueue_calendar_invalidation(
      workspace_id,
      old_project_id,
      new_project_id,
      jsonb_build_object(
        'kind', 'occurrence_changed',
        'operation', lower(TG_OP),
        'occurrenceId', run_id
      )
    );
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_calendar_for_social_post_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(
    OLD."scheduledAt", OLD.status, OLD."projectId", OLD."workspaceId",
    OLD.text, OLD.provider, OLD.revision, OLD."socialConnectionId",
    OLD."quotedPostId", OLD."needsAttentionReason"
  ) IS NOT DISTINCT FROM ROW(
    NEW."scheduledAt", NEW.status, NEW."projectId", NEW."workspaceId",
    NEW.text, NEW.provider, NEW.revision, NEW."socialConnectionId",
    NEW."quotedPostId", NEW."needsAttentionReason"
  ) THEN
    RETURN NULL;
  END IF;

  PERFORM shared.enqueue_calendar_feature_invalidation(
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."workspaceId" END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."workspaceId" END,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."projectId" END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."projectId" END,
    jsonb_build_object(
      'kind', 'social_post_changed',
      'operation', lower(TG_OP),
      'socialPostId', COALESCE(NEW.id, OLD.id)
    )
  );
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_calendar_for_task_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  task_id TEXT;
  workspace_id UUID;
  old_workspace_id UUID;
  new_workspace_id UUID;
  old_project_id UUID;
  new_project_id UUID;
  calendar_relevant BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    task_id := NEW.id;
    new_workspace_id := NEW."workspaceId";
    new_project_id := NEW."projectId";
    calendar_relevant := NEW."runAt" IS NOT NULL;
  ELSIF TG_OP = 'DELETE' THEN
    task_id := OLD.id;
    old_workspace_id := OLD."workspaceId";
    old_project_id := OLD."projectId";
    calendar_relevant := OLD."runAt" IS NOT NULL;
  ELSE
    task_id := NEW.id;
    old_workspace_id := OLD."workspaceId";
    new_workspace_id := NEW."workspaceId";
    old_project_id := OLD."projectId";
    new_project_id := NEW."projectId";
    IF ROW(
      OLD."workspaceId", OLD."projectId", OLD."ownerId", OLD.name,
      OLD.status, OLD."assigneeId", OLD."assigneeUserId", OLD."assigneeSokoBotId",
      OLD."archivedAt", OLD."runAt"
    ) IS NOT DISTINCT FROM ROW(
      NEW."workspaceId", NEW."projectId", NEW."ownerId", NEW.name,
      NEW.status, NEW."assigneeId", NEW."assigneeUserId", NEW."assigneeSokoBotId",
      NEW."archivedAt", NEW."runAt"
    ) THEN
      RETURN NEW;
    END IF;
    calendar_relevant := OLD."runAt" IS NOT NULL OR NEW."runAt" IS NOT NULL;
  END IF;

  IF NOT calendar_relevant THEN
    SELECT EXISTS (
      SELECT 1
      FROM shared."task_schedule_run"
      WHERE "releasedTaskId" = task_id
    ) INTO calendar_relevant;
  END IF;

  IF calendar_relevant AND old_workspace_id IS DISTINCT FROM new_workspace_id THEN
    IF old_workspace_id IS NOT NULL THEN
      PERFORM shared.enqueue_calendar_invalidation(
        old_workspace_id,
        old_project_id,
        NULL,
        jsonb_build_object(
          'kind', 'task_changed',
          'operation', lower(TG_OP),
          'taskId', task_id
        )
      );
    END IF;

    IF new_workspace_id IS NOT NULL THEN
      PERFORM shared.enqueue_calendar_invalidation(
        new_workspace_id,
        NULL,
        new_project_id,
        jsonb_build_object(
          'kind', 'task_changed',
          'operation', lower(TG_OP),
          'taskId', task_id
        )
      );
    END IF;
  ELSIF calendar_relevant THEN
    workspace_id := COALESCE(new_workspace_id, old_workspace_id);
    PERFORM shared.enqueue_calendar_invalidation(
      workspace_id,
      old_project_id,
      new_project_id,
      jsonb_build_object(
        'kind', 'task_changed',
        'operation', lower(TG_OP),
        'taskId', task_id
      )
    );
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_calendar_for_task_schedule_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF ROW(
    OLD."workspaceId", OLD."projectId", OLD."ownerId", OLD.state,
    OLD.visibility, OLD.name, OLD."assigneeId", OLD."assigneeSokoBotId",
    OLD."assigneeUserId", OLD.revision
  ) IS NOT DISTINCT FROM ROW(
    NEW."workspaceId", NEW."projectId", NEW."ownerId", NEW.state,
    NEW.visibility, NEW.name, NEW."assigneeId", NEW."assigneeSokoBotId",
    NEW."assigneeUserId", NEW.revision
  ) THEN
    RETURN NEW;
  END IF;

  PERFORM shared.enqueue_calendar_invalidation(
    NEW."workspaceId",
    OLD."projectId",
    NEW."projectId",
    jsonb_build_object(
      'kind', 'task_schedule_changed',
      'operation', 'update',
      'scheduleId', NEW.id
    )
  );

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_changed_workspace_tag_offers()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    DELETE FROM shared."task_workspace_tag_decision" WHERE "labelId" = NEW.id AND state = 'JEV_SUGGESTED';
    RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION invalidate_task_workspace_tag_suggestions()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    DELETE FROM shared."task_workspace_tag" WHERE "taskId" = NEW.id AND state = 'JEV_ADDED';
    DELETE FROM shared."task_workspace_tag_decision" WHERE "taskId" = NEW.id AND state = 'JEV_SUGGESTED';
    RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION project_alias_old_identifier()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  DELETE FROM shared."project_identifier_alias"
  WHERE "workspaceId" = NEW."workspaceId"
    AND "identifier" = NEW."identifier"
    AND "projectId" = NEW."id";

  INSERT INTO shared."project_identifier_alias" ("workspaceId", "identifier", "projectId")
  VALUES (OLD."workspaceId", OLD."identifier", OLD."id");

  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION project_default_identifier(p_name text, p_workspace_id uuid)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  base TEXT := regexp_replace(upper(normalize(p_name, NFD)), '[^A-Z0-9]', '', 'g');
  candidate TEXT;
  suffix INTEGER := 1;
BEGIN
  IF base = '' THEN
    base := 'PRJ';
  ELSIF base ~ '^[0-9]' THEN
    base := 'P' || base;
  END IF;
  base := left(base, 3);
  IF length(base) < 2 THEN
    base := rpad(base, 2, 'X');
  END IF;
  candidate := base;
  PERFORM pg_advisory_xact_lock(hashtextextended('project_identifier:' || p_workspace_id::TEXT, 0));
  WHILE EXISTS (
    SELECT 1 FROM shared."project"
    WHERE "workspaceId" = p_workspace_id AND "identifier" = candidate
    UNION ALL
    SELECT 1 FROM shared."project_identifier_alias"
    WHERE "workspaceId" = p_workspace_id AND "identifier" = candidate
  ) LOOP
    suffix := suffix + 1;
    candidate := left(base, 7 - length(suffix::TEXT)) || suffix::TEXT;
  END LOOP;
  RETURN candidate;
END;
$function$
;

CREATE OR REPLACE FUNCTION project_set_identifier()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."identifier" IS NOT DISTINCT FROM OLD."identifier" THEN
    RETURN NEW;
  END IF;

  IF NEW."identifier" IS NULL THEN
    NEW."identifier" := shared.project_default_identifier(NEW."name", NEW."workspaceId");
  ELSE
    PERFORM pg_advisory_xact_lock(
      hashtextextended('project_identifier:' || NEW."workspaceId"::TEXT, 0)
    );
  END IF;

  -- Re-insert the existing alias row so the primary key fails. Pointing the
  -- row at NEW."id" would also fail the project foreign key during INSERT,
  -- before that project row exists.
  INSERT INTO shared."project_identifier_alias" ("workspaceId", "identifier", "projectId")
  SELECT retired."workspaceId", retired."identifier", retired."projectId"
  FROM shared."project_identifier_alias" AS retired
  WHERE retired."workspaceId" = NEW."workspaceId"
    AND retired."identifier" = NEW."identifier"
    AND retired."projectId" IS DISTINCT FROM NEW."id";

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION reject_soko_bot_admin_action_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'soko_bot_admin_action is append-only; % is forbidden', TG_OP
    USING ERRCODE = 'object_not_in_prerequisite_state';
END;
$function$
;

CREATE OR REPLACE FUNCTION scope_notification_to_workspace_membership()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."workspaceId" IS NULL THEN
    IF NEW.kind = 'TASK' THEN
      SELECT "workspaceId" INTO NEW."workspaceId"
      FROM shared."task"
      WHERE id = NEW."referenceId";
    ELSIF NEW.kind = 'JOB' THEN
      -- The Notification's Network names the Job's schema. A row without one
      -- is from before the Networks were split, so its Job is Mainnet's.
      IF NEW."network" = 'preprod' THEN
        SELECT "workspaceId" INTO NEW."workspaceId"
        FROM preprod."Job"
        WHERE id = NEW."referenceId";
      ELSE
        SELECT "workspaceId" INTO NEW."workspaceId"
        FROM mainnet."Job"
        WHERE id = NEW."referenceId";
      END IF;
    ELSIF NEW.kind = 'CHAT' THEN
      SELECT "workspace".id INTO NEW."workspaceId"
      FROM shared."chat_room", shared."chat_room_user_member", shared."workspace", shared."member"
      WHERE "chat_room".id::TEXT = NEW."referenceId"
        AND "chat_room"."organizationId" = "workspace"."organizationId"
        AND "chat_room_user_member"."roomId" = "chat_room".id
        AND "chat_room_user_member"."userId" = NEW."userId"
        AND "chat_room_user_member".access = 'member'
        AND "member"."userId" = NEW."userId"
        AND "member"."organizationId" = "chat_room"."organizationId";
    ELSIF NEW.kind = 'SYSTEM' AND NEW.metadata IS NOT NULL THEN
      BEGIN
        NEW."workspaceId" := (NEW.metadata::JSONB->>'workspaceId')::UUID;
      EXCEPTION WHEN OTHERS THEN
        NEW."workspaceId" := NULL;
      END;
    END IF;

    IF NEW."workspaceId" IS NULL THEN
      NEW."organizationId" := NULL;
      RETURN NEW;
    END IF;
  END IF;

  SELECT "organizationId" INTO NEW."organizationId"
  FROM shared."workspace"
  WHERE id = NEW."workspaceId";

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION social_post_quote_before_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    UPDATE shared."social_post"
    SET "needsAttentionReason" = 'The quoted post was cancelled',
        "lastError" = 'The quoted post was cancelled',
        "status" = CASE WHEN "status" IN ('DRAFT', 'NEEDS_APPROVAL', 'CANCELED') THEN "status" ELSE 'FAILED'::shared."SocialPostStatus" END,
        "nextAttemptAt" = NULL,
        "leaseToken" = NULL,
        "leaseExpiresAt" = NULL,
        "revision" = CASE WHEN "status" = 'CANCELED' THEN "revision" ELSE "revision" + 1 END,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "quotedPostId" = OLD."id"
      AND "publishedExternalId" IS NULL
      AND "status" <> 'PUBLISHED';
    RETURN OLD;
END;
$function$
;

CREATE OR REPLACE FUNCTION sync_history_from_project_image_asset()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM shared."history"
    WHERE "kind" = 'IMAGE'::shared."HistoryKind"
      AND "entityId" = OLD."id"::TEXT;
    RETURN OLD;
  END IF;

  PERFORM shared.upsert_history_image_asset(NEW."id");
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION sync_history_from_project_image_job_charge()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  owned_asset_id UUID;
BEGIN
  SELECT "id" INTO owned_asset_id
  FROM shared."project_image_asset"
  WHERE "jobId" = NEW."id";

  IF owned_asset_id IS NOT NULL THEN
    PERFORM shared.upsert_history_image_asset(owned_asset_id);
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION sync_history_from_task()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM shared."history"
    WHERE "kind" = 'TASK'::shared."HistoryKind"
      AND "entityId" = OLD."id";
    RETURN OLD;
  END IF;

  PERFORM shared.upsert_history_task(NEW."id");
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION sync_history_from_task_event()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM shared.upsert_history_task(OLD."taskId");
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM shared.upsert_history_task(NEW."taskId");
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION task_alias_old_number()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO shared."task_identifier_alias" ("projectId", "number", "taskId")
  SELECT OLD."projectId", OLD."number", NEW."id"
  WHERE EXISTS (SELECT 1 FROM shared."project" WHERE "id" = OLD."projectId")
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION task_assign_number()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."projectId" IS NULL THEN
    NEW."number" := NULL;
  ELSIF TG_OP = 'INSERT' OR NEW."projectId" IS DISTINCT FROM OLD."projectId" THEN
    UPDATE shared."project" SET "taskCounter" = "taskCounter" + 1
    WHERE "id" = NEW."projectId"
    RETURNING "taskCounter" INTO NEW."number";
  ELSE
    NEW."number" := OLD."number";
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION task_subtask_follow_parent()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE shared."task"
  SET "projectId" = NEW."projectId",
    "workspaceId" = NEW."workspaceId",
    "visibility" = NEW."visibility"
  WHERE "parentTaskId" = NEW."id"
    AND ("projectId" IS DISTINCT FROM NEW."projectId"
      OR "workspaceId" IS DISTINCT FROM NEW."workspaceId"
      OR "visibility" IS DISTINCT FROM NEW."visibility");
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION task_subtask_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  max_depth CONSTANT INTEGER := 5;
  parent RECORD;
  ancestor_id TEXT;
  -- The number of Tasks from the new parent up to its root: the level this
  -- Task takes under the new parent.
  task_level INTEGER := 0;
  subtree_height INTEGER := 0;
BEGIN
  IF NEW."parentTaskId" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT "workspaceId", "projectId", "visibility", "ownerId"
  INTO parent FROM shared."task" WHERE "id" = NEW."parentTaskId";

  IF NEW."workspaceId" IS DISTINCT FROM parent."workspaceId"
    OR NEW."projectId" IS DISTINCT FROM parent."projectId"
    OR NEW."visibility" IS DISTINCT FROM parent."visibility" THEN
    RAISE EXCEPTION 'task_subtask_parent_mismatch' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW."parentTaskId" IS NOT DISTINCT FROM OLD."parentTaskId" THEN
    RETURN NEW;
  END IF;

  IF parent."visibility" = 'PRIVATE' AND NEW."ownerId" IS DISTINCT FROM parent."ownerId" THEN
    RAISE EXCEPTION 'task_subtask_private_owner' USING ERRCODE = '23514';
  END IF;

  -- Walk up from the new parent. Stored chains are at most max_depth + 1
  -- Tasks long, so the bound stops the walk before it can loop. The cycle
  -- check runs first: the Task itself is never more than max_depth steps up.
  ancestor_id := NEW."parentTaskId";
  WHILE ancestor_id IS NOT NULL LOOP
    IF ancestor_id = NEW."id" THEN
      RAISE EXCEPTION 'task_subtask_cycle' USING ERRCODE = '23514';
    END IF;
    task_level := task_level + 1;
    IF task_level > max_depth THEN
      RAISE EXCEPTION 'task_subtask_too_deep' USING ERRCODE = '23514';
    END IF;
    SELECT "parentTaskId" INTO ancestor_id FROM shared."task" WHERE "id" = ancestor_id;
  END LOOP;

  -- A new row has no sub-tasks yet. A moved Task brings its whole tree.
  IF TG_OP = 'UPDATE' THEN
    WITH RECURSIVE subtree AS (
      SELECT "id", 0 AS height FROM shared."task" WHERE "id" = NEW."id"
      UNION ALL
      SELECT t."id", subtree.height + 1
      FROM shared."task" t JOIN subtree ON t."parentTaskId" = subtree."id"
      WHERE subtree.height < max_depth
    )
    SELECT max(height) INTO subtree_height FROM subtree;
  END IF;

  IF task_level + subtree_height > max_depth THEN
    RAISE EXCEPTION 'task_subtask_too_deep' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION task_tag_revision()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."tagClassificationState" := 'pending';
  ELSIF NEW.name IS DISTINCT FROM OLD.name
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW."workspaceId" IS DISTINCT FROM OLD."workspaceId" THEN
    NEW."tagContentRevision" := OLD."tagContentRevision" + 1;
    NEW."previousAutomaticTags" := CASE
      WHEN cardinality(OLD."automaticTags") > 0 THEN OLD."automaticTags"
      WHEN OLD."tagClassificationState" IN ('pending', 'running')
        THEN OLD."previousAutomaticTags"
      ELSE ARRAY[]::TEXT[]
    END;
    NEW."automaticTags" := ARRAY[]::TEXT[];
    NEW."tagClassificationState" := 'pending';
    NEW."tagClassificationAttempts" := 0;
    NEW."tagClassificationLease" := NULL;
    NEW."tagClassificationAvailableAt" := CURRENT_TIMESTAMP;
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION upsert_history_image_asset(asset_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
  source RECORD;
  spend BIGINT;
BEGIN
  SELECT
    a."id",
    a."jobId",
    a."projectId",
    a."workspaceId",
    a."prompt",
    a."model",
    a."createdAt",
    j."requestedByUserId",
    w."organizationId"
  INTO source
  FROM shared."project_image_asset" AS a
  JOIN shared."project_image_job" AS j ON j."id" = a."jobId"
  LEFT JOIN shared."workspace" AS w ON w."id" = a."workspaceId"
  WHERE a."id" = asset_id;

  IF NOT FOUND THEN
    DELETE FROM shared."history"
    WHERE "kind" = 'IMAGE'::shared."HistoryKind"
      AND "entityId" = asset_id::TEXT;
    RETURN;
  END IF;

  spend := shared.history_image_amount(source."jobId");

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
    "sokoBotId",
    "bucketSlug",
    "archivedAt"
  )
  VALUES (
    gen_random_uuid()::TEXT,
    'IMAGE'::shared."HistoryKind",
    source."id"::TEXT,
    source."requestedByUserId",
    source."workspaceId",
    source."organizationId",
    -- The prompt is the only thing that tells these rows apart, so it is the
    -- title. Bounded because a prompt may be four thousand characters and a feed
    -- row is one line.
    left(source."prompt", 200),
    -- `<provider endpoint> · <credits> credits`, in that order and with that
    -- separator, because the Core history route parses the endpoint back out of
    -- it to resolve the model's display label from the live studio catalog. SQL
    -- cannot see those labels — they come from a provider API read in
    -- TypeScript — and freezing one into the row would leave it wrong the moment
    -- fal renamed the model. The endpoint is also what the feed's text search
    -- matches on, and it stays true for a model fal has since withdrawn.
    --
    -- Integer division is exact: the credits contract rounds every charge up to
    -- a whole credit, and the API returns the authoritative decimal.
    source."model" || ' · ' || (spend / 10000000000)::TEXT || ' credits',
    'active',
    source."createdAt",
    spend,
    source."projectId",
    NULL,
    NULL,
    NULL,
    NULL,
    NULL
  )
  ON CONFLICT ("kind", "entityId") WHERE "network" IS NULL DO UPDATE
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
    "sokoBotId" = EXCLUDED."sokoBotId",
    "bucketSlug" = EXCLUDED."bucketSlug",
    "archivedAt" = EXCLUDED."archivedAt";
END;
$function$
;

CREATE OR REPLACE FUNCTION upsert_history_task(task_id text)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
  source_task shared."task"%ROWTYPE;
BEGIN
  SELECT *
  INTO source_task
  FROM shared."task"
  WHERE "id" = task_id;

  IF NOT FOUND THEN
    DELETE FROM shared."history"
    WHERE "kind" = 'TASK'::shared."HistoryKind"
      AND "entityId" = task_id;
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
    "sokoBotId",
    "bucketSlug",
    "archivedAt"
  )
  VALUES (
    gen_random_uuid()::TEXT,
    'TASK'::shared."HistoryKind",
    source_task."id",
    source_task."ownerId",
    source_task."workspaceId",
    source_task."organizationId",
    source_task."name",
    source_task."description",
    source_task."status"::TEXT,
    source_task."createdAt",
    shared.history_task_amount(source_task."id"),
    source_task."projectId",
    NULL,
    source_task."assigneeId",
    source_task."assigneeSokoBotId",
    NULL,
    source_task."archivedAt"
  )
  ON CONFLICT ("kind", "entityId") WHERE "network" IS NULL DO UPDATE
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
    "sokoBotId" = EXCLUDED."sokoBotId",
    "bucketSlug" = EXCLUDED."bucketSlug",
    "archivedAt" = EXCLUDED."archivedAt";
END;
$function$
;

RESET check_function_bodies;

ALTER TABLE "Lock" ADD CONSTRAINT "Lock_pkey" PRIMARY KEY (id);

ALTER TABLE "SokoBotEvaluationAllowance" ADD CONSTRAINT "SokoBotEvaluationAllowance_id_check" CHECK (id = 'preview-evaluation'::text);

ALTER TABLE "SokoBotEvaluationAllowance" ADD CONSTRAINT "SokoBotEvaluationAllowance_pkey" PRIMARY KEY (id);

ALTER TABLE "SokoBotEvaluationAllowance" ADD CONSTRAINT "evaluation_calls_bound" CHECK (jsonb_typeof(calls) = 'array'::text AND jsonb_array_length(calls) <= 10);

ALTER TABLE "account" ADD CONSTRAINT "account_pkey" PRIMARY KEY (id);

ALTER TABLE "ad_eval" ADD CONSTRAINT "ad_eval_pkey" PRIMARY KEY (id);

ALTER TABLE "ad_eval_daily_budget" ADD CONSTRAINT "ad_eval_daily_budget_pkey" PRIMARY KEY (day, scope);

ALTER TABLE "ad_event" ADD CONSTRAINT "ad_event_pkey" PRIMARY KEY (id);

ALTER TABLE "ad_feedback" ADD CONSTRAINT "ad_feedback_pkey" PRIMARY KEY (id);

ALTER TABLE "agent_input_inference" ADD CONSTRAINT "agent_input_inference_pkey" PRIMARY KEY ("schemaHash");

ALTER TABLE "apikey" ADD CONSTRAINT "apikey_pkey" PRIMARY KEY (id);

ALTER TABLE "badge_campaign" ADD CONSTRAINT "badge_campaign_pkey" PRIMARY KEY (id);

ALTER TABLE "badge_campaign_seen" ADD CONSTRAINT "badge_campaign_seen_pkey" PRIMARY KEY ("userId", "campaignId");

ALTER TABLE "brand_brain" ADD CONSTRAINT "brand_brain_pkey" PRIMARY KEY (id);

ALTER TABLE "calendar_event" ADD CONSTRAINT "calendar_event_pkey" PRIMARY KEY (id);

ALTER TABLE "calendar_invalidation_outbox" ADD CONSTRAINT "calendar_invalidation_outbox_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_catch_up_summary" ADD CONSTRAINT "chat_catch_up_summary_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_message_signal" ADD CONSTRAINT "chat_message_signal_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_message_signal_correction" ADD CONSTRAINT "chat_message_signal_correction_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room" ADD CONSTRAINT "chat_room_channel_org_check" CHECK (kind = 'direct'::text OR kind = 'channel'::text AND "organizationId" IS NOT NULL AND discoverability IS DISTINCT FROM 'matched'::text OR kind = 'channel'::text AND "organizationId" IS NULL AND discoverability = 'matched'::text AND slug IS NOT NULL);

ALTER TABLE "chat_room" ADD CONSTRAINT "chat_room_channel_slug_check" CHECK (kind = 'channel'::text AND slug IS NOT NULL OR kind = 'direct'::text AND slug IS NULL);

ALTER TABLE "chat_room" ADD CONSTRAINT "chat_room_direct_key_check" CHECK (kind = 'direct'::text AND "directKey" IS NOT NULL OR kind = 'channel'::text AND "directKey" IS NULL);

ALTER TABLE "chat_room" ADD CONSTRAINT "chat_room_group_name_direct_check" CHECK ("groupName" IS NULL OR kind = 'direct'::text);

ALTER TABLE "chat_room" ADD CONSTRAINT "chat_room_kind_check" CHECK (kind = ANY (ARRAY['channel'::text, 'direct'::text]));

ALTER TABLE "chat_room" ADD CONSTRAINT "chat_room_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_coworker_member" ADD CONSTRAINT "chat_room_coworker_member_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_guest_invitation" ADD CONSTRAINT "chat_room_guest_invitation_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_guest_invitation" ADD CONSTRAINT "chat_room_guest_invitation_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'accepted'::text, 'revoked'::text, 'declined'::text, 'expired'::text]));

ALTER TABLE "chat_room_guest_invite_link" ADD CONSTRAINT "chat_room_guest_invite_link_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_mention" ADD CONSTRAINT "chat_room_mention_network_check" CHECK (network = ANY (ARRAY['mainnet'::text, 'preprod'::text]));

ALTER TABLE "chat_room_mention" ADD CONSTRAINT "chat_room_mention_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_mention" ADD CONSTRAINT "chat_room_mention_status_check" CHECK (status = ANY (ARRAY['staged'::text, 'pending'::text, 'sent'::text, 'responded'::text, 'failed'::text]));

ALTER TABLE "chat_room_mention" ADD CONSTRAINT "chat_room_mention_target_xor_check" CHECK ("coworkerId" IS NOT NULL AND "sokoBotId" IS NULL OR "coworkerId" IS NULL AND "sokoBotId" IS NOT NULL);

ALTER TABLE "chat_room_message" ADD CONSTRAINT "chat_room_message_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_message" ADD CONSTRAINT "chat_room_message_sender_check" CHECK ((
CASE
    WHEN "senderUserId" IS NULL THEN 0
    ELSE 1
END +
CASE
    WHEN "senderCoworkerId" IS NULL THEN 0
    ELSE 1
END +
CASE
    WHEN "senderSokoBotId" IS NULL THEN 0
    ELSE 1
END) <= 1);

ALTER TABLE "chat_room_message_skill" ADD CONSTRAINT "chat_room_message_skill_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_pinned_message" ADD CONSTRAINT "chat_room_pinned_message_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_reaction" ADD CONSTRAINT "chat_room_reaction_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_read_state" ADD CONSTRAINT "chat_room_read_state_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_saved_message" ADD CONSTRAINT "chat_room_saved_message_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_soko_bot_member" ADD CONSTRAINT "chat_room_soko_bot_member_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_thread_read_state" ADD CONSTRAINT "chat_room_thread_read_state_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_user_member" ADD CONSTRAINT "chat_room_user_member_access_check" CHECK (access = ANY (ARRAY['member'::text, 'guest'::text]));

ALTER TABLE "chat_room_user_member" ADD CONSTRAINT "chat_room_user_member_pkey" PRIMARY KEY (id);

ALTER TABLE "chat_room_user_member" ADD CONSTRAINT "chat_room_user_member_star_mute_exclusive_check" CHECK (NOT ("starredAt" IS NOT NULL AND "mutedAt" IS NOT NULL));

ALTER TABLE "chat_room_user_mention" ADD CONSTRAINT "chat_room_user_mention_pkey" PRIMARY KEY (id);

ALTER TABLE "cmo_picture_pick" ADD CONSTRAINT "cmo_picture_pick_pkey" PRIMARY KEY (id);

ALTER TABLE "cmo_upgrade_seen" ADD CONSTRAINT "cmo_upgrade_seen_pkey" PRIMARY KEY ("userId", "sokoBotId", "versionId");

ALTER TABLE "company_compensation" ADD CONSTRAINT "company_compensation_pkey" PRIMARY KEY ("personId");

ALTER TABLE "company_leave" ADD CONSTRAINT "company_leave_pkey" PRIMARY KEY (id);

ALTER TABLE "company_people" ADD CONSTRAINT "company_people_pkey" PRIMARY KEY (id);

ALTER TABLE "company_profile" ADD CONSTRAINT "company_profile_pkey" PRIMARY KEY (id);

ALTER TABLE "company_round" ADD CONSTRAINT "company_round_pkey" PRIMARY KEY (id);

ALTER TABLE "competitor_check" ADD CONSTRAINT "competitor_check_pkey" PRIMARY KEY (id);

ALTER TABLE "competitor_feed" ADD CONSTRAINT "competitor_feed_pkey" PRIMARY KEY (id);

ALTER TABLE "competitor_page_snapshot" ADD CONSTRAINT "competitor_page_snapshot_pkey" PRIMARY KEY (id);

ALTER TABLE "competitor_signal" ADD CONSTRAINT "competitor_signal_pkey" PRIMARY KEY (id);

ALTER TABLE "contact" ADD CONSTRAINT "contact_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_activity" ADD CONSTRAINT "contact_activity_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_capture_state" ADD CONSTRAINT "contact_capture_state_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_channel" ADD CONSTRAINT "contact_channel_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_company" ADD CONSTRAINT "contact_company_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_company_list" ADD CONSTRAINT "contact_company_list_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_company_list_member" ADD CONSTRAINT "contact_company_list_member_pkey" PRIMARY KEY ("listId", "companyId");

ALTER TABLE "contact_interaction" ADD CONSTRAINT "contact_interaction_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_linkedin_connection" ADD CONSTRAINT "contact_linkedin_connection_pkey" PRIMARY KEY ("contactId", "userId");

ALTER TABLE "contact_list" ADD CONSTRAINT "contact_list_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_list_member" ADD CONSTRAINT "contact_list_member_pkey" PRIMARY KEY ("listId", "contactId");

ALTER TABLE "contact_not_duplicate" ADD CONSTRAINT "contact_not_duplicate_pkey" PRIMARY KEY ("contactId", "otherContactId");

ALTER TABLE "contact_people_search" ADD CONSTRAINT "contact_people_search_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_score" ADD CONSTRAINT "contact_score_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_search" ADD CONSTRAINT "contact_search_pkey" PRIMARY KEY ("contactId");

ALTER TABLE "contact_suggestion" ADD CONSTRAINT "contact_suggestion_pkey" PRIMARY KEY (id);

ALTER TABLE "contact_x_follow" ADD CONSTRAINT "contact_x_follow_pkey" PRIMARY KEY ("contactId", "userId");

ALTER TABLE "coworker" ADD CONSTRAINT "coworker_pkey" PRIMARY KEY (id);

ALTER TABLE "coworker" ADD CONSTRAINT "coworker_soko_bot_shadow_retired_check" CHECK ("sokoBotId" IS NULL);

ALTER TABLE "coworker_api_key" ADD CONSTRAINT "coworker_api_key_owner_xor_check" CHECK ("coworkerId" IS NOT NULL AND "sokoBotId" IS NULL OR "coworkerId" IS NULL AND "sokoBotId" IS NOT NULL);

ALTER TABLE "coworker_api_key" ADD CONSTRAINT "coworker_api_key_pkey" PRIMARY KEY (id);

ALTER TABLE "coworker_assignment" ADD CONSTRAINT "coworker_assignment_pkey" PRIMARY KEY (id);

ALTER TABLE "coworker_workspace_access" ADD CONSTRAINT "coworker_workspace_access_pkey" PRIMARY KEY (id);

ALTER TABLE "cuso_email_ask_opt_in" ADD CONSTRAINT "cuso_email_ask_opt_in_pkey" PRIMARY KEY ("userId", "sokoBotId");

ALTER TABLE "cuso_email_thread" ADD CONSTRAINT "cuso_email_thread_pkey" PRIMARY KEY (id);

ALTER TABLE "data_room" ADD CONSTRAINT "data_room_pkey" PRIMARY KEY (id);

ALTER TABLE "data_room_colleague" ADD CONSTRAINT "data_room_colleague_pkey" PRIMARY KEY ("roomId", "userId");

ALTER TABLE "data_room_entry" ADD CONSTRAINT "data_room_entry_pkey" PRIMARY KEY ("roomId", path);

ALTER TABLE "data_room_event" ADD CONSTRAINT "data_room_event_pkey" PRIMARY KEY (id);

ALTER TABLE "data_room_member" ADD CONSTRAINT "data_room_member_pkey" PRIMARY KEY (id);

ALTER TABLE "data_room_question" ADD CONSTRAINT "data_room_question_pkey" PRIMARY KEY (id);

ALTER TABLE "data_table" ADD CONSTRAINT "data_table_pkey" PRIMARY KEY (id);

ALTER TABLE "drive_google_sheet" ADD CONSTRAINT "drive_google_sheet_pkey" PRIMARY KEY (id);

ALTER TABLE "drive_share" ADD CONSTRAINT "drive_share_pkey" PRIMARY KEY (id);

ALTER TABLE "enterprise_contract" ADD CONSTRAINT "enterprise_contract_pkey" PRIMARY KEY (id);

ALTER TABLE "enterprise_contract_period" ADD CONSTRAINT "enterprise_contract_period_pkey" PRIMARY KEY (id);

ALTER TABLE "eval_lane" ADD CONSTRAINT "eval_lane_pkey" PRIMARY KEY (lane);

ALTER TABLE "eval_result" ADD CONSTRAINT "eval_result_pkey" PRIMARY KEY (id);

ALTER TABLE "eval_run" ADD CONSTRAINT "eval_run_pkey" PRIMARY KEY (id);

ALTER TABLE "file_authorization_admission" ADD CONSTRAINT "file_authorization_admission_pkey" PRIMARY KEY (id);

ALTER TABLE "file_chunk" ADD CONSTRAINT "file_chunk_pkey" PRIMARY KEY (id);

ALTER TABLE "file_collection" ADD CONSTRAINT "file_collection_pkey" PRIMARY KEY (id);

ALTER TABLE "file_evidence_scope" ADD CONSTRAINT "file_evidence_scope_pkey" PRIMARY KEY (id);

ALTER TABLE "file_field_override" ADD CONSTRAINT "file_field_override_pkey" PRIMARY KEY (id);

ALTER TABLE "file_index_artifact" ADD CONSTRAINT "file_index_artifact_pkey" PRIMARY KEY (id);

ALTER TABLE "file_index_job" ADD CONSTRAINT "file_index_job_pkey" PRIMARY KEY (id);

ALTER TABLE "file_label" ADD CONSTRAINT "file_label_pkey" PRIMARY KEY (id);

ALTER TABLE "file_lineage" ADD CONSTRAINT "file_lineage_pkey" PRIMARY KEY (id);

ALTER TABLE "file_project_link" ADD CONSTRAINT "file_project_link_pkey" PRIMARY KEY (id);

ALTER TABLE "file_resource" ADD CONSTRAINT "file_resource_pkey" PRIMARY KEY (id);

ALTER TABLE "file_result_window" ADD CONSTRAINT "file_result_window_pkey" PRIMARY KEY (id);

ALTER TABLE "file_version" ADD CONSTRAINT "file_version_pkey" PRIMARY KEY (id);

ALTER TABLE "fundraising_portfolio_company" ADD CONSTRAINT "fundraising_portfolio_company_pkey" PRIMARY KEY (id);

ALTER TABLE "fundraising_prospect" ADD CONSTRAINT "fundraising_prospect_pkey" PRIMARY KEY (id);

ALTER TABLE "geocoded_place" ADD CONSTRAINT "geocoded_place_pkey" PRIMARY KEY (query);

ALTER TABLE "hermesMessage" ADD CONSTRAINT "hermesMessage_pkey" PRIMARY KEY (id);

ALTER TABLE "hermesPendingConnection" ADD CONSTRAINT "hermesPendingConnection_pkey" PRIMARY KEY ("connectionId");

ALTER TABLE "history" ADD CONSTRAINT "history_network_check" CHECK (network = ANY (ARRAY['mainnet'::text, 'preprod'::text]));

ALTER TABLE "history" ADD CONSTRAINT "history_pkey" PRIMARY KEY (id);

ALTER TABLE "invitation" ADD CONSTRAINT "invitation_pkey" PRIMARY KEY (id);

ALTER TABLE "jobShare" ADD CONSTRAINT "jobShare_pkey" PRIMARY KEY (id);

ALTER TABLE "jobShare" ADD CONSTRAINT "jobShare_single_target_check" CHECK ((
CASE
    WHEN "jobId" IS NULL THEN 0
    ELSE 1
END +
CASE
    WHEN "taskId" IS NULL THEN 0
    ELSE 1
END +
CASE
    WHEN "projectId" IS NULL THEN 0
    ELSE 1
END) = 1);

ALTER TABLE "jwks" ADD CONSTRAINT "jwks_pkey" PRIMARY KEY (id);

ALTER TABLE "marketing_strategy" ADD CONSTRAINT "marketing_strategy_pkey" PRIMARY KEY (id);

ALTER TABLE "marketing_strategy_file" ADD CONSTRAINT "marketing_strategy_file_pkey" PRIMARY KEY (id);

ALTER TABLE "member" ADD CONSTRAINT "member_pkey" PRIMARY KEY (id);

ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_pkey" PRIMARY KEY (id);

ALTER TABLE "newsletter_event" ADD CONSTRAINT "newsletter_event_pkey" PRIMARY KEY (id);

ALTER TABLE "newsletter_issue" ADD CONSTRAINT "newsletter_issue_pkey" PRIMARY KEY (id);

ALTER TABLE "newsletter_send" ADD CONSTRAINT "newsletter_send_pkey" PRIMARY KEY (id);

ALTER TABLE "newsletter_sending_domain" ADD CONSTRAINT "newsletter_sending_domain_pkey" PRIMARY KEY (id);

ALTER TABLE "newsletter_subscriber" ADD CONSTRAINT "newsletter_subscriber_pkey" PRIMARY KEY (id);

ALTER TABLE "notice" ADD CONSTRAINT "notice_pkey" PRIMARY KEY (id);

ALTER TABLE "noticeAcknowledgment" ADD CONSTRAINT "noticeAcknowledgment_pkey" PRIMARY KEY (id);

ALTER TABLE "notification" ADD CONSTRAINT "notification_network_check" CHECK (network = ANY (ARRAY['mainnet'::text, 'preprod'::text]));

ALTER TABLE "notification" ADD CONSTRAINT "notification_pkey" PRIMARY KEY (id);

ALTER TABLE "notification_preference" ADD CONSTRAINT "notification_preference_category_split_check" CHECK (category <> ALL (ARRAY['JOB'::text, 'TASK'::text]));

ALTER TABLE "notification_preference" ADD CONSTRAINT "notification_preference_pkey" PRIMARY KEY (id);

ALTER TABLE "oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_pkey" PRIMARY KEY (id);

ALTER TABLE "oauthClient" ADD CONSTRAINT "oauthClient_pkey" PRIMARY KEY (id);

ALTER TABLE "oauthClientAssertion" ADD CONSTRAINT "oauthClientAssertion_pkey" PRIMARY KEY (id);

ALTER TABLE "oauthClientResource" ADD CONSTRAINT "oauthClientResource_pkey" PRIMARY KEY (id);

ALTER TABLE "oauthConsent" ADD CONSTRAINT "oauthConsent_pkey" PRIMARY KEY (id);

ALTER TABLE "oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_pkey" PRIMARY KEY (id);

ALTER TABLE "oauthResource" ADD CONSTRAINT "oauthResource_pkey" PRIMARY KEY (id);

ALTER TABLE "omi_daily_summary" ADD CONSTRAINT "omi_daily_summary_pkey" PRIMARY KEY (id);

ALTER TABLE "omi_snippet" ADD CONSTRAINT "omi_snippet_pkey" PRIMARY KEY (id);

ALTER TABLE "organization" ADD CONSTRAINT "organization_pkey" PRIMARY KEY (id);

ALTER TABLE "organizationInviteLink" ADD CONSTRAINT "organizationInviteLink_pkey" PRIMARY KEY (id);

ALTER TABLE "passkey" ADD CONSTRAINT "passkey_pkey" PRIMARY KEY (id);

ALTER TABLE "polar_order" ADD CONSTRAINT "polar_order_pkey" PRIMARY KEY ("polarOrderId");

ALTER TABLE "polar_subscription" ADD CONSTRAINT "polar_subscription_pkey" PRIMARY KEY (id);

ALTER TABLE "preprod_access_change" ADD CONSTRAINT "preprod_access_change_pkey" PRIMARY KEY (id);

ALTER TABLE "project" ADD CONSTRAINT "project_identifier_format_check" CHECK (identifier ~ '^[A-Z][A-Z0-9]{1,6}$'::text);

ALTER TABLE "project" ADD CONSTRAINT "project_pkey" PRIMARY KEY (id);

ALTER TABLE "project" ADD CONSTRAINT "project_studio_logo_position_check" CHECK ("studioLogoPosition" = ANY (ARRAY['top-left'::text, 'top-right'::text, 'bottom-left'::text, 'bottom-right'::text]));

ALTER TABLE "project_ad_account" ADD CONSTRAINT "project_ad_account_pkey" PRIMARY KEY (id);

ALTER TABLE "project_ad_connection" ADD CONSTRAINT "project_ad_connection_pkey" PRIMARY KEY (id);

ALTER TABLE "project_ad_market_ads_job" ADD CONSTRAINT "project_ad_market_ads_job_pkey" PRIMARY KEY ("projectId");

ALTER TABLE "project_ad_market_profile" ADD CONSTRAINT "project_ad_market_profile_pkey" PRIMARY KEY ("projectId");

ALTER TABLE "project_ad_market_snapshot" ADD CONSTRAINT "project_ad_market_snapshot_pkey" PRIMARY KEY (id);

ALTER TABLE "project_close_operation" ADD CONSTRAINT "project_close_operation_pkey" PRIMARY KEY (id);

ALTER TABLE "project_event" ADD CONSTRAINT "project_event_pkey" PRIMARY KEY (id);

ALTER TABLE "project_hide" ADD CONSTRAINT "project_hide_pkey" PRIMARY KEY (id);

ALTER TABLE "project_identifier_alias" ADD CONSTRAINT "project_identifier_alias_format_check" CHECK (identifier ~ '^[A-Z][A-Z0-9]{1,6}$'::text);

ALTER TABLE "project_identifier_alias" ADD CONSTRAINT "project_identifier_alias_pkey" PRIMARY KEY ("workspaceId", identifier);

ALTER TABLE "project_image_asset" ADD CONSTRAINT "project_image_asset_pkey" PRIMARY KEY (id);

ALTER TABLE "project_image_headline" ADD CONSTRAINT "project_image_headline_pkey" PRIMARY KEY ("assetId");

ALTER TABLE "project_image_job" ADD CONSTRAINT "project_image_job_pkey" PRIMARY KEY (id);

ALTER TABLE "project_image_prompt_snapshot" ADD CONSTRAINT "project_image_prompt_snapshot_pkey" PRIMARY KEY ("jobId");

ALTER TABLE "project_image_review" ADD CONSTRAINT "project_image_review_pkey" PRIMARY KEY (id);

ALTER TABLE "project_image_session" ADD CONSTRAINT "project_image_session_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_action_task" ADD CONSTRAINT "project_seo_action_task_owner_check" CHECK (("projectId" IS NOT NULL) <> ("auditId" IS NOT NULL));

ALTER TABLE "project_seo_action_task" ADD CONSTRAINT "project_seo_action_task_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_analysis" ADD CONSTRAINT "project_seo_analysis_owner_check" CHECK (("projectId" IS NOT NULL) <> ("auditId" IS NOT NULL));

ALTER TABLE "project_seo_analysis" ADD CONSTRAINT "project_seo_analysis_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_audit_action_status" ADD CONSTRAINT "project_seo_audit_action_status_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_competitor" ADD CONSTRAINT "project_seo_competitor_owner_check" CHECK (("projectId" IS NOT NULL) <> ("auditId" IS NOT NULL));

ALTER TABLE "project_seo_competitor" ADD CONSTRAINT "project_seo_competitor_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_derivation" ADD CONSTRAINT "project_seo_derivation_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_impact_verdict" ADD CONSTRAINT "project_seo_impact_verdict_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_keyword" ADD CONSTRAINT "project_seo_keyword_owner_check" CHECK (("projectId" IS NOT NULL) <> ("auditId" IS NOT NULL));

ALTER TABLE "project_seo_keyword" ADD CONSTRAINT "project_seo_keyword_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_observation" ADD CONSTRAINT "project_seo_observation_owner_check" CHECK (("projectId" IS NOT NULL) <> ("auditId" IS NOT NULL));

ALTER TABLE "project_seo_observation" ADD CONSTRAINT "project_seo_observation_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_observation" ADD CONSTRAINT "project_seo_observation_visibility_check" CHECK (visibility = ANY (ARRAY['PRIVATE'::text, 'SHARED'::text]));

ALTER TABLE "project_seo_page" ADD CONSTRAINT "project_seo_page_owner_check" CHECK (("projectId" IS NOT NULL) <> ("auditId" IS NOT NULL));

ALTER TABLE "project_seo_page" ADD CONSTRAINT "project_seo_page_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_rank_point" ADD CONSTRAINT "project_seo_rank_point_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_research" ADD CONSTRAINT "project_seo_research_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_scope" ADD CONSTRAINT "project_seo_scope_owner_check" CHECK (("projectId" IS NOT NULL) <> ("auditId" IS NOT NULL));

ALTER TABLE "project_seo_scope" ADD CONSTRAINT "project_seo_scope_pkey" PRIMARY KEY (id);

ALTER TABLE "project_seo_suggestion" ADD CONSTRAINT "project_seo_suggestion_pkey" PRIMARY KEY (id);

ALTER TABLE "project_social_connection" ADD CONSTRAINT "project_social_connection_pkey" PRIMARY KEY (id);

ALTER TABLE "project_social_connection_audit" ADD CONSTRAINT "project_social_connection_audit_pkey" PRIMARY KEY (id);

ALTER TABLE "project_social_connection_intent" ADD CONSTRAINT "project_social_connection_intent_pkey" PRIMARY KEY ("connectionId");

ALTER TABLE "project_social_queue_slot" ADD CONSTRAINT "project_social_queue_slot_minutes_check" CHECK ("minutesFromMidnight" >= 0 AND "minutesFromMidnight" <= 1439);

ALTER TABLE "project_social_queue_slot" ADD CONSTRAINT "project_social_queue_slot_pkey" PRIMARY KEY (id);

ALTER TABLE "project_social_queue_slot" ADD CONSTRAINT "project_social_queue_slot_weekday_check" CHECK (weekday >= 0 AND weekday <= 6);

ALTER TABLE "project_star" ADD CONSTRAINT "project_star_pkey" PRIMARY KEY (id);

ALTER TABLE "project_studio_product_catalog" ADD CONSTRAINT "project_studio_product_catalog_pkey" PRIMARY KEY ("projectId");

ALTER TABLE "project_trend_source" ADD CONSTRAINT "project_trend_source_pkey" PRIMARY KEY (id);

ALTER TABLE "push_device_consent" ADD CONSTRAINT "push_device_consent_pkey" PRIMARY KEY (id);

ALTER TABLE "push_device_registration" ADD CONSTRAINT "push_device_registration_pkey" PRIMARY KEY (channel, "deviceId");

ALTER TABLE "rateLimit" ADD CONSTRAINT "rateLimit_pkey" PRIMARY KEY (id);

ALTER TABLE "reference_image" ADD CONSTRAINT "reference_image_pkey" PRIMARY KEY (id);

ALTER TABLE "seo_alert_handled" ADD CONSTRAINT "seo_alert_handled_pkey" PRIMARY KEY ("alertId");

ALTER TABLE "seo_audit" ADD CONSTRAINT "seo_audit_pkey" PRIMARY KEY (id);

ALTER TABLE "seo_audit_chat_turn" ADD CONSTRAINT "seo_audit_chat_turn_pkey" PRIMARY KEY (id);

ALTER TABLE "seo_audit_chat_turn" ADD CONSTRAINT "seo_audit_chat_turn_visibility_check" CHECK (visibility = ANY (ARRAY['PRIVATE'::text, 'SHARED'::text]));

ALTER TABLE "seo_connection" ADD CONSTRAINT "seo_connection_pkey" PRIMARY KEY (id);

ALTER TABLE "seo_connection_intent" ADD CONSTRAINT "seo_connection_intent_pkey" PRIMARY KEY ("connectionId");

ALTER TABLE "session" ADD CONSTRAINT "session_pkey" PRIMARY KEY (id);

ALTER TABLE "sign_up_context" ADD CONSTRAINT "sign_up_context_pkey" PRIMARY KEY (id);

ALTER TABLE "skill_catalog_entry" ADD CONSTRAINT "skill_catalog_entry_pkey" PRIMARY KEY (id);

ALTER TABLE "social_account_post" ADD CONSTRAINT "social_account_post_pkey" PRIMARY KEY (id);

ALTER TABLE "social_comment" ADD CONSTRAINT "social_comment_pkey" PRIMARY KEY (id);

ALTER TABLE "social_performance_snapshot" ADD CONSTRAINT "social_performance_snapshot_pkey" PRIMARY KEY (id);

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_creator_exactly_one_check" CHECK ((("creatorUserId" IS NOT NULL)::integer + ("creatorCoworkerId" IS NOT NULL)::integer + ("creatorSokoBotId" IS NOT NULL)::integer) = 1);

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_pkey" PRIMARY KEY (id);

ALTER TABLE "social_post_publish_attempt" ADD CONSTRAINT "social_post_publish_attempt_pkey" PRIMARY KEY (id);

ALTER TABLE "social_post_thread_part" ADD CONSTRAINT "social_post_thread_part_pkey" PRIMARY KEY (id);

ALTER TABLE "social_post_thread_part" ADD CONSTRAINT "social_post_thread_part_position_check" CHECK ("position" >= 2 AND "position" <= 25);

ALTER TABLE "soko_bot" ADD CONSTRAINT "soko_bot_owner_scope_check" CHECK ("userId" IS NULL OR "projectId" IS NULL);

ALTER TABLE "soko_bot" ADD CONSTRAINT "soko_bot_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot" ADD CONSTRAINT "soko_bot_shared_room_owner_check" CHECK ("sharedRoomId" IS NULL OR "userId" IS NULL);

ALTER TABLE "soko_bot_account_question" ADD CONSTRAINT "soko_bot_account_question_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_admin_action" ADD CONSTRAINT "soko_bot_admin_action_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_authored_version" ADD CONSTRAINT "soko_bot_authored_version_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_authority_spend" ADD CONSTRAINT "soko_bot_authority_spend_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_context_snapshot" ADD CONSTRAINT "soko_bot_context_snapshot_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_delegation" ADD CONSTRAINT "soko_bot_delegation_network_check" CHECK (network = ANY (ARRAY['mainnet'::text, 'preprod'::text]));

ALTER TABLE "soko_bot_delegation" ADD CONSTRAINT "soko_bot_delegation_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_delivery" ADD CONSTRAINT "soko_bot_delivery_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_effect_outbox" ADD CONSTRAINT "soko_bot_effect_outbox_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_event" ADD CONSTRAINT "soko_bot_event_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_event_inbox" ADD CONSTRAINT "soko_bot_event_inbox_network_check" CHECK (network IS NULL OR purpose = 'JOB_EVENT'::text AND (network = ANY (ARRAY['mainnet'::text, 'preprod'::text])));

ALTER TABLE "soko_bot_event_inbox" ADD CONSTRAINT "soko_bot_event_inbox_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_installed_skill" ADD CONSTRAINT "soko_bot_installed_skill_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_integration" ADD CONSTRAINT "soko_bot_integration_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_intent" ADD CONSTRAINT "soko_bot_intent_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_intent_outcome" ADD CONSTRAINT "soko_bot_intent_outcome_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_lab_run" ADD CONSTRAINT "soko_bot_lab_run_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_legacy_message" ADD CONSTRAINT "soko_bot_legacy_message_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_mail_draft" ADD CONSTRAINT "soko_bot_mail_draft_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_mcp_server" ADD CONSTRAINT "soko_bot_mcp_server_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_memory_revision" ADD CONSTRAINT "soko_bot_memory_revision_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_model_call" ADD CONSTRAINT "soko_bot_model_call_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_model_evaluation" ADD CONSTRAINT "soko_bot_model_evaluation_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_nudge" ADD CONSTRAINT "soko_bot_nudge_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_pending_decision" ADD CONSTRAINT "soko_bot_pending_decision_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_runtime_event" ADD CONSTRAINT "soko_bot_runtime_event_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_secret" ADD CONSTRAINT "soko_bot_secret_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_setting" ADD CONSTRAINT "soko_bot_setting_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_task_action_claim" ADD CONSTRAINT "soko_bot_task_action_claim_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_task_watch" ADD CONSTRAINT "soko_bot_task_watch_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_tool_call" ADD CONSTRAINT "soko_bot_tool_call_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_turn" ADD CONSTRAINT "soko_bot_turn_network_check" CHECK (network = ANY (ARRAY['mainnet'::text, 'preprod'::text]));

ALTER TABLE "soko_bot_turn" ADD CONSTRAINT "soko_bot_turn_pkey" PRIMARY KEY (id);

ALTER TABLE "soko_bot_watch" ADD CONSTRAINT "soko_bot_watch_pkey" PRIMARY KEY (id);

ALTER TABLE "subscription" ADD CONSTRAINT "subscription_pkey" PRIMARY KEY (id);

ALTER TABLE "sync_metadata" ADD CONSTRAINT "sync_metadata_pkey" PRIMARY KEY (id);

ALTER TABLE "table_change" ADD CONSTRAINT "table_change_pkey" PRIMARY KEY (id);

ALTER TABLE "table_column" ADD CONSTRAINT "table_column_pkey" PRIMARY KEY (id);

ALTER TABLE "table_operation" ADD CONSTRAINT "table_operation_pkey" PRIMARY KEY (id);

ALTER TABLE "table_row" ADD CONSTRAINT "table_row_pkey" PRIMARY KEY (id);

ALTER TABLE "table_task_scope" ADD CONSTRAINT "table_task_scope_pkey" PRIMARY KEY (id);

ALTER TABLE "table_view" ADD CONSTRAINT "table_view_pkey" PRIMARY KEY (id);

ALTER TABLE "task" ADD CONSTRAINT "task_assignee_at_most_one_check" CHECK ((
CASE
    WHEN "assigneeId" IS NOT NULL THEN 1
    ELSE 0
END +
CASE
    WHEN "assigneeSokoBotId" IS NOT NULL THEN 1
    ELSE 0
END +
CASE
    WHEN "assigneeUserId" IS NOT NULL THEN 1
    ELSE 0
END) <= 1);

ALTER TABLE "task" ADD CONSTRAINT "task_creator_at_most_one_check" CHECK ((("creatorUserId" IS NOT NULL)::integer + ("creatorCoworkerId" IS NOT NULL)::integer + ("creatorSokoBotId" IS NOT NULL)::integer) <= 1);

ALTER TABLE "task" ADD CONSTRAINT "task_pkey" PRIMARY KEY (id);

ALTER TABLE "task" ADD CONSTRAINT "task_private_has_owner_check" CHECK (visibility <> 'PRIVATE'::"TaskVisibility" OR "ownerId" IS NOT NULL);

ALTER TABLE "task" ADD CONSTRAINT "task_subtask_not_self_check" CHECK ("parentTaskId" <> id);

ALTER TABLE "task" ADD CONSTRAINT "task_subtask_position_check" CHECK (("parentTaskId" IS NULL) = ("position" IS NULL));

ALTER TABLE "taskEvent" ADD CONSTRAINT "taskEvent_network_check" CHECK (network = ANY (ARRAY['mainnet'::text, 'preprod'::text]));

ALTER TABLE "taskEvent" ADD CONSTRAINT "taskEvent_pkey" PRIMARY KEY (id);

ALTER TABLE "task_due_date_change" ADD CONSTRAINT "task_due_date_change_pkey" PRIMARY KEY (id);

ALTER TABLE "task_event_mention" ADD CONSTRAINT "task_event_mention_pkey" PRIMARY KEY (id);

ALTER TABLE "task_file" ADD CONSTRAINT "task_file_pkey" PRIMARY KEY (id);

ALTER TABLE "task_follower" ADD CONSTRAINT "task_follower_pkey" PRIMARY KEY (id);

ALTER TABLE "task_identifier_alias" ADD CONSTRAINT "task_identifier_alias_pkey" PRIMARY KEY ("projectId", number);

ALTER TABLE "task_link" ADD CONSTRAINT "task_link_pkey" PRIMARY KEY (id);

ALTER TABLE "task_moment_delivery" ADD CONSTRAINT "task_moment_delivery_pkey" PRIMARY KEY (id);

ALTER TABLE "task_participant" ADD CONSTRAINT "task_participant_pkey" PRIMARY KEY (id);

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_assignee_at_most_one_check" CHECK ((
CASE
    WHEN "assigneeId" IS NOT NULL THEN 1
    ELSE 0
END +
CASE
    WHEN "assigneeSokoBotId" IS NOT NULL THEN 1
    ELSE 0
END +
CASE
    WHEN "assigneeUserId" IS NOT NULL THEN 1
    ELSE 0
END) <= 1);

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_counts_check" CHECK ("releasedCount" >= 0 AND ("intervalDays" IS NULL OR "intervalDays" > 0));

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_creator_at_most_one_check" CHECK ((("creatorUserId" IS NOT NULL)::integer + ("creatorCoworkerId" IS NOT NULL)::integer + ("creatorSokoBotId" IS NOT NULL)::integer) <= 1);

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_end_rule_check" CHECK ("endsMode" = 'NEVER'::"TaskScheduleEndsMode" AND "endsOn" IS NULL AND "targetRunCount" IS NULL OR "endsMode" = 'ON'::"TaskScheduleEndsMode" AND "endsOn" IS NOT NULL AND "targetRunCount" IS NULL OR "endsMode" = 'AFTER'::"TaskScheduleEndsMode" AND "endsOn" IS NULL AND "targetRunCount" > 0);

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_pkey" PRIMARY KEY (id);

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_private_has_owner_check" CHECK (visibility <> 'PRIVATE'::"TaskVisibility" OR "ownerId" IS NOT NULL);

ALTER TABLE "task_schedule_create_operation" ADD CONSTRAINT "task_schedule_create_operation_pkey" PRIMARY KEY (id);

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_actor_at_most_one_check" CHECK ("actorUserId" IS NULL OR "actorCoworkerId" IS NULL);

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_manual_released_check" CHECK (NOT manual OR state = 'RELEASED'::"TaskScheduleRunState");

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_pkey" PRIMARY KEY (id);

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_released_task_check" CHECK (state = 'RELEASED'::"TaskScheduleRunState" AND "releasedTaskId" IS NOT NULL OR state <> 'RELEASED'::"TaskScheduleRunState" AND "releasedTaskId" IS NULL);

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_source_project_check" CHECK ("sourceType" = 'PROJECT'::"CalendarSourceType" AND "sourceProjectId" IS NOT NULL OR "sourceType" <> 'PROJECT'::"CalendarSourceType" AND "sourceProjectId" IS NULL);

ALTER TABLE "task_view_preference" ADD CONSTRAINT "task_view_preference_pkey" PRIMARY KEY (id);

ALTER TABLE "task_workspace_tag" ADD CONSTRAINT "task_workspace_tag_pkey" PRIMARY KEY ("taskId", "labelId");

ALTER TABLE "task_workspace_tag_decision" ADD CONSTRAINT "task_workspace_tag_decision_pkey" PRIMARY KEY ("taskId", "labelId");

ALTER TABLE "team_standup" ADD CONSTRAINT "team_standup_pkey" PRIMARY KEY (id);

ALTER TABLE "team_standup_run" ADD CONSTRAINT "team_standup_run_pkey" PRIMARY KEY (id);

ALTER TABLE "tracked_competitor" ADD CONSTRAINT "tracked_competitor_pkey" PRIMARY KEY (id);

ALTER TABLE "trend_account" ADD CONSTRAINT "trend_account_pkey" PRIMARY KEY (id);

ALTER TABLE "trend_account_niche" ADD CONSTRAINT "trend_account_niche_pkey" PRIMARY KEY (id);

ALTER TABLE "trend_pattern" ADD CONSTRAINT "trend_pattern_pkey" PRIMARY KEY (id);

ALTER TABLE "trend_post" ADD CONSTRAINT "trend_post_pkey" PRIMARY KEY (id);

ALTER TABLE "user" ADD CONSTRAINT "user_pkey" PRIMARY KEY (id);

ALTER TABLE "utmAttribution" ADD CONSTRAINT "utmAttribution_pkey" PRIMARY KEY (id);

ALTER TABLE "vendor" ADD CONSTRAINT "vendor_pkey" PRIMARY KEY (id);

ALTER TABLE "vendor_grant" ADD CONSTRAINT "vendor_grant_pkey" PRIMARY KEY (id);

ALTER TABLE "vendor_member" ADD CONSTRAINT "vendor_member_pkey" PRIMARY KEY (id);

ALTER TABLE "vendor_member_invite" ADD CONSTRAINT "vendor_member_invite_pkey" PRIMARY KEY (id);

ALTER TABLE "verification" ADD CONSTRAINT "verification_pkey" PRIMARY KEY (id);

ALTER TABLE "workspace" ADD CONSTRAINT "workspace_owner_check" CHECK ("userId" IS NOT NULL AND "organizationId" IS NULL OR "organizationId" IS NOT NULL AND "userId" IS NULL);

ALTER TABLE "workspace" ADD CONSTRAINT "workspace_pkey" PRIMARY KEY (id);

ALTER TABLE "workspace_ad_data_consent" ADD CONSTRAINT "workspace_ad_data_consent_pkey" PRIMARY KEY ("workspaceId");

ALTER TABLE "workspace_label" ADD CONSTRAINT "workspace_label_custom_color_check" CHECK ("customColor"::text ~ '^#[0-9A-F]{6}$'::text);

ALTER TABLE "workspace_label" ADD CONSTRAINT "workspace_label_pkey" PRIMARY KEY (id);

CREATE UNIQUE INDEX "Lock_key_key" ON "Lock" USING btree (key);

CREATE UNIQUE INDEX "account_twitter_accountId_key" ON account USING btree ("accountId") WHERE "providerId" = 'twitter'::text;

CREATE INDEX "account_userId_idx" ON account USING btree ("userId");

CREATE UNIQUE INDEX "ad_eval_assetId_rubricVersion_key" ON ad_eval USING btree ("assetId", "rubricVersion");

CREATE INDEX "ad_eval_workspaceId_overall_idx" ON ad_eval USING btree ("workspaceId", overall);

CREATE INDEX "ad_eval_daily_budget_workspaceId_idx" ON ad_eval_daily_budget USING btree ("workspaceId");

CREATE INDEX "ad_event_assetId_type_idx" ON ad_event USING btree ("assetId", type);

CREATE INDEX "ad_event_userId_idx" ON ad_event USING btree ("userId");

CREATE INDEX "ad_event_workspaceId_createdAt_idx" ON ad_event USING btree ("workspaceId", "createdAt");

CREATE INDEX "ad_feedback_assetId_idx" ON ad_feedback USING btree ("assetId");

CREATE INDEX "ad_feedback_batchId_idx" ON ad_feedback USING btree ("batchId");

CREATE INDEX "ad_feedback_otherAssetId_idx" ON ad_feedback USING btree ("otherAssetId");

CREATE INDEX "ad_feedback_projectId_idx" ON ad_feedback USING btree ("projectId");

CREATE UNIQUE INDEX "ad_feedback_userId_assetId_kind_otherAssetId_key" ON ad_feedback USING btree ("userId", "assetId", kind, "otherAssetId");

CREATE UNIQUE INDEX "ad_feedback_userId_assetId_thumb_key" ON ad_feedback USING btree ("userId", "assetId") WHERE kind = 'THUMB'::"AdFeedbackKind";

CREATE INDEX "ad_feedback_workspaceId_createdAt_idx" ON ad_feedback USING btree ("workspaceId", "createdAt");

CREATE INDEX "apikey_configId_idx" ON apikey USING btree ("configId");

CREATE INDEX apikey_key_idx ON apikey USING btree (key);

CREATE INDEX "apikey_referenceId_idx" ON apikey USING btree ("referenceId");

CREATE INDEX "badge_campaign_feature_startsAt_idx" ON badge_campaign USING btree (feature, "startsAt");

CREATE INDEX "badge_campaign_startsAt_endsAt_idx" ON badge_campaign USING btree ("startsAt", "endsAt");

CREATE INDEX "badge_campaign_seen_campaignId_idx" ON badge_campaign_seen USING btree ("campaignId");

CREATE UNIQUE INDEX "brand_brain_projectId_key" ON brand_brain USING btree ("projectId");

CREATE INDEX "calendar_event_userId_idx" ON calendar_event USING btree ("userId");

CREATE INDEX "calendar_event_workspaceId_startsAt_idx" ON calendar_event USING btree ("workspaceId", "startsAt");

CREATE UNIQUE INDEX "calendar_invalidation_outbox_dedupeKey_key" ON calendar_invalidation_outbox USING btree ("dedupeKey");

CREATE INDEX calendar_invalidation_outbox_pending_idx ON calendar_invalidation_outbox USING btree ("nextAttemptAt", id) WHERE "publishedAt" IS NULL AND "failedAt" IS NULL;

CREATE INDEX "calendar_invalidation_outbox_projectId_calendarRevision_idx" ON calendar_invalidation_outbox USING btree ("projectId", "calendarRevision");

CREATE INDEX "calendar_invalidation_outbox_publishedAt_nextAttemptAt_idx" ON calendar_invalidation_outbox USING btree ("publishedAt", "nextAttemptAt");

CREATE INDEX "calendar_invalidation_outbox_workspaceId_calendarRevision_idx" ON calendar_invalidation_outbox USING btree ("workspaceId", "calendarRevision");

CREATE UNIQUE INDEX "chat_catch_up_summary_userId_scope_key" ON chat_catch_up_summary USING btree ("userId", scope);

CREATE UNIQUE INDEX "chat_message_signal_messageId_key" ON chat_message_signal USING btree ("messageId");

CREATE INDEX "chat_message_signal_roomId_taggedAt_idx" ON chat_message_signal USING btree ("roomId", "taggedAt");

CREATE INDEX "chat_message_signal_state_availableAt_idx" ON chat_message_signal USING btree (state, "availableAt");

CREATE UNIQUE INDEX "chat_message_signal_correction_signalId_userId_tag_key" ON chat_message_signal_correction USING btree ("signalId", "userId", tag);

CREATE INDEX "chat_message_signal_correction_userId_idx" ON chat_message_signal_correction USING btree ("userId");

CREATE INDEX "chat_room_createdByUserId_kind_updatedAt_idx" ON chat_room USING btree ("createdByUserId", kind, "updatedAt");

CREATE UNIQUE INDEX chat_room_org_less_channel_slug_key ON chat_room USING btree (slug) WHERE kind = 'channel'::text AND "organizationId" IS NULL AND slug IS NOT NULL;

CREATE INDEX "chat_room_organizationId_archivedAt_updatedAt_idx" ON chat_room USING btree ("organizationId", "archivedAt", "updatedAt");

CREATE UNIQUE INDEX "chat_room_organizationId_channel_slug_key" ON chat_room USING btree ("organizationId", slug) WHERE kind = 'channel'::text AND slug IS NOT NULL;

CREATE UNIQUE INDEX "chat_room_organizationId_directKey_key" ON chat_room USING btree ("organizationId", "directKey") WHERE "organizationId" IS NOT NULL AND "directKey" IS NOT NULL;

CREATE INDEX "chat_room_organizationId_kind_discoverability_archivedAt_idx" ON chat_room USING btree ("organizationId", kind, discoverability, "archivedAt");

CREATE INDEX "chat_room_organizationId_kind_updatedAt_idx" ON chat_room USING btree ("organizationId", kind, "updatedAt");

CREATE UNIQUE INDEX "chat_room_personal_directKey_key" ON chat_room USING btree ("directKey") WHERE "organizationId" IS NULL AND "directKey" IS NOT NULL;

CREATE UNIQUE INDEX "chat_room_providerConversationId_key" ON chat_room USING btree ("providerConversationId") WHERE "providerConversationId" IS NOT NULL;

CREATE INDEX "chat_room_coworker_member_coworkerId_idx" ON chat_room_coworker_member USING btree ("coworkerId");

CREATE UNIQUE INDEX "chat_room_coworker_member_roomId_coworkerId_key" ON chat_room_coworker_member USING btree ("roomId", "coworkerId");

CREATE INDEX chat_room_guest_invitation_email_status_idx ON chat_room_guest_invitation USING btree (email, status);

CREATE INDEX "chat_room_guest_invitation_inviterId_createdAt_idx" ON chat_room_guest_invitation USING btree ("inviterId", "createdAt");

CREATE INDEX "chat_room_guest_invitation_roomId_status_idx" ON chat_room_guest_invitation USING btree ("roomId", status);

CREATE UNIQUE INDEX chat_room_guest_invitation_room_email_pending_uidx ON chat_room_guest_invitation USING btree ("roomId", email) WHERE status = 'pending'::text;

CREATE INDEX "chat_room_guest_invitation_status_expiresAt_idx" ON chat_room_guest_invitation USING btree (status, "expiresAt");

CREATE INDEX "chat_room_guest_invite_link_createdByUserId_createdAt_idx" ON chat_room_guest_invite_link USING btree ("createdByUserId", "createdAt");

CREATE INDEX "chat_room_guest_invite_link_roomId_createdAt_idx" ON chat_room_guest_invite_link USING btree ("roomId", "createdAt");

CREATE INDEX "chat_room_guest_invite_link_roomId_revokedAt_expiresAt_idx" ON chat_room_guest_invite_link USING btree ("roomId", "revokedAt", "expiresAt");

CREATE UNIQUE INDEX chat_room_guest_invite_link_token_key ON chat_room_guest_invite_link USING btree (token);

CREATE INDEX "chat_room_mention_coworkerId_status_idx" ON chat_room_mention USING btree ("coworkerId", status);

CREATE UNIQUE INDEX "chat_room_mention_messageId_coworkerId_key" ON chat_room_mention USING btree ("messageId", "coworkerId");

CREATE UNIQUE INDEX "chat_room_mention_messageId_sokoBotId_key" ON chat_room_mention USING btree ("messageId", "sokoBotId");

CREATE UNIQUE INDEX "chat_room_mention_responseMessageId_key" ON chat_room_mention USING btree ("responseMessageId");

CREATE INDEX "chat_room_mention_sokoBotId_status_idx" ON chat_room_mention USING btree ("sokoBotId", status);

CREATE INDEX "chat_room_message_deletedAt_idx" ON chat_room_message USING btree ("deletedAt");

CREATE INDEX "chat_room_message_parentMessageId_createdAt_idx" ON chat_room_message USING btree ("parentMessageId", "createdAt");

CREATE UNIQUE INDEX "chat_room_message_roomId_clientMessageId_key" ON chat_room_message USING btree ("roomId", "clientMessageId");

CREATE INDEX "chat_room_message_roomId_createdAt_idx" ON chat_room_message USING btree ("roomId", "createdAt");

CREATE INDEX "chat_room_message_roomId_parentMessageId_createdAt_idx" ON chat_room_message USING btree ("roomId", "parentMessageId", "createdAt");

CREATE UNIQUE INDEX "chat_room_message_roomId_responsesApiResponseId_key" ON chat_room_message USING btree ("roomId", "responsesApiResponseId");

CREATE INDEX "chat_room_message_senderCoworkerId_idx" ON chat_room_message USING btree ("senderCoworkerId");

CREATE INDEX "chat_room_message_senderSokoBotId_idx" ON chat_room_message USING btree ("senderSokoBotId");

CREATE INDEX "chat_room_message_senderUserId_idx" ON chat_room_message USING btree ("senderUserId");

CREATE UNIQUE INDEX "chat_room_message_skill_messageId_skillId_key" ON chat_room_message_skill USING btree ("messageId", "skillId");

CREATE UNIQUE INDEX "chat_room_pinned_message_roomId_messageId_key" ON chat_room_pinned_message USING btree ("roomId", "messageId");

CREATE INDEX "chat_room_pinned_message_roomId_pinnedAt_idx" ON chat_room_pinned_message USING btree ("roomId", "pinnedAt" DESC);

CREATE INDEX "chat_room_reaction_messageId_emoji_idx" ON chat_room_reaction USING btree ("messageId", emoji);

CREATE UNIQUE INDEX "chat_room_reaction_messageId_userId_emoji_key" ON chat_room_reaction USING btree ("messageId", "userId", emoji);

CREATE INDEX "chat_room_reaction_userId_idx" ON chat_room_reaction USING btree ("userId");

CREATE INDEX "chat_room_read_state_roomId_lastReadAt_idx" ON chat_room_read_state USING btree ("roomId", "lastReadAt");

CREATE UNIQUE INDEX "chat_room_read_state_roomId_userId_key" ON chat_room_read_state USING btree ("roomId", "userId");

CREATE INDEX "chat_room_read_state_userId_idx" ON chat_room_read_state USING btree ("userId");

CREATE UNIQUE INDEX "chat_room_saved_message_userId_messageId_key" ON chat_room_saved_message USING btree ("userId", "messageId");

CREATE INDEX "chat_room_saved_message_userId_savedAt_idx" ON chat_room_saved_message USING btree ("userId", "savedAt" DESC);

CREATE UNIQUE INDEX "chat_room_soko_bot_member_roomId_sokoBotId_key" ON chat_room_soko_bot_member USING btree ("roomId", "sokoBotId");

CREATE INDEX "chat_room_soko_bot_member_sokoBotId_idx" ON chat_room_soko_bot_member USING btree ("sokoBotId");

CREATE INDEX "chat_room_thread_read_state_parentMessageId_idx" ON chat_room_thread_read_state USING btree ("parentMessageId");

CREATE INDEX "chat_room_thread_read_state_userId_idx" ON chat_room_thread_read_state USING btree ("userId");

CREATE UNIQUE INDEX "chat_room_thread_read_state_userId_parentMessageId_key" ON chat_room_thread_read_state USING btree ("userId", "parentMessageId");

CREATE UNIQUE INDEX "chat_room_user_member_roomId_userId_key" ON chat_room_user_member USING btree ("roomId", "userId");

CREATE INDEX "chat_room_user_member_userId_idx" ON chat_room_user_member USING btree ("userId");

CREATE INDEX "chat_room_user_member_userId_mutedAt_idx" ON chat_room_user_member USING btree ("userId", "mutedAt");

CREATE INDEX "chat_room_user_member_userId_starredAt_idx" ON chat_room_user_member USING btree ("userId", "starredAt");

CREATE INDEX "chat_room_user_mention_messageId_idx" ON chat_room_user_mention USING btree ("messageId");

CREATE UNIQUE INDEX "chat_room_user_mention_messageId_userId_key" ON chat_room_user_mention USING btree ("messageId", "userId");

CREATE INDEX "chat_room_user_mention_userId_idx" ON chat_room_user_mention USING btree ("userId");

CREATE UNIQUE INDEX "cmo_picture_pick_marketingStrategyId_pieceId_slot_visualKey_key" ON cmo_picture_pick USING btree ("marketingStrategyId", "pieceId", slot, "visualKey");

CREATE INDEX "cmo_picture_pick_projectId_pickedAt_idx" ON cmo_picture_pick USING btree ("projectId", "pickedAt");

CREATE INDEX "cmo_upgrade_seen_sokoBotId_idx" ON cmo_upgrade_seen USING btree ("sokoBotId");

CREATE INDEX "company_leave_personId_idx" ON company_leave USING btree ("personId");

CREATE INDEX "company_leave_workspaceId_startsOn_idx" ON company_leave USING btree ("workspaceId", "startsOn");

CREATE INDEX "company_people_userId_idx" ON company_people USING btree ("userId");

CREATE INDEX "company_people_workspaceId_idx" ON company_people USING btree ("workspaceId");

CREATE UNIQUE INDEX "company_people_workspaceId_userId_key" ON company_people USING btree ("workspaceId", "userId");

CREATE UNIQUE INDEX "company_profile_workspaceId_key" ON company_profile USING btree ("workspaceId");

CREATE INDEX "company_round_workspaceId_idx" ON company_round USING btree ("workspaceId");

CREATE INDEX "competitor_check_projectId_createdAt_idx" ON competitor_check USING btree ("projectId", "createdAt");

CREATE UNIQUE INDEX "competitor_check_projectId_day_key" ON competitor_check USING btree ("projectId", day);

CREATE UNIQUE INDEX "competitor_check_transactionId_key" ON competitor_check USING btree ("transactionId");

CREATE UNIQUE INDEX "competitor_feed_projectId_checkDay_key" ON competitor_feed USING btree ("projectId", "checkDay");

CREATE INDEX "competitor_feed_projectId_createdAt_idx" ON competitor_feed USING btree ("projectId", "createdAt");

CREATE UNIQUE INDEX "competitor_page_snapshot_competitorId_kind_key" ON competitor_page_snapshot USING btree ("competitorId", kind);

CREATE UNIQUE INDEX "competitor_signal_competitorId_dedupeKey_key" ON competitor_signal USING btree ("competitorId", "dedupeKey");

CREATE INDEX "competitor_signal_projectId_observedAt_idx" ON competitor_signal USING btree ("projectId", "observedAt");

CREATE INDEX "contact_mergedIntoId_idx" ON contact USING btree ("mergedIntoId");

CREATE INDEX "contact_workspaceId_archivedAt_updatedAt_id_idx" ON contact USING btree ("workspaceId", "archivedAt", "updatedAt", id);

CREATE INDEX "contact_workspaceId_awaitingReplySince_idx" ON contact USING btree ("workspaceId", "awaitingReplySince");

CREATE INDEX "contact_workspaceId_enrichedAt_idx" ON contact USING btree ("workspaceId", "enrichedAt");

CREATE INDEX "contact_workspaceId_followUpAt_idx" ON contact USING btree ("workspaceId", "followUpAt");

CREATE INDEX "contact_workspaceId_lastContactAt_idx" ON contact USING btree ("workspaceId", "lastContactAt");

CREATE INDEX "contact_workspaceId_name_idx" ON contact USING btree ("workspaceId", name);

CREATE UNIQUE INDEX "contact_workspaceId_userId_key" ON contact USING btree ("workspaceId", "userId");

CREATE INDEX "contact_activity_contactId_createdAt_id_idx" ON contact_activity USING btree ("contactId", "createdAt", id);

CREATE UNIQUE INDEX "contact_capture_state_integrationId_key" ON contact_capture_state USING btree ("integrationId");

CREATE INDEX "contact_capture_state_lastRunAt_idx" ON contact_capture_state USING btree ("lastRunAt");

CREATE INDEX "contact_channel_contactId_idx" ON contact_channel USING btree ("contactId");

CREATE UNIQUE INDEX "contact_channel_workspaceId_type_value_key" ON contact_channel USING btree ("workspaceId", type, value);

CREATE INDEX "contact_company_workspaceId_enrichedAt_idx" ON contact_company USING btree ("workspaceId", "enrichedAt");

CREATE UNIQUE INDEX "contact_company_workspaceId_key_key" ON contact_company USING btree ("workspaceId", key);

CREATE UNIQUE INDEX "contact_company_list_workspaceId_nameKey_key" ON contact_company_list USING btree ("workspaceId", "nameKey");

CREATE INDEX "contact_company_list_member_companyId_idx" ON contact_company_list_member USING btree ("companyId");

CREATE INDEX "contact_interaction_contactId_occurredAt_idx" ON contact_interaction USING btree ("contactId", "occurredAt");

CREATE INDEX "contact_interaction_contactId_userId_idx" ON contact_interaction USING btree ("contactId", "userId");

CREATE INDEX "contact_interaction_sokoBotId_idx" ON contact_interaction USING btree ("sokoBotId");

CREATE INDEX "contact_interaction_userId_idx" ON contact_interaction USING btree ("userId");

CREATE UNIQUE INDEX "contact_interaction_workspaceId_channel_sourceRef_key" ON contact_interaction USING btree ("workspaceId", channel, "sourceRef");

CREATE INDEX "contact_linkedin_connection_workspaceId_userId_idx" ON contact_linkedin_connection USING btree ("workspaceId", "userId");

CREATE UNIQUE INDEX "contact_list_workspaceId_nameKey_key" ON contact_list USING btree ("workspaceId", "nameKey");

CREATE INDEX "contact_list_member_contactId_idx" ON contact_list_member USING btree ("contactId");

CREATE INDEX "contact_not_duplicate_otherContactId_idx" ON contact_not_duplicate USING btree ("otherContactId");

CREATE INDEX "contact_not_duplicate_workspaceId_idx" ON contact_not_duplicate USING btree ("workspaceId");

CREATE INDEX "contact_people_search_contactId_idx" ON contact_people_search USING btree ("contactId");

CREATE INDEX "contact_people_search_listId_createdAt_idx" ON contact_people_search USING btree ("listId", "createdAt");

CREATE INDEX "contact_people_search_sokoBotId_createdAt_idx" ON contact_people_search USING btree ("sokoBotId", "createdAt");

CREATE UNIQUE INDEX "contact_people_search_transactionId_key" ON contact_people_search USING btree ("transactionId");

CREATE UNIQUE INDEX "contact_score_contactId_userId_key" ON contact_score USING btree ("contactId", "userId");

CREATE INDEX "contact_score_workspaceId_userId_idx" ON contact_score USING btree ("workspaceId", "userId");

CREATE INDEX contact_search_document_trgm_idx ON contact_search USING gin (document public.gin_trgm_ops);

CREATE INDEX contact_search_search_vector_idx ON contact_search USING gin (search_vector);

CREATE INDEX "contact_search_workspaceId_idx" ON contact_search USING btree ("workspaceId");

CREATE UNIQUE INDEX "contact_suggestion_listId_profileKey_key" ON contact_suggestion USING btree ("listId", "profileKey");

CREATE INDEX "contact_suggestion_listId_status_createdAt_idx" ON contact_suggestion USING btree ("listId", status, "createdAt");

CREATE INDEX "contact_x_follow_userId_idx" ON contact_x_follow USING btree ("userId");

CREATE INDEX "coworker_archivedAt_idx" ON coworker USING btree ("archivedAt");

CREATE UNIQUE INDEX coworker_slug_key ON coworker USING btree (slug);

CREATE UNIQUE INDEX "coworker_sokoBotId_key" ON coworker USING btree ("sokoBotId");

CREATE INDEX "coworker_vendorId_idx" ON coworker USING btree ("vendorId");

CREATE INDEX "coworker_api_key_coworkerId_idx" ON coworker_api_key USING btree ("coworkerId");

CREATE UNIQUE INDEX "coworker_api_key_keyHash_key" ON coworker_api_key USING btree ("keyHash");

CREATE INDEX "coworker_api_key_revokedAt_expiresAt_idx" ON coworker_api_key USING btree ("revokedAt", "expiresAt");

CREATE INDEX "coworker_api_key_sokoBotId_idx" ON coworker_api_key USING btree ("sokoBotId");

CREATE UNIQUE INDEX "coworker_assignment_coworkerId_userId_key" ON coworker_assignment USING btree ("coworkerId", "userId");

CREATE INDEX "coworker_assignment_userId_idx" ON coworker_assignment USING btree ("userId");

CREATE INDEX "coworker_workspace_access_coworkerId_status_idx" ON coworker_workspace_access USING btree ("coworkerId", status);

CREATE UNIQUE INDEX "coworker_workspace_access_coworkerId_workspaceId_key" ON coworker_workspace_access USING btree ("coworkerId", "workspaceId");

CREATE INDEX "coworker_workspace_access_workspaceId_status_idx" ON coworker_workspace_access USING btree ("workspaceId", status);

CREATE INDEX "cuso_email_ask_opt_in_sokoBotId_idx" ON cuso_email_ask_opt_in USING btree ("sokoBotId");

CREATE UNIQUE INDEX "cuso_email_thread_askEmailId_key" ON cuso_email_thread USING btree ("askEmailId");

CREATE UNIQUE INDEX "cuso_email_thread_resendInboxId_resendThreadId_key" ON cuso_email_thread USING btree ("resendInboxId", "resendThreadId");

CREATE INDEX "cuso_email_thread_roomId_idx" ON cuso_email_thread USING btree ("roomId");

CREATE INDEX "cuso_email_thread_rootChatMessageId_idx" ON cuso_email_thread USING btree ("rootChatMessageId");

CREATE INDEX "cuso_email_thread_sokoBotId_idx" ON cuso_email_thread USING btree ("sokoBotId");

CREATE UNIQUE INDEX "cuso_email_thread_userId_askKey_key" ON cuso_email_thread USING btree ("userId", "askKey");

CREATE INDEX "cuso_email_thread_userId_createdAt_idx" ON cuso_email_thread USING btree ("userId", "createdAt");

CREATE UNIQUE INDEX "data_room_sourceScope_ownerId_folderPath_key" ON data_room USING btree ("sourceScope", "ownerId", "folderPath");

CREATE INDEX data_room_storage_idx ON data_room USING btree (storage);

CREATE UNIQUE INDEX data_room_token_key ON data_room USING btree (token);

CREATE INDEX "data_room_colleague_userId_idx" ON data_room_colleague USING btree ("userId");

CREATE INDEX "data_room_event_memberId_createdAt_idx" ON data_room_event USING btree ("memberId", "createdAt");

CREATE INDEX "data_room_event_roomId_createdAt_idx" ON data_room_event USING btree ("roomId", "createdAt");

CREATE UNIQUE INDEX "data_room_member_roomId_email_key" ON data_room_member USING btree ("roomId", email);

CREATE INDEX "data_room_question_roomId_createdAt_idx" ON data_room_question USING btree ("roomId", "createdAt");

CREATE INDEX "data_table_projectId_idx" ON data_table USING btree ("projectId");

CREATE INDEX "data_table_workspaceId_archivedAt_updatedAt_id_idx" ON data_table USING btree ("workspaceId", "archivedAt", "updatedAt", id);

CREATE UNIQUE INDEX "drive_google_sheet_resourceId_key" ON drive_google_sheet USING btree ("resourceId");

CREATE INDEX "drive_google_sheet_syncedAt_idx" ON drive_google_sheet USING btree ("syncedAt");

CREATE UNIQUE INDEX "drive_share_resourceId_key" ON drive_share USING btree ("resourceId");

CREATE UNIQUE INDEX drive_share_token_key ON drive_share USING btree (token);

CREATE UNIQUE INDEX "drive_share_workspaceId_sourceScope_ownerId_folderPath_key" ON drive_share USING btree ("workspaceId", "sourceScope", "ownerId", "folderPath");

CREATE INDEX "drive_share_workspaceId_sourceScope_ownerId_idx" ON drive_share USING btree ("workspaceId", "sourceScope", "ownerId");

CREATE UNIQUE INDEX enterprise_contract_one_active_per_org ON enterprise_contract USING btree ("organizationId") WHERE status = 'active'::"EnterpriseContractStatus";

CREATE INDEX "enterprise_contract_organizationId_status_idx" ON enterprise_contract USING btree ("organizationId", status);

CREATE INDEX "enterprise_contract_period_contractId_periodStart_idx" ON enterprise_contract_period USING btree ("contractId", "periodStart");

CREATE INDEX "enterprise_contract_period_status_periodStart_idx" ON enterprise_contract_period USING btree (status, "periodStart");

CREATE UNIQUE INDEX "eval_lane_workspaceId_key" ON eval_lane USING btree ("workspaceId");

CREATE INDEX "eval_result_caseId_createdAt_idx" ON eval_result USING btree ("caseId", "createdAt" DESC);

CREATE UNIQUE INDEX "eval_result_runId_caseId_repeat_key" ON eval_result USING btree ("runId", "caseId", repeat);

CREATE INDEX "eval_result_runId_repeat_position_idx" ON eval_result USING btree ("runId", repeat, "position");

CREATE INDEX "eval_run_createdAt_idx" ON eval_run USING btree ("createdAt" DESC);

CREATE INDEX "eval_run_status_createdAt_idx" ON eval_run USING btree (status, "createdAt");

CREATE INDEX "file_authorization_admission_admittedAt_idx" ON file_authorization_admission USING btree ("admittedAt");

CREATE INDEX "file_authorization_admission_payloadDigest_idx" ON file_authorization_admission USING btree ("payloadDigest");

CREATE INDEX "file_authorization_admission_workspaceId_admittedAt_idx" ON file_authorization_admission USING btree ("workspaceId", "admittedAt");

CREATE INDEX "file_chunk_evidenceScopeId_idx" ON file_chunk USING btree ("evidenceScopeId");

CREATE INDEX file_chunk_search_vector_idx ON file_chunk USING gin (search_vector);

CREATE INDEX "file_chunk_versionId_ordinal_idx" ON file_chunk USING btree ("versionId", ordinal);

CREATE UNIQUE INDEX file_chunk_version_key ON file_chunk USING btree ("versionId", "chunkId");

CREATE UNIQUE INDEX file_collection_name_key ON file_collection USING btree ("workspaceId", "ownerUserId", name);

CREATE INDEX "file_collection_workspaceId_isShared_idx" ON file_collection USING btree ("workspaceId", "isShared");

CREATE UNIQUE INDEX file_evidence_scope_source_key ON file_evidence_scope USING btree ("workspaceId", "sourceKind", "sourceScope", "sourceId");

CREATE INDEX "file_evidence_scope_workspaceId_scopeVersion_idx" ON file_evidence_scope USING btree ("workspaceId", "scopeVersion");

CREATE INDEX "file_field_override_evidenceScopeId_idx" ON file_field_override USING btree ("evidenceScopeId");

CREATE UNIQUE INDEX file_field_override_key ON file_field_override USING btree ("resourceId", field, "labelId", "evidenceScopeId");

CREATE INDEX "file_field_override_labelId_idx" ON file_field_override USING btree ("labelId");

CREATE INDEX "file_field_override_resourceId_idx" ON file_field_override USING btree ("resourceId");

CREATE UNIQUE INDEX file_index_artifact_namespace_key ON file_index_artifact USING btree ("jobId", attempt, namespace);

CREATE INDEX "file_index_artifact_state_createdAt_idx" ON file_index_artifact USING btree (state, "createdAt");

CREATE UNIQUE INDEX file_index_job_dedupe_key ON file_index_job USING btree ("dedupeKey");

CREATE INDEX "file_index_job_resourceId_pipeline_idx" ON file_index_job USING btree ("resourceId", pipeline);

CREATE INDEX "file_index_job_state_pipeline_updatedAt_idx" ON file_index_job USING btree (state, pipeline, "updatedAt");

CREATE INDEX "file_index_job_state_runAfter_idx" ON file_index_job USING btree (state, "runAfter");

CREATE UNIQUE INDEX file_label_assignment_key ON file_label USING btree ("resourceId", "labelId", "evidenceScopeId");

CREATE INDEX "file_label_evidenceScopeId_idx" ON file_label USING btree ("evidenceScopeId");

CREATE INDEX "file_label_labelId_state_idx" ON file_label USING btree ("labelId", state);

CREATE INDEX "file_label_resourceId_state_idx" ON file_label USING btree ("resourceId", state);

CREATE UNIQUE INDEX file_lineage_root_key ON file_lineage USING btree ("workspaceId", "sourceKind", "sourceScope", "rootId");

CREATE INDEX "file_lineage_workspaceId_idx" ON file_lineage USING btree ("workspaceId");

CREATE INDEX "file_project_link_evidenceScopeId_idx" ON file_project_link USING btree ("evidenceScopeId");

CREATE UNIQUE INDEX file_project_link_key ON file_project_link USING btree ("resourceId", "projectId", "evidenceScopeId");

CREATE INDEX "file_project_link_projectId_state_idx" ON file_project_link USING btree ("projectId", state);

CREATE INDEX "file_project_link_resourceId_state_idx" ON file_project_link USING btree ("resourceId", state);

CREATE INDEX "file_resource_lineageId_idx" ON file_resource USING btree ("lineageId");

CREATE INDEX file_resource_normalized_name_prefix_idx ON file_resource USING btree ("workspaceId", "normalizedName" text_pattern_ops);

CREATE INDEX file_resource_normalized_name_trgm_idx ON file_resource USING gin ("normalizedName" public.gin_trgm_ops);

CREATE INDEX "file_resource_sourceProjectId_idx" ON file_resource USING btree ("sourceProjectId");

CREATE INDEX "file_resource_sourceTaskId_idx" ON file_resource USING btree ("sourceTaskId");

CREATE UNIQUE INDEX file_resource_source_key ON file_resource USING btree ("workspaceId", "sourceKind", "sourceScope", "sourceId");

CREATE INDEX "file_resource_workspaceId_lifecycle_updatedAt_idx" ON file_resource USING btree ("workspaceId", lifecycle, "updatedAt");

CREATE INDEX "file_resource_workspaceId_normalizedName_idx" ON file_resource USING btree ("workspaceId", "normalizedName");

CREATE INDEX "file_result_window_expiresAt_idx" ON file_result_window USING btree ("expiresAt");

CREATE INDEX "file_result_window_workspaceId_actorFingerprint_idx" ON file_result_window USING btree ("workspaceId", "actorFingerprint");

CREATE INDEX "file_version_extractionState_idx" ON file_version USING btree ("extractionState");

CREATE INDEX "file_version_resourceId_createdAt_idx" ON file_version USING btree ("resourceId", "createdAt");

CREATE UNIQUE INDEX file_version_revision_key ON file_version USING btree ("resourceId", revision);

CREATE INDEX "fundraising_portfolio_company_contactId_idx" ON fundraising_portfolio_company USING btree ("contactId");

CREATE INDEX "fundraising_portfolio_company_workspaceId_name_idx" ON fundraising_portfolio_company USING btree ("workspaceId", name);

CREATE UNIQUE INDEX "fundraising_prospect_contactId_key" ON fundraising_prospect USING btree ("contactId");

CREATE INDEX "fundraising_prospect_workspaceId_stage_idx" ON fundraising_prospect USING btree ("workspaceId", stage);

CREATE INDEX "hermesMessage_userId_createdAt_idx" ON "hermesMessage" USING btree ("userId", "createdAt");

CREATE INDEX "hermesPendingConnection_expiresAt_idx" ON "hermesPendingConnection" USING btree ("expiresAt");

CREATE UNIQUE INDEX "history_network_kind_entityId_key" ON history USING btree (network, kind, "entityId");

CREATE INDEX "history_sokoBotId_idx" ON history USING btree ("sokoBotId");

CREATE UNIQUE INDEX "history_untagged_kind_entityId_key" ON history USING btree (kind, "entityId") WHERE network IS NULL;

CREATE INDEX "history_userId_sortAt_id_idx" ON history USING btree ("userId", "sortAt" DESC, id DESC);

CREATE INDEX "history_workspaceId_sortAt_id_idx" ON history USING btree ("workspaceId", "sortAt" DESC, id DESC);

CREATE UNIQUE INDEX "jobShare_jobId_key" ON "jobShare" USING btree ("jobId");

CREATE UNIQUE INDEX "jobShare_projectId_key" ON "jobShare" USING btree ("projectId");

CREATE UNIQUE INDEX "jobShare_taskId_key" ON "jobShare" USING btree ("taskId");

CREATE UNIQUE INDEX "jobShare_token_key" ON "jobShare" USING btree (token);

CREATE UNIQUE INDEX marketing_strategy_one_approved_key ON marketing_strategy USING btree ("projectId") WHERE "approvedAt" IS NOT NULL;

CREATE INDEX "marketing_strategy_projectId_createdAt_idx" ON marketing_strategy USING btree ("projectId", "createdAt");

CREATE INDEX "marketing_strategy_file_fileResourceId_idx" ON marketing_strategy_file USING btree ("fileResourceId");

CREATE UNIQUE INDEX "marketing_strategy_file_marketingStrategyId_entryId_key" ON marketing_strategy_file USING btree ("marketingStrategyId", "entryId");

CREATE INDEX "member_organizationId_seatAssignedAt_idx" ON member USING btree ("organizationId", "seatAssignedAt");

CREATE UNIQUE INDEX "member_userId_organizationId_key" ON member USING btree ("userId", "organizationId");

CREATE INDEX "newsletter_contactListId_idx" ON newsletter USING btree ("contactListId");

CREATE UNIQUE INDEX "newsletter_projectId_key" ON newsletter USING btree ("projectId");

CREATE UNIQUE INDEX "newsletter_publicSlug_key" ON newsletter USING btree ("publicSlug");

CREATE INDEX "newsletter_workspaceId_idx" ON newsletter USING btree ("workspaceId");

CREATE INDEX "newsletter_event_issueId_type_idx" ON newsletter_event USING btree ("issueId", type);

CREATE INDEX "newsletter_event_newsletterId_occurredAt_idx" ON newsletter_event USING btree ("newsletterId", "occurredAt");

CREATE UNIQUE INDEX "newsletter_event_providerEventId_key" ON newsletter_event USING btree ("providerEventId");

CREATE INDEX "newsletter_event_sendId_idx" ON newsletter_event USING btree ("sendId");

CREATE INDEX "newsletter_event_subscriberId_idx" ON newsletter_event USING btree ("subscriberId");

CREATE INDEX "newsletter_issue_newsletterId_status_idx" ON newsletter_issue USING btree ("newsletterId", status);

CREATE INDEX "newsletter_issue_projectId_status_scheduledAt_idx" ON newsletter_issue USING btree ("projectId", status, "scheduledAt");

CREATE UNIQUE INDEX "newsletter_issue_publicSlug_key" ON newsletter_issue USING btree ("publicSlug");

CREATE INDEX "newsletter_issue_status_leaseExpiresAt_idx" ON newsletter_issue USING btree (status, "leaseExpiresAt");

CREATE INDEX "newsletter_issue_status_scheduledAt_idx" ON newsletter_issue USING btree (status, "scheduledAt");

CREATE INDEX "newsletter_issue_taskId_idx" ON newsletter_issue USING btree ("taskId");

CREATE INDEX "newsletter_issue_workspaceId_scheduledAt_idx" ON newsletter_issue USING btree ("workspaceId", "scheduledAt");

CREATE INDEX "newsletter_send_issueId_status_attemptedAt_idx" ON newsletter_send USING btree ("issueId", status, "attemptedAt");

CREATE UNIQUE INDEX "newsletter_send_issueId_subscriberId_key" ON newsletter_send USING btree ("issueId", "subscriberId");

CREATE UNIQUE INDEX "newsletter_send_providerMessageId_key" ON newsletter_send USING btree ("providerMessageId");

CREATE INDEX "newsletter_send_sendingDomainId_attemptedAt_idx" ON newsletter_send USING btree ("sendingDomainId", "attemptedAt");

CREATE INDEX "newsletter_send_subscriberId_idx" ON newsletter_send USING btree ("subscriberId");

CREATE UNIQUE INDEX newsletter_sending_domain_domain_key ON newsletter_sending_domain USING btree (domain);

CREATE UNIQUE INDEX "newsletter_sending_domain_projectId_key" ON newsletter_sending_domain USING btree ("projectId");

CREATE UNIQUE INDEX "newsletter_sending_domain_resendDomainId_key" ON newsletter_sending_domain USING btree ("resendDomainId");

CREATE INDEX "newsletter_subscriber_contactId_idx" ON newsletter_subscriber USING btree ("contactId");

CREATE INDEX "newsletter_subscriber_newsletterId_createdAt_id_idx" ON newsletter_subscriber USING btree ("newsletterId", "createdAt", id);

CREATE UNIQUE INDEX "newsletter_subscriber_newsletterId_email_key" ON newsletter_subscriber USING btree ("newsletterId", email);

CREATE INDEX "newsletter_subscriber_newsletterId_status_createdAt_id_idx" ON newsletter_subscriber USING btree ("newsletterId", status, "createdAt", id);

CREATE INDEX "newsletter_subscriber_newsletterId_status_id_idx" ON newsletter_subscriber USING btree ("newsletterId", status, id);

CREATE INDEX "newsletter_subscriber_newsletterId_status_idx" ON newsletter_subscriber USING btree ("newsletterId", status);

CREATE INDEX "notice_isActive_effectiveAt_idx" ON notice USING btree ("isActive", "effectiveAt");

CREATE INDEX "noticeAcknowledgment_noticeId_acknowledgedAt_idx" ON "noticeAcknowledgment" USING btree ("noticeId", "acknowledgedAt");

CREATE INDEX "noticeAcknowledgment_userId_acknowledgedAt_idx" ON "noticeAcknowledgment" USING btree ("userId", "acknowledgedAt");

CREATE UNIQUE INDEX "noticeAcknowledgment_userId_noticeId_key" ON "noticeAcknowledgment" USING btree ("userId", "noticeId");

CREATE INDEX "notification_createdAt_idx" ON notification USING btree ("createdAt");

CREATE INDEX "notification_eventId_idx" ON notification USING btree ("eventId");

CREATE INDEX "notification_kind_eventId_idx" ON notification USING btree (kind, "eventId");

CREATE INDEX "notification_kind_referenceId_idx" ON notification USING btree (kind, "referenceId");

CREATE UNIQUE INDEX notification_network_dedupe_key ON notification USING btree (network, "userId", kind, "referenceId", "eventId", "messageKey");

CREATE INDEX "notification_organizationId_userId_idx" ON notification USING btree ("organizationId", "userId");

CREATE INDEX "notification_publishNextAttemptAt_idx" ON notification USING btree ("publishNextAttemptAt") WHERE "publishNextAttemptAt" IS NOT NULL;

CREATE UNIQUE INDEX notification_untagged_dedupe_key ON notification USING btree ("userId", kind, "referenceId", "eventId", "messageKey") WHERE network IS NULL;

CREATE INDEX "notification_userId_createdAt_id_idx" ON notification USING btree ("userId", "createdAt" DESC, id DESC);

CREATE INDEX "notification_userId_isRead_idx" ON notification USING btree ("userId", "isRead");

CREATE INDEX "notification_userId_workspaceId_idx" ON notification USING btree ("userId", "workspaceId");

CREATE INDEX "notification_workspaceId_idx" ON notification USING btree ("workspaceId");

CREATE UNIQUE INDEX "notification_preference_userId_category_channel_key" ON notification_preference USING btree ("userId", category, channel);

CREATE INDEX "oauthAccessToken_authorizationCodeId_idx" ON "oauthAccessToken" USING btree ("authorizationCodeId");

CREATE INDEX "oauthAccessToken_clientId_idx" ON "oauthAccessToken" USING btree ("clientId");

CREATE INDEX "oauthAccessToken_refreshId_idx" ON "oauthAccessToken" USING btree ("refreshId");

CREATE INDEX "oauthAccessToken_sessionId_idx" ON "oauthAccessToken" USING btree ("sessionId");

CREATE UNIQUE INDEX "oauthAccessToken_token_key" ON "oauthAccessToken" USING btree (token);

CREATE INDEX "oauthAccessToken_userId_idx" ON "oauthAccessToken" USING btree ("userId");

CREATE UNIQUE INDEX "oauthClient_clientId_key" ON "oauthClient" USING btree ("clientId");

CREATE INDEX "oauthClient_userId_idx" ON "oauthClient" USING btree ("userId");

CREATE INDEX "oauthClientResource_clientId_idx" ON "oauthClientResource" USING btree ("clientId");

CREATE UNIQUE INDEX "oauthClientResource_clientId_resourceId_key" ON "oauthClientResource" USING btree ("clientId", "resourceId");

CREATE INDEX "oauthClientResource_resourceId_idx" ON "oauthClientResource" USING btree ("resourceId");

CREATE INDEX "oauthConsent_clientId_idx" ON "oauthConsent" USING btree ("clientId");

CREATE INDEX "oauthConsent_userId_idx" ON "oauthConsent" USING btree ("userId");

CREATE INDEX "oauthRefreshToken_authorizationCodeId_idx" ON "oauthRefreshToken" USING btree ("authorizationCodeId");

CREATE INDEX "oauthRefreshToken_clientId_idx" ON "oauthRefreshToken" USING btree ("clientId");

CREATE INDEX "oauthRefreshToken_sessionId_idx" ON "oauthRefreshToken" USING btree ("sessionId");

CREATE UNIQUE INDEX "oauthRefreshToken_token_key" ON "oauthRefreshToken" USING btree (token);

CREATE INDEX "oauthRefreshToken_userId_idx" ON "oauthRefreshToken" USING btree ("userId");

CREATE UNIQUE INDEX "oauthResource_identifier_key" ON "oauthResource" USING btree (identifier);

CREATE INDEX "omi_daily_summary_userId_date_idx" ON omi_daily_summary USING btree ("userId", date);

CREATE UNIQUE INDEX "omi_daily_summary_userId_date_key" ON omi_daily_summary USING btree ("userId", date);

CREATE UNIQUE INDEX "omi_snippet_userId_externalId_key" ON omi_snippet USING btree ("userId", "externalId");

CREATE INDEX "omi_snippet_userId_recordedAt_idx" ON omi_snippet USING btree ("userId", "recordedAt");

CREATE INDEX "omi_snippet_userId_sessionId_idx" ON omi_snippet USING btree ("userId", "sessionId");

CREATE UNIQUE INDEX organization_slug_key ON organization USING btree (slug);

CREATE UNIQUE INDEX "organization_stripeCustomerId_key" ON organization USING btree ("stripeCustomerId");

CREATE INDEX "organizationInviteLink_organizationId_idx" ON "organizationInviteLink" USING btree ("organizationId");

CREATE UNIQUE INDEX "organizationInviteLink_token_key" ON "organizationInviteLink" USING btree (token);

CREATE INDEX "passkey_credentialID_idx" ON passkey USING btree ("credentialID");

CREATE INDEX "passkey_userId_idx" ON passkey USING btree ("userId");

CREATE INDEX "polar_subscription_organizationId_idx" ON polar_subscription USING btree ("organizationId");

CREATE UNIQUE INDEX "polar_subscription_polarSubscriptionId_key" ON polar_subscription USING btree ("polarSubscriptionId");

CREATE INDEX "polar_subscription_projectId_idx" ON polar_subscription USING btree ("projectId");

CREATE UNIQUE INDEX polar_subscription_project_live_key ON polar_subscription USING btree ("projectId") WHERE "endedAt" IS NULL;

CREATE INDEX "preprod_access_change_targetType_targetId_createdAt_idx" ON preprod_access_change USING btree ("targetType", "targetId", "createdAt");

CREATE UNIQUE INDEX "project_workspaceId_identifier_key" ON project USING btree ("workspaceId", identifier);

CREATE INDEX "project_workspaceId_idx" ON project USING btree ("workspaceId");

CREATE INDEX "project_ad_account_connectionId_idx" ON project_ad_account USING btree ("connectionId");

CREATE UNIQUE INDEX "project_ad_account_projectId_provider_externalAccountId_key" ON project_ad_account USING btree ("projectId", provider, "externalAccountId");

CREATE UNIQUE INDEX "project_ad_connection_composioConnectedAccountId_key" ON project_ad_connection USING btree ("composioConnectedAccountId");

CREATE INDEX "project_ad_connection_projectId_idx" ON project_ad_connection USING btree ("projectId");

CREATE UNIQUE INDEX "project_ad_market_snapshot_projectId_kind_requestKey_key" ON project_ad_market_snapshot USING btree ("projectId", kind, "requestKey");

CREATE INDEX "project_close_operation_actorUserId_idx" ON project_close_operation USING btree ("actorUserId");

CREATE UNIQUE INDEX "project_close_operation_projectId_key" ON project_close_operation USING btree ("projectId");

CREATE INDEX "project_close_operation_state_nextAttemptAt_idx" ON project_close_operation USING btree (state, "nextAttemptAt");

CREATE INDEX "project_event_actorUserId_idx" ON project_event USING btree ("actorUserId");

CREATE INDEX "project_event_closeOperationId_idx" ON project_event USING btree ("closeOperationId");

CREATE UNIQUE INDEX "project_event_eventKey_key" ON project_event USING btree ("eventKey");

CREATE INDEX "project_event_projectId_createdAt_id_idx" ON project_event USING btree ("projectId", "createdAt", id);

CREATE INDEX "project_hide_projectId_idx" ON project_hide USING btree ("projectId");

CREATE UNIQUE INDEX "project_hide_userId_projectId_key" ON project_hide USING btree ("userId", "projectId");

CREATE INDEX "project_identifier_alias_projectId_idx" ON project_identifier_alias USING btree ("projectId");

CREATE UNIQUE INDEX "project_image_asset_jobId_key" ON project_image_asset USING btree ("jobId");

CREATE INDEX "project_image_asset_parentId_idx" ON project_image_asset USING btree ("parentId");

CREATE INDEX "project_image_asset_projectId_createdAt_idx" ON project_image_asset USING btree ("projectId", "createdAt");

CREATE UNIQUE INDEX "project_image_asset_rootId_version_key" ON project_image_asset USING btree ("rootId", version);

CREATE INDEX "project_image_asset_workspaceId_idx" ON project_image_asset USING btree ("workspaceId");

CREATE INDEX "project_image_job_batchSlotId_idx" ON project_image_job USING btree ("batchSlotId");

CREATE UNIQUE INDEX "project_image_job_falRequestId_key" ON project_image_job USING btree ("falRequestId");

CREATE INDEX "project_image_job_parentAssetId_idx" ON project_image_job USING btree ("parentAssetId");

CREATE INDEX "project_image_job_projectId_batchId_idx" ON project_image_job USING btree ("projectId", "batchId");

CREATE INDEX "project_image_job_projectId_createdAt_idx" ON project_image_job USING btree ("projectId", "createdAt");

CREATE UNIQUE INDEX "project_image_job_projectId_idempotencyKey_key" ON project_image_job USING btree ("projectId", "idempotencyKey");

CREATE UNIQUE INDEX "project_image_job_refundTransactionId_key" ON project_image_job USING btree ("refundTransactionId");

CREATE INDEX "project_image_job_requestedByUserId_idx" ON project_image_job USING btree ("requestedByUserId");

CREATE INDEX "project_image_job_sessionId_idx" ON project_image_job USING btree ("sessionId");

CREATE INDEX "project_image_job_status_updatedAt_idx" ON project_image_job USING btree (status, "updatedAt");

CREATE UNIQUE INDEX "project_image_job_transactionId_key" ON project_image_job USING btree ("transactionId");

CREATE INDEX "project_image_job_workspaceId_idx" ON project_image_job USING btree ("workspaceId");

CREATE UNIQUE INDEX "project_image_review_assetId_key" ON project_image_review USING btree ("assetId");

CREATE INDEX "project_image_review_decidedByUserId_idx" ON project_image_review USING btree ("decidedByUserId");

CREATE INDEX "project_image_session_createdByUserId_idx" ON project_image_session USING btree ("createdByUserId");

CREATE UNIQUE INDEX "project_image_session_eveSessionId_key" ON project_image_session USING btree ("eveSessionId");

CREATE UNIQUE INDEX "project_image_session_projectId_clientIntentId_key" ON project_image_session USING btree ("projectId", "clientIntentId");

CREATE INDEX "project_image_session_projectId_lastActivityAt_idx" ON project_image_session USING btree ("projectId", "lastActivityAt");

CREATE INDEX "project_image_session_workspaceId_idx" ON project_image_session USING btree ("workspaceId");

CREATE UNIQUE INDEX "project_seo_action_task_auditId_idempotencyKey_key" ON project_seo_action_task USING btree ("auditId", "idempotencyKey");

CREATE UNIQUE INDEX "project_seo_action_task_auditId_observationId_actionId_key" ON project_seo_action_task USING btree ("auditId", "observationId", "actionId");

CREATE UNIQUE INDEX "project_seo_action_task_projectId_idempotencyKey_key" ON project_seo_action_task USING btree ("projectId", "idempotencyKey");

CREATE UNIQUE INDEX "project_seo_action_task_projectId_observationId_actionId_key" ON project_seo_action_task USING btree ("projectId", "observationId", "actionId");

CREATE INDEX "project_seo_analysis_auditId_createdAt_idx" ON project_seo_analysis USING btree ("auditId", "createdAt");

CREATE UNIQUE INDEX "project_seo_analysis_auditId_idempotencyKey_key" ON project_seo_analysis USING btree ("auditId", "idempotencyKey");

CREATE INDEX "project_seo_analysis_projectId_createdAt_idx" ON project_seo_analysis USING btree ("projectId", "createdAt");

CREATE UNIQUE INDEX "project_seo_analysis_projectId_idempotencyKey_key" ON project_seo_analysis USING btree ("projectId", "idempotencyKey");

CREATE UNIQUE INDEX "project_seo_analysis_taskId_key" ON project_seo_analysis USING btree ("taskId");

CREATE UNIQUE INDEX "project_seo_audit_action_status_observationId_actionId_key" ON project_seo_audit_action_status USING btree ("observationId", "actionId");

CREATE UNIQUE INDEX "project_seo_competitor_auditId_url_key" ON project_seo_competitor USING btree ("auditId", url);

CREATE UNIQUE INDEX "project_seo_competitor_projectId_url_key" ON project_seo_competitor USING btree ("projectId", url);

CREATE UNIQUE INDEX "project_seo_derivation_claimId_key" ON project_seo_derivation USING btree ("claimId");

CREATE UNIQUE INDEX "project_seo_derivation_observationId_feed_key" ON project_seo_derivation USING btree ("observationId", feed);

CREATE INDEX project_seo_derivation_state_feed_idx ON project_seo_derivation USING btree (state, feed);

CREATE UNIQUE INDEX "project_seo_impact_verdict_claimId_key" ON project_seo_impact_verdict USING btree ("claimId");

CREATE UNIQUE INDEX "project_seo_impact_verdict_pageUrl_recheckAuditId_key" ON project_seo_impact_verdict USING btree ("pageUrl", "recheckAuditId");

CREATE INDEX project_seo_impact_verdict_state_idx ON project_seo_impact_verdict USING btree (state);

CREATE UNIQUE INDEX "project_seo_impact_verdict_suggestionId_changedAt_key" ON project_seo_impact_verdict USING btree ("suggestionId", "changedAt");

CREATE UNIQUE INDEX "project_seo_impact_verdict_taskId_key" ON project_seo_impact_verdict USING btree ("taskId");

CREATE UNIQUE INDEX "project_seo_keyword_auditId_keywordKey_countryCode_language_key" ON project_seo_keyword USING btree ("auditId", "keywordKey", "countryCode", "languageCode");

CREATE INDEX "project_seo_keyword_auditId_saved_idx" ON project_seo_keyword USING btree ("auditId", saved);

CREATE UNIQUE INDEX "project_seo_keyword_projectId_keywordKey_countryCode_langua_key" ON project_seo_keyword USING btree ("projectId", "keywordKey", "countryCode", "languageCode");

CREATE INDEX "project_seo_keyword_projectId_saved_idx" ON project_seo_keyword USING btree ("projectId", saved);

CREATE INDEX "project_seo_observation_auditId_ownerId_observedAt_idx" ON project_seo_observation USING btree ("auditId", "ownerId", "observedAt");

CREATE UNIQUE INDEX "project_seo_observation_auditId_sourceKey_key" ON project_seo_observation USING btree ("auditId", "sourceKey");

CREATE INDEX "project_seo_observation_projectId_ownerId_observedAt_idx" ON project_seo_observation USING btree ("projectId", "ownerId", "observedAt");

CREATE UNIQUE INDEX "project_seo_observation_projectId_sourceKey_key" ON project_seo_observation USING btree ("projectId", "sourceKey");

CREATE INDEX "project_seo_observation_sourceTaskId_idx" ON project_seo_observation USING btree ("sourceTaskId");

CREATE INDEX "project_seo_page_auditId_createdAt_idx" ON project_seo_page USING btree ("auditId", "createdAt");

CREATE UNIQUE INDEX "project_seo_page_auditId_url_key" ON project_seo_page USING btree ("auditId", url);

CREATE INDEX "project_seo_page_projectId_createdAt_idx" ON project_seo_page USING btree ("projectId", "createdAt");

CREATE UNIQUE INDEX "project_seo_page_projectId_url_key" ON project_seo_page USING btree ("projectId", url);

CREATE INDEX "project_seo_rank_point_key_observedAt_idx" ON project_seo_rank_point USING btree (key, "observedAt");

CREATE UNIQUE INDEX "project_seo_rank_point_observationId_key_key" ON project_seo_rank_point USING btree ("observationId", key);

CREATE UNIQUE INDEX "project_seo_research_projectId_kind_key_key" ON project_seo_research USING btree ("projectId", kind, key);

CREATE INDEX "project_seo_research_projectId_kind_observedAt_idx" ON project_seo_research USING btree ("projectId", kind, "observedAt");

CREATE INDEX "project_seo_scope_auditId_createdAt_idx" ON project_seo_scope USING btree ("auditId", "createdAt");

CREATE INDEX "project_seo_scope_projectId_createdAt_idx" ON project_seo_scope USING btree ("projectId", "createdAt");

CREATE UNIQUE INDEX "project_seo_suggestion_projectId_key_key" ON project_seo_suggestion USING btree ("projectId", key);

CREATE INDEX "project_seo_suggestion_projectId_kind_status_idx" ON project_seo_suggestion USING btree ("projectId", kind, status);

CREATE UNIQUE INDEX "project_social_connection_projectId_activeExternalAccountKe_key" ON project_social_connection USING btree ("projectId", "activeExternalAccountKey");

CREATE INDEX "project_social_connection_audit_projectSocialConnectionId_c_idx" ON project_social_connection_audit USING btree ("projectSocialConnectionId", "createdAt");

CREATE INDEX "project_social_connection_intent_expiresAt_idx" ON project_social_connection_intent USING btree ("expiresAt");

CREATE INDEX "project_social_queue_slot_projectId_idx" ON project_social_queue_slot USING btree ("projectId");

CREATE UNIQUE INDEX project_social_queue_slot_project_id_weekday_minutes_key ON project_social_queue_slot USING btree ("projectId", weekday, "minutesFromMidnight");

CREATE INDEX "project_star_projectId_idx" ON project_star USING btree ("projectId");

CREATE UNIQUE INDEX "project_star_userId_projectId_key" ON project_star USING btree ("userId", "projectId");

CREATE INDEX "project_star_userId_starredAt_idx" ON project_star USING btree ("userId", "starredAt");

CREATE INDEX "project_trend_source_projectId_removedAt_idx" ON project_trend_source USING btree ("projectId", "removedAt");

CREATE UNIQUE INDEX "project_trend_source_projectId_trendAccountId_key" ON project_trend_source USING btree ("projectId", "trendAccountId");

CREATE INDEX "project_trend_source_trackedCompetitorId_idx" ON project_trend_source USING btree ("trackedCompetitorId");

CREATE INDEX "project_trend_source_trendAccountId_idx" ON project_trend_source USING btree ("trendAccountId");

CREATE INDEX "push_device_consent_userId_channel_idx" ON push_device_consent USING btree ("userId", channel);

CREATE INDEX "push_device_registration_consentId_idx" ON push_device_registration USING btree ("consentId");

CREATE INDEX reference_image_kind_idx ON reference_image USING btree (kind);

CREATE UNIQUE INDEX "reference_image_libraryPath_key" ON reference_image USING btree ("libraryPath");

CREATE INDEX reference_image_usable_idx ON reference_image USING btree (usable);

CREATE INDEX "seo_audit_projectId_idx" ON seo_audit USING btree ("projectId");

CREATE INDEX "seo_audit_workspaceId_createdAt_id_idx" ON seo_audit USING btree ("workspaceId", "createdAt", id);

CREATE UNIQUE INDEX "seo_audit_workspaceId_idempotencyKey_key" ON seo_audit USING btree ("workspaceId", "idempotencyKey");

CREATE INDEX "seo_audit_chat_turn_auditId_userId_createdAt_idx" ON seo_audit_chat_turn USING btree ("auditId", "userId", "createdAt");

CREATE UNIQUE INDEX "seo_audit_chat_turn_auditId_userId_idempotencyKey_key" ON seo_audit_chat_turn USING btree ("auditId", "userId", "idempotencyKey");

CREATE INDEX "seo_audit_chat_turn_auditId_userId_status_idx" ON seo_audit_chat_turn USING btree ("auditId", "userId", status);

CREATE UNIQUE INDEX "seo_audit_chat_turn_transactionId_key" ON seo_audit_chat_turn USING btree ("transactionId");

CREATE UNIQUE INDEX "seo_connection_composioAccountId_key" ON seo_connection USING btree ("composioAccountId");

CREATE UNIQUE INDEX "seo_connection_workspaceId_userId_provider_key" ON seo_connection USING btree ("workspaceId", "userId", provider);

CREATE INDEX "seo_connection_intent_workspaceId_userId_provider_expiresAt_idx" ON seo_connection_intent USING btree ("workspaceId", "userId", provider, "expiresAt");

CREATE UNIQUE INDEX session_token_key ON session USING btree (token);

CREATE INDEX "session_userId_updatedAt_idx" ON session USING btree ("userId", "updatedAt" DESC);

CREATE UNIQUE INDEX "sign_up_context_userId_key" ON sign_up_context USING btree ("userId");

CREATE INDEX skill_catalog_entry_installs_idx ON skill_catalog_entry USING btree (installs);

CREATE UNIQUE INDEX "social_account_post_connectionId_externalId_key" ON social_account_post USING btree ("connectionId", "externalId");

CREATE INDEX "social_account_post_connectionId_fetchedAt_idx" ON social_account_post USING btree ("connectionId", "fetchedAt");

CREATE INDEX "social_account_post_connectionId_publishedAt_id_idx" ON social_account_post USING btree ("connectionId", "publishedAt", id);

CREATE INDEX "social_comment_projectId_status_idx" ON social_comment USING btree ("projectId", status);

CREATE UNIQUE INDEX "social_comment_provider_externalCommentId_key" ON social_comment USING btree (provider, "externalCommentId");

CREATE INDEX "social_comment_socialPostId_idx" ON social_comment USING btree ("socialPostId");

CREATE UNIQUE INDEX "social_performance_snapshot_connectionId_date_key" ON social_performance_snapshot USING btree ("connectionId", date);

CREATE INDEX "social_post_creatorCoworkerId_idx" ON social_post USING btree ("creatorCoworkerId");

CREATE INDEX "social_post_creatorSokoBotId_idx" ON social_post USING btree ("creatorSokoBotId");

CREATE INDEX "social_post_creatorUserId_idx" ON social_post USING btree ("creatorUserId");

CREATE INDEX "social_post_marketingStrategyId_idx" ON social_post USING btree ("marketingStrategyId");

CREATE INDEX "social_post_projectId_status_scheduledAt_idx" ON social_post USING btree ("projectId", status, "scheduledAt");

CREATE INDEX "social_post_quotedPostId_idx" ON social_post USING btree ("quotedPostId");

CREATE INDEX "social_post_scheduledByCoworkerId_idx" ON social_post USING btree ("scheduledByCoworkerId");

CREATE INDEX "social_post_scheduledByUserId_idx" ON social_post USING btree ("scheduledByUserId");

CREATE INDEX "social_post_socialConnectionId_idx" ON social_post USING btree ("socialConnectionId");

CREATE INDEX "social_post_status_nextAttemptAt_idx" ON social_post USING btree (status, "nextAttemptAt");

CREATE INDEX "social_post_status_scheduledAt_idx" ON social_post USING btree (status, "scheduledAt");

CREATE INDEX "social_post_workspaceId_projectId_createdAt_id_idx" ON social_post USING btree ("workspaceId", "projectId", "createdAt", id);

CREATE INDEX "social_post_workspaceId_scheduledAt_idx" ON social_post USING btree ("workspaceId", "scheduledAt");

CREATE UNIQUE INDEX "social_post_publish_attempt_socialPostId_attempt_key" ON social_post_publish_attempt USING btree ("socialPostId", attempt);

CREATE INDEX "social_post_publish_attempt_socialPostId_startedAt_idx" ON social_post_publish_attempt USING btree ("socialPostId", "startedAt");

CREATE UNIQUE INDEX "social_post_thread_part_postId_position_key" ON social_post_thread_part USING btree ("postId", "position");

CREATE INDEX "soko_bot_archivedAt_idx" ON soko_bot USING btree ("archivedAt");

CREATE UNIQUE INDEX "soko_bot_avatarCode_key" ON soko_bot USING btree ("avatarCode");

CREATE INDEX "soko_bot_createdByUserId_idx" ON soko_bot USING btree ("createdByUserId");

CREATE UNIQUE INDEX "soko_bot_eveSessionId_key" ON soko_bot USING btree ("eveSessionId");

CREATE INDEX "soko_bot_lastPolledAt_idx" ON soko_bot USING btree ("lastPolledAt");

CREATE INDEX "soko_bot_projectId_idx" ON soko_bot USING btree ("projectId");

CREATE UNIQUE INDEX "soko_bot_sharedRoomId_key" ON soko_bot USING btree ("sharedRoomId");

CREATE INDEX "soko_bot_userId_workspaceId_idx" ON soko_bot USING btree ("userId", "workspaceId");

CREATE UNIQUE INDEX soko_bot_user_workspace_live_key ON soko_bot USING btree ("userId", "workspaceId") WHERE "deletedAt" IS NULL;

CREATE INDEX "soko_bot_workspaceId_idx" ON soko_bot USING btree ("workspaceId");

CREATE INDEX "soko_bot_account_question_sokoBotId_createdAt_idx" ON soko_bot_account_question USING btree ("sokoBotId", "createdAt" DESC);

CREATE UNIQUE INDEX "soko_bot_account_question_turnId_provider_key" ON soko_bot_account_question USING btree ("turnId", provider);

CREATE UNIQUE INDEX "soko_bot_admin_action_operationId_status_key" ON soko_bot_admin_action USING btree ("operationId", status);

CREATE INDEX "soko_bot_admin_action_operatorId_createdAt_idx" ON soko_bot_admin_action USING btree ("operatorId", "createdAt" DESC);

CREATE INDEX "soko_bot_admin_action_sokoBotId_createdAt_idx" ON soko_bot_admin_action USING btree ("sokoBotId", "createdAt" DESC);

CREATE INDEX "soko_bot_admin_action_traceId_createdAt_idx" ON soko_bot_admin_action USING btree ("traceId", "createdAt" DESC);

CREATE INDEX "soko_bot_authored_version_archivedAt_updatedAt_idx" ON soko_bot_authored_version USING btree ("archivedAt", "updatedAt");

CREATE UNIQUE INDEX soko_bot_authored_version_slug_key ON soko_bot_authored_version USING btree (slug);

CREATE UNIQUE INDEX "soko_bot_authority_spend_operationKey_key" ON soko_bot_authority_spend USING btree ("operationKey");

CREATE INDEX "soko_bot_authority_spend_sokoBotId_grantId_status_idx" ON soko_bot_authority_spend USING btree ("sokoBotId", "grantId", status);

CREATE UNIQUE INDEX "soko_bot_authority_spend_turnId_toolCallId_key" ON soko_bot_authority_spend USING btree ("turnId", "toolCallId");

CREATE INDEX soko_bot_context_snapshot_hash_idx ON soko_bot_context_snapshot USING btree (hash);

CREATE UNIQUE INDEX "soko_bot_context_snapshot_turnId_key" ON soko_bot_context_snapshot USING btree ("turnId");

CREATE UNIQUE INDEX soko_bot_delegation_id_network_key ON soko_bot_delegation USING btree (id, network);

CREATE INDEX "soko_bot_delegation_taskId_idx" ON soko_bot_delegation USING btree ("taskId");

CREATE UNIQUE INDEX "soko_bot_delegation_turnId_toolCallId_key" ON soko_bot_delegation USING btree ("turnId", "toolCallId");

CREATE INDEX "soko_bot_delivery_status_nextAttemptAt_idx" ON soko_bot_delivery USING btree (status, "nextAttemptAt");

CREATE UNIQUE INDEX "soko_bot_delivery_turnId_destinationKind_destinationId_purp_key" ON soko_bot_delivery USING btree ("turnId", "destinationKind", "destinationId", purpose);

CREATE UNIQUE INDEX "soko_bot_effect_outbox_receiptId_purpose_key" ON soko_bot_effect_outbox USING btree ("receiptId", purpose);

CREATE INDEX "soko_bot_effect_outbox_status_nextAttemptAt_idx" ON soko_bot_effect_outbox USING btree (status, "nextAttemptAt");

CREATE INDEX "soko_bot_event_turnId_createdAt_idx" ON soko_bot_event USING btree ("turnId", "createdAt");

CREATE UNIQUE INDEX "soko_bot_event_turnId_eveEventId_key" ON soko_bot_event USING btree ("turnId", "eveEventId");

CREATE UNIQUE INDEX "soko_bot_event_turnId_eveStartIndex_key" ON soko_bot_event USING btree ("turnId", "eveStartIndex");

CREATE UNIQUE INDEX "soko_bot_event_turnId_sequence_key" ON soko_bot_event USING btree ("turnId", sequence);

CREATE UNIQUE INDEX "soko_bot_event_inbox_botId_eventId_purpose_key" ON soko_bot_event_inbox USING btree ("botId", "eventId", purpose, COALESCE(network, 'mainnet'::text));

CREATE INDEX "soko_bot_event_inbox_turnId_entityId_idx" ON soko_bot_event_inbox USING btree ("turnId", "entityId");

CREATE INDEX "soko_bot_installed_skill_sokoBotId_idx" ON soko_bot_installed_skill USING btree ("sokoBotId");

CREATE UNIQUE INDEX "soko_bot_installed_skill_sokoBotId_name_key" ON soko_bot_installed_skill USING btree ("sokoBotId", name);

CREATE UNIQUE INDEX "soko_bot_integration_composioAccountId_key" ON soko_bot_integration USING btree ("composioAccountId");

CREATE UNIQUE INDEX "soko_bot_integration_pendingComposioAccountId_key" ON soko_bot_integration USING btree ("pendingComposioAccountId");

CREATE UNIQUE INDEX "soko_bot_integration_sokoBotId_provider_key" ON soko_bot_integration USING btree ("sokoBotId", provider);

CREATE INDEX soko_bot_integration_status_idx ON soko_bot_integration USING btree (status);

CREATE UNIQUE INDEX "soko_bot_intent_originatingTurnId_key" ON soko_bot_intent USING btree ("originatingTurnId");

CREATE INDEX "soko_bot_intent_sokoBotId_workspaceId_roomId_requesterId_st_idx" ON soko_bot_intent USING btree ("sokoBotId", "workspaceId", "roomId", "requesterId", state);

CREATE INDEX "soko_bot_intent_targetIds_idx" ON soko_bot_intent USING gin ("targetIds" jsonb_path_ops);

CREATE INDEX "soko_bot_intent_outcome_intentId_assessedAt_idx" ON soko_bot_intent_outcome USING btree ("intentId", "assessedAt" DESC);

CREATE UNIQUE INDEX "soko_bot_intent_outcome_intentId_intentRevision_evidenceRev_key" ON soko_bot_intent_outcome USING btree ("intentId", "intentRevision", "evidenceRevision");

CREATE INDEX "soko_bot_lab_run_sokoBotId_createdAt_idx" ON soko_bot_lab_run USING btree ("sokoBotId", "createdAt" DESC);

CREATE UNIQUE INDEX "soko_bot_lab_run_turnId_key" ON soko_bot_lab_run USING btree ("turnId");

CREATE INDEX "soko_bot_lab_run_versionId_createdAt_idx" ON soko_bot_lab_run USING btree ("versionId", "createdAt" DESC);

CREATE INDEX "soko_bot_legacy_message_sokoBotId_createdAt_idx" ON soko_bot_legacy_message USING btree ("sokoBotId", "createdAt");

CREATE INDEX "soko_bot_legacy_message_userId_createdAt_idx" ON soko_bot_legacy_message USING btree ("userId", "createdAt");

CREATE UNIQUE INDEX "soko_bot_mail_draft_sokoBotId_draftId_key" ON soko_bot_mail_draft USING btree ("sokoBotId", "draftId");

CREATE UNIQUE INDEX "soko_bot_mcp_server_sokoBotId_name_key" ON soko_bot_mcp_server USING btree ("sokoBotId", name);

CREATE INDEX "soko_bot_memory_revision_sokoBotId_createdAt_idx" ON soko_bot_memory_revision USING btree ("sokoBotId", "createdAt" DESC);

CREATE UNIQUE INDEX "soko_bot_memory_revision_sokoBotId_version_key" ON soko_bot_memory_revision USING btree ("sokoBotId", version);

CREATE INDEX "soko_bot_model_call_turnId_createdAt_idx" ON soko_bot_model_call USING btree ("turnId", "createdAt");

CREATE INDEX "soko_bot_model_evaluation_kind_createdAt_idx" ON soko_bot_model_evaluation USING btree (kind, "createdAt" DESC);

CREATE INDEX "soko_bot_nudge_pendingTurnId_idx" ON soko_bot_nudge USING btree ("pendingTurnId");

CREATE UNIQUE INDEX "soko_bot_nudge_sokoBotId_key_key" ON soko_bot_nudge USING btree ("sokoBotId", key);

CREATE INDEX "soko_bot_nudge_sokoBotId_state_expiresAt_idx" ON soko_bot_nudge USING btree ("sokoBotId", state, "expiresAt");

CREATE INDEX "soko_bot_nudge_sokoBotId_state_snoozedUntil_idx" ON soko_bot_nudge USING btree ("sokoBotId", state, "snoozedUntil");

CREATE INDEX "soko_bot_pending_decision_requestedByUserId_status_createdA_idx" ON soko_bot_pending_decision USING btree ("requestedByUserId", status, "createdAt" DESC);

CREATE INDEX "soko_bot_pending_decision_sokoBotId_status_idx" ON soko_bot_pending_decision USING btree ("sokoBotId", status);

CREATE INDEX "soko_bot_runtime_event_sessionId_startIndex_idx" ON soko_bot_runtime_event USING btree ("sessionId", "startIndex");

CREATE UNIQUE INDEX "soko_bot_runtime_event_turnId_startIndex_key" ON soko_bot_runtime_event USING btree ("turnId", "startIndex");

CREATE UNIQUE INDEX "soko_bot_secret_sokoBotId_name_key" ON soko_bot_secret USING btree ("sokoBotId", name);

CREATE UNIQUE INDEX "soko_bot_task_action_claim_taskId_triggeringEventId_actionK_key" ON soko_bot_task_action_claim USING btree ("taskId", "triggeringEventId", "actionKind");

CREATE UNIQUE INDEX "soko_bot_task_watch_sokoBotId_taskId_key" ON soko_bot_task_watch USING btree ("sokoBotId", "taskId");

CREATE INDEX "soko_bot_task_watch_taskId_idx" ON soko_bot_task_watch USING btree ("taskId");

CREATE UNIQUE INDEX "soko_bot_tool_call_operationKey_key" ON soko_bot_tool_call USING btree ("operationKey");

CREATE INDEX "soko_bot_tool_call_turnId_createdAt_idx" ON soko_bot_tool_call USING btree ("turnId", "createdAt");

CREATE UNIQUE INDEX "soko_bot_tool_call_turnId_toolCallId_key" ON soko_bot_tool_call USING btree ("turnId", "toolCallId");

CREATE UNIQUE INDEX "soko_bot_turn_chatMentionId_key" ON soko_bot_turn USING btree ("chatMentionId");

CREATE INDEX "soko_bot_turn_requestedByUserId_createdAt_idx" ON soko_bot_turn USING btree ("requestedByUserId", "createdAt" DESC);

CREATE UNIQUE INDEX "soko_bot_turn_sokoBotId_clientTurnId_key" ON soko_bot_turn USING btree ("sokoBotId", "clientTurnId");

CREATE UNIQUE INDEX "soko_bot_turn_sokoBotId_eveSessionId_eveTurnId_key" ON soko_bot_turn USING btree ("sokoBotId", "eveSessionId", "eveTurnId");

CREATE INDEX "soko_bot_turn_sokoBotId_parentTurnId_status_idx" ON soko_bot_turn USING btree ("sokoBotId", "parentTurnId", status);

CREATE INDEX "soko_bot_turn_sokoBotId_status_createdAt_idx" ON soko_bot_turn USING btree ("sokoBotId", status, "createdAt" DESC);

CREATE INDEX "soko_bot_turn_status_reconcilerHeartbeatAt_idx" ON soko_bot_turn USING btree (status, "reconcilerHeartbeatAt");

CREATE INDEX "soko_bot_watch_sokoBotId_status_idx" ON soko_bot_watch USING btree ("sokoBotId", status);

CREATE INDEX "soko_bot_watch_status_createdAt_idx" ON soko_bot_watch USING btree (status, "createdAt");

CREATE INDEX "subscription_referenceId_idx" ON subscription USING btree ("referenceId");

CREATE INDEX "subscription_stripeCustomerId_idx" ON subscription USING btree ("stripeCustomerId");

CREATE UNIQUE INDEX "subscription_stripeSubscriptionId_key" ON subscription USING btree ("stripeSubscriptionId");

CREATE UNIQUE INDEX sync_metadata_key_key ON sync_metadata USING btree (key);

CREATE INDEX "table_change_tableId_batchId_idx" ON table_change USING btree ("tableId", "batchId");

CREATE INDEX "table_change_tableId_createdAt_id_idx" ON table_change USING btree ("tableId", "createdAt", id);

CREATE INDEX "table_change_tableId_rowId_columnId_idx" ON table_change USING btree ("tableId", "rowId", "columnId");

CREATE INDEX "table_change_tableId_sequence_idx" ON table_change USING btree ("tableId", sequence);

CREATE INDEX "table_column_tableId_position_idx" ON table_column USING btree ("tableId", "position");

CREATE INDEX "table_operation_tableId_idx" ON table_operation USING btree ("tableId");

CREATE UNIQUE INDEX "table_operation_workspaceId_actorId_key_key" ON table_operation USING btree ("workspaceId", "actorId", key);

CREATE INDEX "table_row_tableId_archivedAt_position_id_idx" ON table_row USING btree ("tableId", "archivedAt", "position", id);

CREATE INDEX "table_task_scope_tableId_idx" ON table_task_scope USING btree ("tableId");

CREATE UNIQUE INDEX "table_task_scope_taskId_key" ON table_task_scope USING btree ("taskId");

CREATE INDEX "table_view_tableId_idx" ON table_view USING btree ("tableId");

CREATE INDEX "task_archivedAt_idx" ON task USING btree ("archivedAt");

CREATE INDEX "task_assigneeId_idx" ON task USING btree ("assigneeId");

CREATE INDEX "task_assigneeSokoBotId_idx" ON task USING btree ("assigneeSokoBotId");

CREATE INDEX "task_assigneeUserId_idx" ON task USING btree ("assigneeUserId");

CREATE INDEX "task_creatorCoworkerId_idx" ON task USING btree ("creatorCoworkerId");

CREATE INDEX "task_creatorSokoBotId_idx" ON task USING btree ("creatorSokoBotId");

CREATE INDEX "task_creatorUserId_idx" ON task USING btree ("creatorUserId");

CREATE INDEX "task_dueOn_idx" ON task USING btree ("dueOn");

CREATE INDEX "task_organizationId_idx" ON task USING btree ("organizationId");

CREATE INDEX "task_ownerId_idx" ON task USING btree ("ownerId");

CREATE INDEX "task_ownerId_organizationId_idx" ON task USING btree ("ownerId", "organizationId");

CREATE INDEX "task_parentTaskId_archivedAt_position_id_idx" ON task USING btree ("parentTaskId", "archivedAt", "position", id);

CREATE INDEX "task_pendingVendorGrantId_idx" ON task USING btree ("pendingVendorGrantId");

CREATE INDEX "task_projectId_idx" ON task USING btree ("projectId");

CREATE UNIQUE INDEX "task_projectId_number_key" ON task USING btree ("projectId", number);

CREATE INDEX "task_scheduleId_idx" ON task USING btree ("scheduleId");

CREATE INDEX "task_status_runAt_idx" ON task USING btree (status, "runAt");

CREATE INDEX task_tag_queue_idx ON task USING btree ("tagClassificationState", "tagClassificationAvailableAt");

CREATE INDEX "task_workspaceId_idx" ON task USING btree ("workspaceId");

CREATE INDEX "task_workspaceId_visibility_idx" ON task USING btree ("workspaceId", visibility);

CREATE INDEX "taskEvent_createdAt_idx" ON "taskEvent" USING btree ("createdAt");

CREATE UNIQUE INDEX "taskEvent_id_network_key" ON "taskEvent" USING btree (id, network);

CREATE INDEX "taskEvent_sokoBotId_idx" ON "taskEvent" USING btree ("sokoBotId");

CREATE INDEX "taskEvent_taskId_createdAt_idx" ON "taskEvent" USING btree ("taskId", "createdAt");

CREATE INDEX "task_due_date_change_createdAt_id_idx" ON task_due_date_change USING btree ("createdAt", id);

CREATE INDEX "task_due_date_change_taskId_idx" ON task_due_date_change USING btree ("taskId");

CREATE UNIQUE INDEX "task_event_mention_taskEventId_userId_key" ON task_event_mention USING btree ("taskEventId", "userId");

CREATE INDEX "task_event_mention_taskId_idx" ON task_event_mention USING btree ("taskId");

CREATE INDEX "task_event_mention_userId_answeredAt_taskId_idx" ON task_event_mention USING btree ("userId", "answeredAt", "taskId");

CREATE INDEX "task_file_status_origin_createdAt_idx" ON task_file USING btree (status, origin, "createdAt");

CREATE INDEX "task_file_taskId_createdAt_idx" ON task_file USING btree ("taskId", "createdAt");

CREATE UNIQUE INDEX "task_file_taskId_fileUrl_key" ON task_file USING btree ("taskId", "fileUrl");

CREATE UNIQUE INDEX "task_file_taskId_sourceUrl_key" ON task_file USING btree ("taskId", "sourceUrl");

CREATE INDEX "task_file_taskId_status_idx" ON task_file USING btree ("taskId", status);

CREATE INDEX "task_file_uploadedByCoworkerId_idx" ON task_file USING btree ("uploadedByCoworkerId");

CREATE INDEX "task_file_uploadedBySokoBotId_idx" ON task_file USING btree ("uploadedBySokoBotId");

CREATE INDEX "task_file_uploadedByUserId_idx" ON task_file USING btree ("uploadedByUserId");

CREATE UNIQUE INDEX "task_follower_taskId_userId_key" ON task_follower USING btree ("taskId", "userId");

CREATE INDEX "task_follower_userId_createdAt_idx" ON task_follower USING btree ("userId", "createdAt");

CREATE INDEX "task_identifier_alias_taskId_idx" ON task_identifier_alias USING btree ("taskId");

CREATE INDEX "task_link_fromTaskId_idx" ON task_link USING btree ("fromTaskId");

CREATE UNIQUE INDEX task_link_task_pair_key ON task_link USING btree (LEAST("fromTaskId", "toTaskId"), GREATEST("fromTaskId", "toTaskId"));

CREATE INDEX "task_link_toTaskId_idx" ON task_link USING btree ("toTaskId");

CREATE INDEX "task_link_type_createdAt_id_idx" ON task_link USING btree (type, "createdAt", id);

CREATE INDEX "task_moment_delivery_momentKey_idx" ON task_moment_delivery USING btree ("momentKey");

CREATE INDEX "task_moment_delivery_retryAt_idx" ON task_moment_delivery USING btree ("retryAt");

CREATE INDEX "task_moment_delivery_taskId_idx" ON task_moment_delivery USING btree ("taskId");

CREATE UNIQUE INDEX "task_moment_delivery_userId_momentKey_key" ON task_moment_delivery USING btree ("userId", "momentKey");

CREATE INDEX "task_participant_taskId_createdAt_idx" ON task_participant USING btree ("taskId", "createdAt");

CREATE UNIQUE INDEX "task_participant_taskId_userId_key" ON task_participant USING btree ("taskId", "userId");

CREATE INDEX "task_participant_userId_idx" ON task_participant USING btree ("userId");

CREATE INDEX "task_schedule_assigneeId_idx" ON task_schedule USING btree ("assigneeId");

CREATE INDEX "task_schedule_assigneeSokoBotId_idx" ON task_schedule USING btree ("assigneeSokoBotId");

CREATE INDEX "task_schedule_assigneeUserId_idx" ON task_schedule USING btree ("assigneeUserId");

CREATE INDEX "task_schedule_creatorCoworkerId_idx" ON task_schedule USING btree ("creatorCoworkerId");

CREATE INDEX "task_schedule_creatorSokoBotId_idx" ON task_schedule USING btree ("creatorSokoBotId");

CREATE INDEX "task_schedule_creatorUserId_idx" ON task_schedule USING btree ("creatorUserId");

CREATE INDEX "task_schedule_organizationId_idx" ON task_schedule USING btree ("organizationId");

CREATE INDEX "task_schedule_ownerId_idx" ON task_schedule USING btree ("ownerId");

CREATE INDEX "task_schedule_projectId_idx" ON task_schedule USING btree ("projectId");

CREATE INDEX "task_schedule_state_nextRunAt_idx" ON task_schedule USING btree (state, "nextRunAt");

CREATE INDEX "task_schedule_workspaceId_createdAt_id_idx" ON task_schedule USING btree ("workspaceId", "createdAt", id);

CREATE UNIQUE INDEX "task_schedule_create_operation_scheduleId_key" ON task_schedule_create_operation USING btree ("scheduleId");

CREATE INDEX "task_schedule_create_operation_workspaceId_createdAt_idx" ON task_schedule_create_operation USING btree ("workspaceId", "createdAt");

CREATE UNIQUE INDEX "task_schedule_create_operation_workspaceId_operationId_key" ON task_schedule_create_operation USING btree ("workspaceId", "operationId");

CREATE INDEX "task_schedule_run_actorCoworkerId_idx" ON task_schedule_run USING btree ("actorCoworkerId");

CREATE INDEX "task_schedule_run_actorUserId_idx" ON task_schedule_run USING btree ("actorUserId");

CREATE INDEX task_schedule_run_project_effective_id_idx ON task_schedule_run USING btree ("sourceProjectId", "effectiveScheduledAt", id);

CREATE UNIQUE INDEX "task_schedule_run_releasedTaskId_key" ON task_schedule_run USING btree ("releasedTaskId");

CREATE INDEX task_schedule_run_schedule_effective_id_idx ON task_schedule_run USING btree ("scheduleId", "effectiveScheduledAt", id);

CREATE UNIQUE INDEX task_schedule_run_schedule_epoch_original_key ON task_schedule_run USING btree ("scheduleId", "epochId", "originalScheduledAt");

CREATE INDEX "task_schedule_run_state_effectiveScheduledAt_id_idx" ON task_schedule_run USING btree (state, "effectiveScheduledAt", id);

CREATE INDEX task_schedule_run_workspace_effective_id_idx ON task_schedule_run USING btree ("sourceWorkspaceId", "effectiveScheduledAt", id);

CREATE UNIQUE INDEX "task_view_preference_userId_workspaceId_key" ON task_view_preference USING btree ("userId", "workspaceId");

CREATE INDEX "task_view_preference_workspaceId_idx" ON task_view_preference USING btree ("workspaceId");

CREATE INDEX "task_workspace_tag_labelId_taskId_idx" ON task_workspace_tag USING btree ("labelId", "taskId");

CREATE INDEX "task_workspace_tag_decision_labelId_taskId_idx" ON task_workspace_tag_decision USING btree ("labelId", "taskId");

CREATE INDEX "team_standup_enabled_nextRunAt_idx" ON team_standup USING btree (enabled, "nextRunAt");

CREATE INDEX "team_standup_enabled_weekInReviewNextRunAt_idx" ON team_standup USING btree (enabled, "weekInReviewNextRunAt");

CREATE UNIQUE INDEX "team_standup_organizationId_key" ON team_standup USING btree ("organizationId");

CREATE UNIQUE INDEX "team_standup_run_standupId_kind_scheduledFor_key" ON team_standup_run USING btree ("standupId", kind, "scheduledFor");

CREATE UNIQUE INDEX "tracked_competitor_projectId_nameKey_key" ON tracked_competitor USING btree ("projectId", "nameKey");

CREATE INDEX "tracked_competitor_projectId_removedAt_idx" ON tracked_competitor USING btree ("projectId", "removedAt");

CREATE UNIQUE INDEX "trend_account_platform_canonicalHandle_key" ON trend_account USING btree (platform, "canonicalHandle");

CREATE INDEX "trend_account_status_nextPollAt_idx" ON trend_account USING btree (status, "nextPollAt");

CREATE INDEX "trend_account_niche_gtmModel_nicheKey_idx" ON trend_account_niche USING btree ("gtmModel", "nicheKey");

CREATE UNIQUE INDEX "trend_account_niche_trendAccountId_gtmModel_nicheKey_key" ON trend_account_niche USING btree ("trendAccountId", "gtmModel", "nicheKey");

CREATE INDEX "trend_pattern_hookType_formatArchetype_idx" ON trend_pattern USING btree ("hookType", "formatArchetype");

CREATE INDEX "trend_pattern_platform_isNonRepeatableNoise_createdAt_idx" ON trend_pattern USING btree (platform, "isNonRepeatableNoise", "createdAt");

CREATE UNIQUE INDEX "trend_pattern_trendPostId_key" ON trend_pattern USING btree ("trendPostId");

CREATE INDEX "trend_post_platform_isBreakout_publishedAt_idx" ON trend_post USING btree (platform, "isBreakout", "publishedAt");

CREATE UNIQUE INDEX "trend_post_trendAccountId_externalPostId_key" ON trend_post USING btree ("trendAccountId", "externalPostId");

CREATE INDEX "trend_post_trendAccountId_publishedAt_idx" ON trend_post USING btree ("trendAccountId", "publishedAt");

CREATE UNIQUE INDEX user_email_key ON "user" USING btree (email);

CREATE UNIQUE INDEX "user_stripeCustomerId_key" ON "user" USING btree ("stripeCustomerId");

CREATE INDEX "utmAttribution_capturedAt_idx" ON "utmAttribution" USING btree ("capturedAt");

CREATE INDEX "utmAttribution_convertedAt_idx" ON "utmAttribution" USING btree ("convertedAt");

CREATE UNIQUE INDEX "utmAttribution_userId_key" ON "utmAttribution" USING btree ("userId");

CREATE INDEX "utmAttribution_utmSource_utmMedium_utmCampaign_idx" ON "utmAttribution" USING btree ("utmSource", "utmMedium", "utmCampaign");

CREATE UNIQUE INDEX "vendor_createdByUserId_key" ON vendor USING btree ("createdByUserId");

CREATE UNIQUE INDEX vendor_slug_key ON vendor USING btree (slug);

CREATE UNIQUE INDEX "vendor_grant_vendorId_workspaceId_key" ON vendor_grant USING btree ("vendorId", "workspaceId");

CREATE INDEX "vendor_grant_workspaceId_status_idx" ON vendor_grant USING btree ("workspaceId", status);

CREATE INDEX "vendor_member_userId_idx" ON vendor_member USING btree ("userId");

CREATE INDEX "vendor_member_vendorId_role_idx" ON vendor_member USING btree ("vendorId", role);

CREATE UNIQUE INDEX "vendor_member_vendorId_userId_key" ON vendor_member USING btree ("vendorId", "userId");

CREATE INDEX vendor_member_invite_email_status_idx ON vendor_member_invite USING btree (email, status);

CREATE INDEX "vendor_member_invite_invitedById_createdAt_idx" ON vendor_member_invite USING btree ("invitedById", "createdAt");

CREATE UNIQUE INDEX "vendor_member_invite_vendorId_email_pending_key" ON vendor_member_invite USING btree ("vendorId", email) WHERE status = 'PENDING'::"VendorMemberInviteStatus";

CREATE INDEX "vendor_member_invite_vendorId_status_idx" ON vendor_member_invite USING btree ("vendorId", status);

CREATE UNIQUE INDEX "workspace_organizationId_key" ON workspace USING btree ("organizationId");

CREATE UNIQUE INDEX "workspace_userId_key" ON workspace USING btree ("userId");

CREATE INDEX "workspace_ad_data_consent_decidedByUserId_idx" ON workspace_ad_data_consent USING btree ("decidedByUserId");

CREATE INDEX "workspace_label_mergedIntoId_idx" ON workspace_label USING btree ("mergedIntoId");

CREATE UNIQUE INDEX workspace_label_name_key ON workspace_label USING btree ("workspaceId", kind, "normalizedName");

CREATE INDEX "workspace_label_workspaceId_kind_archivedAt_idx" ON workspace_label USING btree ("workspaceId", kind, "archivedAt");

ALTER TABLE "account" ADD CONSTRAINT "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_eval" ADD CONSTRAINT "ad_eval_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES project_image_asset(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_eval" ADD CONSTRAINT "ad_eval_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_eval_daily_budget" ADD CONSTRAINT "ad_eval_daily_budget_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_event" ADD CONSTRAINT "ad_event_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES project_image_asset(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_event" ADD CONSTRAINT "ad_event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_event" ADD CONSTRAINT "ad_event_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_feedback" ADD CONSTRAINT "ad_feedback_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES project_image_asset(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_feedback" ADD CONSTRAINT "ad_feedback_otherAssetId_fkey" FOREIGN KEY ("otherAssetId") REFERENCES project_image_asset(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_feedback" ADD CONSTRAINT "ad_feedback_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_feedback" ADD CONSTRAINT "ad_feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "ad_feedback" ADD CONSTRAINT "ad_feedback_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "badge_campaign" ADD CONSTRAINT "badge_campaign_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "badge_campaign_seen" ADD CONSTRAINT "badge_campaign_seen_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES badge_campaign(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "badge_campaign_seen" ADD CONSTRAINT "badge_campaign_seen_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "brand_brain" ADD CONSTRAINT "brand_brain_confirmedByUserId_fkey" FOREIGN KEY ("confirmedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "brand_brain" ADD CONSTRAINT "brand_brain_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "calendar_event" ADD CONSTRAINT "calendar_event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "calendar_event" ADD CONSTRAINT "calendar_event_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_catch_up_summary" ADD CONSTRAINT "chat_catch_up_summary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_message_signal" ADD CONSTRAINT "chat_message_signal_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_message_signal" ADD CONSTRAINT "chat_message_signal_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_message_signal_correction" ADD CONSTRAINT "chat_message_signal_correction_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES chat_message_signal(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_message_signal_correction" ADD CONSTRAINT "chat_message_signal_correction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room" ADD CONSTRAINT "chat_room_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "chat_room" ADD CONSTRAINT "chat_room_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_coworker_member" ADD CONSTRAINT "chat_room_coworker_member_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_coworker_member" ADD CONSTRAINT "chat_room_coworker_member_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_guest_invitation" ADD CONSTRAINT "chat_room_guest_invitation_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "chat_room_guest_invitation" ADD CONSTRAINT "chat_room_guest_invitation_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_guest_invitation" ADD CONSTRAINT "chat_room_guest_invitation_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_guest_invite_link" ADD CONSTRAINT "chat_room_guest_invite_link_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_guest_invite_link" ADD CONSTRAINT "chat_room_guest_invite_link_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_mention" ADD CONSTRAINT "chat_room_mention_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_mention" ADD CONSTRAINT "chat_room_mention_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_mention" ADD CONSTRAINT "chat_room_mention_responseMessageId_fkey" FOREIGN KEY ("responseMessageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "chat_room_mention" ADD CONSTRAINT "chat_room_mention_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_message" ADD CONSTRAINT "chat_room_message_parentMessageId_fkey" FOREIGN KEY ("parentMessageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_message" ADD CONSTRAINT "chat_room_message_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_message" ADD CONSTRAINT "chat_room_message_senderCoworkerId_fkey" FOREIGN KEY ("senderCoworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "chat_room_message" ADD CONSTRAINT "chat_room_message_senderSokoBotId_fkey" FOREIGN KEY ("senderSokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "chat_room_message" ADD CONSTRAINT "chat_room_message_senderUserId_fkey" FOREIGN KEY ("senderUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "chat_room_message_skill" ADD CONSTRAINT "chat_room_message_skill_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_pinned_message" ADD CONSTRAINT "chat_room_pinned_message_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_pinned_message" ADD CONSTRAINT "chat_room_pinned_message_pinnedByUserId_fkey" FOREIGN KEY ("pinnedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "chat_room_pinned_message" ADD CONSTRAINT "chat_room_pinned_message_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_reaction" ADD CONSTRAINT "chat_room_reaction_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_reaction" ADD CONSTRAINT "chat_room_reaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_read_state" ADD CONSTRAINT "chat_room_read_state_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_read_state" ADD CONSTRAINT "chat_room_read_state_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_saved_message" ADD CONSTRAINT "chat_room_saved_message_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_saved_message" ADD CONSTRAINT "chat_room_saved_message_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_soko_bot_member" ADD CONSTRAINT "chat_room_soko_bot_member_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_soko_bot_member" ADD CONSTRAINT "chat_room_soko_bot_member_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_thread_read_state" ADD CONSTRAINT "chat_room_thread_read_state_parentMessageId_fkey" FOREIGN KEY ("parentMessageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_thread_read_state" ADD CONSTRAINT "chat_room_thread_read_state_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_user_member" ADD CONSTRAINT "chat_room_user_member_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_user_member" ADD CONSTRAINT "chat_room_user_member_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_user_mention" ADD CONSTRAINT "chat_room_user_mention_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "chat_room_user_mention" ADD CONSTRAINT "chat_room_user_mention_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "cmo_picture_pick" ADD CONSTRAINT "cmo_picture_pick_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "cmo_upgrade_seen" ADD CONSTRAINT "cmo_upgrade_seen_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "cmo_upgrade_seen" ADD CONSTRAINT "cmo_upgrade_seen_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "company_compensation" ADD CONSTRAINT "company_compensation_personId_fkey" FOREIGN KEY ("personId") REFERENCES company_people(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "company_leave" ADD CONSTRAINT "company_leave_personId_fkey" FOREIGN KEY ("personId") REFERENCES company_people(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "company_leave" ADD CONSTRAINT "company_leave_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "company_people" ADD CONSTRAINT "company_people_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES company_people(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "company_people" ADD CONSTRAINT "company_people_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "company_people" ADD CONSTRAINT "company_people_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "company_profile" ADD CONSTRAINT "company_profile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "company_round" ADD CONSTRAINT "company_round_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "competitor_check" ADD CONSTRAINT "competitor_check_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "competitor_feed" ADD CONSTRAINT "competitor_feed_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "competitor_page_snapshot" ADD CONSTRAINT "competitor_page_snapshot_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES tracked_competitor(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "competitor_signal" ADD CONSTRAINT "competitor_signal_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES tracked_competitor(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "competitor_signal" ADD CONSTRAINT "competitor_signal_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact" ADD CONSTRAINT "contact_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "contact" ADD CONSTRAINT "contact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "contact" ADD CONSTRAINT "contact_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_activity" ADD CONSTRAINT "contact_activity_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_capture_state" ADD CONSTRAINT "contact_capture_state_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES soko_bot_integration(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_channel" ADD CONSTRAINT "contact_channel_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_company" ADD CONSTRAINT "contact_company_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_company_list" ADD CONSTRAINT "contact_company_list_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_company_list_member" ADD CONSTRAINT "contact_company_list_member_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES contact_company(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_company_list_member" ADD CONSTRAINT "contact_company_list_member_listId_fkey" FOREIGN KEY ("listId") REFERENCES contact_company_list(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_interaction" ADD CONSTRAINT "contact_interaction_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_interaction" ADD CONSTRAINT "contact_interaction_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "contact_interaction" ADD CONSTRAINT "contact_interaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "contact_linkedin_connection" ADD CONSTRAINT "contact_linkedin_connection_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_linkedin_connection" ADD CONSTRAINT "contact_linkedin_connection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_list" ADD CONSTRAINT "contact_list_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_list_member" ADD CONSTRAINT "contact_list_member_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_list_member" ADD CONSTRAINT "contact_list_member_listId_fkey" FOREIGN KEY ("listId") REFERENCES contact_list(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_not_duplicate" ADD CONSTRAINT "contact_not_duplicate_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_not_duplicate" ADD CONSTRAINT "contact_not_duplicate_otherContactId_fkey" FOREIGN KEY ("otherContactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_people_search" ADD CONSTRAINT "contact_people_search_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "contact_people_search" ADD CONSTRAINT "contact_people_search_listId_fkey" FOREIGN KEY ("listId") REFERENCES contact_list(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "contact_score" ADD CONSTRAINT "contact_score_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_score" ADD CONSTRAINT "contact_score_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_search" ADD CONSTRAINT "contact_search_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_suggestion" ADD CONSTRAINT "contact_suggestion_listId_fkey" FOREIGN KEY ("listId") REFERENCES contact_list(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_suggestion" ADD CONSTRAINT "contact_suggestion_searchId_fkey" FOREIGN KEY ("searchId") REFERENCES contact_people_search(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_x_follow" ADD CONSTRAINT "contact_x_follow_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "contact_x_follow" ADD CONSTRAINT "contact_x_follow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker" ADD CONSTRAINT "coworker_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker" ADD CONSTRAINT "coworker_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES vendor(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "coworker_api_key" ADD CONSTRAINT "coworker_api_key_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker_api_key" ADD CONSTRAINT "coworker_api_key_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker_assignment" ADD CONSTRAINT "coworker_assignment_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker_assignment" ADD CONSTRAINT "coworker_assignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker_workspace_access" ADD CONSTRAINT "coworker_workspace_access_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "coworker_workspace_access" ADD CONSTRAINT "coworker_workspace_access_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "coworker_workspace_access" ADD CONSTRAINT "coworker_workspace_access_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "coworker_workspace_access" ADD CONSTRAINT "coworker_workspace_access_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "cuso_email_ask_opt_in" ADD CONSTRAINT "cuso_email_ask_opt_in_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "cuso_email_ask_opt_in" ADD CONSTRAINT "cuso_email_ask_opt_in_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "cuso_email_thread" ADD CONSTRAINT "cuso_email_thread_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "cuso_email_thread" ADD CONSTRAINT "cuso_email_thread_rootChatMessageId_fkey" FOREIGN KEY ("rootChatMessageId") REFERENCES chat_room_message(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "cuso_email_thread" ADD CONSTRAINT "cuso_email_thread_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "cuso_email_thread" ADD CONSTRAINT "cuso_email_thread_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "data_room" ADD CONSTRAINT "data_room_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "data_room_colleague" ADD CONSTRAINT "data_room_colleague_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES data_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "data_room_colleague" ADD CONSTRAINT "data_room_colleague_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "data_room_entry" ADD CONSTRAINT "data_room_entry_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES data_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "data_room_event" ADD CONSTRAINT "data_room_event_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES data_room_member(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "data_room_event" ADD CONSTRAINT "data_room_event_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES data_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "data_room_member" ADD CONSTRAINT "data_room_member_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES data_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "data_room_question" ADD CONSTRAINT "data_room_question_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES data_room_member(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "data_room_question" ADD CONSTRAINT "data_room_question_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES data_room(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "data_table" ADD CONSTRAINT "data_table_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "data_table" ADD CONSTRAINT "data_table_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "drive_google_sheet" ADD CONSTRAINT "drive_google_sheet_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES file_resource(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "drive_share" ADD CONSTRAINT "drive_share_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES file_resource(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "drive_share" ADD CONSTRAINT "drive_share_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "enterprise_contract" ADD CONSTRAINT "enterprise_contract_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "enterprise_contract_period" ADD CONSTRAINT "enterprise_contract_period_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES enterprise_contract(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "eval_result" ADD CONSTRAINT "eval_result_runId_fkey" FOREIGN KEY ("runId") REFERENCES eval_run(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_authorization_admission" ADD CONSTRAINT "file_authorization_admission_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_chunk" ADD CONSTRAINT "file_chunk_evidenceScopeId_fkey" FOREIGN KEY ("evidenceScopeId") REFERENCES file_evidence_scope(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_chunk" ADD CONSTRAINT "file_chunk_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES file_version(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_collection" ADD CONSTRAINT "file_collection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_evidence_scope" ADD CONSTRAINT "file_evidence_scope_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_field_override" ADD CONSTRAINT "file_field_override_evidenceScopeId_fkey" FOREIGN KEY ("evidenceScopeId") REFERENCES file_evidence_scope(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_field_override" ADD CONSTRAINT "file_field_override_labelId_fkey" FOREIGN KEY ("labelId") REFERENCES workspace_label(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_field_override" ADD CONSTRAINT "file_field_override_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES file_resource(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_index_artifact" ADD CONSTRAINT "file_index_artifact_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES file_index_job(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_index_job" ADD CONSTRAINT "file_index_job_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES file_resource(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_label" ADD CONSTRAINT "file_label_evidenceScopeId_fkey" FOREIGN KEY ("evidenceScopeId") REFERENCES file_evidence_scope(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_label" ADD CONSTRAINT "file_label_labelId_fkey" FOREIGN KEY ("labelId") REFERENCES workspace_label(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_label" ADD CONSTRAINT "file_label_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES file_resource(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_lineage" ADD CONSTRAINT "file_lineage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_project_link" ADD CONSTRAINT "file_project_link_evidenceScopeId_fkey" FOREIGN KEY ("evidenceScopeId") REFERENCES file_evidence_scope(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_project_link" ADD CONSTRAINT "file_project_link_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_project_link" ADD CONSTRAINT "file_project_link_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES file_resource(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_resource" ADD CONSTRAINT "file_resource_lineageId_fkey" FOREIGN KEY ("lineageId") REFERENCES file_lineage(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "file_resource" ADD CONSTRAINT "file_resource_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_result_window" ADD CONSTRAINT "file_result_window_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "file_version" ADD CONSTRAINT "file_version_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES file_resource(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "fundraising_portfolio_company" ADD CONSTRAINT "fundraising_portfolio_company_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "fundraising_portfolio_company" ADD CONSTRAINT "fundraising_portfolio_company_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "fundraising_prospect" ADD CONSTRAINT "fundraising_prospect_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "fundraising_prospect" ADD CONSTRAINT "fundraising_prospect_introViaContactId_fkey" FOREIGN KEY ("introViaContactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "fundraising_prospect" ADD CONSTRAINT "fundraising_prospect_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "hermesMessage" ADD CONSTRAINT "hermesMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "hermesPendingConnection" ADD CONSTRAINT "hermesPendingConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "jobShare" ADD CONSTRAINT "jobShare_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "jobShare" ADD CONSTRAINT "jobShare_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "marketing_strategy" ADD CONSTRAINT "marketing_strategy_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "marketing_strategy" ADD CONSTRAINT "marketing_strategy_authorSokoBotId_fkey" FOREIGN KEY ("authorSokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "marketing_strategy" ADD CONSTRAINT "marketing_strategy_authorTurnId_fkey" FOREIGN KEY ("authorTurnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "marketing_strategy" ADD CONSTRAINT "marketing_strategy_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "marketing_strategy" ADD CONSTRAINT "marketing_strategy_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "marketing_strategy_file" ADD CONSTRAINT "marketing_strategy_file_fileResourceId_fkey" FOREIGN KEY ("fileResourceId") REFERENCES file_resource(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "marketing_strategy_file" ADD CONSTRAINT "marketing_strategy_file_marketingStrategyId_fkey" FOREIGN KEY ("marketingStrategyId") REFERENCES marketing_strategy(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "member" ADD CONSTRAINT "member_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "member" ADD CONSTRAINT "member_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_contactListId_fkey" FOREIGN KEY ("contactListId") REFERENCES contact_list(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "newsletter_event" ADD CONSTRAINT "newsletter_event_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES newsletter_issue(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "newsletter_event" ADD CONSTRAINT "newsletter_event_newsletterId_fkey" FOREIGN KEY ("newsletterId") REFERENCES newsletter(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "newsletter_event" ADD CONSTRAINT "newsletter_event_sendId_fkey" FOREIGN KEY ("sendId") REFERENCES newsletter_send(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "newsletter_event" ADD CONSTRAINT "newsletter_event_subscriberId_fkey" FOREIGN KEY ("subscriberId") REFERENCES newsletter_subscriber(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "newsletter_issue" ADD CONSTRAINT "newsletter_issue_newsletterId_fkey" FOREIGN KEY ("newsletterId") REFERENCES newsletter(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "newsletter_issue" ADD CONSTRAINT "newsletter_issue_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "newsletter_issue" ADD CONSTRAINT "newsletter_issue_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "newsletter_issue" ADD CONSTRAINT "newsletter_issue_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "newsletter_send" ADD CONSTRAINT "newsletter_send_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES newsletter_issue(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "newsletter_send" ADD CONSTRAINT "newsletter_send_sendingDomainId_fkey" FOREIGN KEY ("sendingDomainId") REFERENCES newsletter_sending_domain(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "newsletter_send" ADD CONSTRAINT "newsletter_send_subscriberId_fkey" FOREIGN KEY ("subscriberId") REFERENCES newsletter_subscriber(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "newsletter_sending_domain" ADD CONSTRAINT "newsletter_sending_domain_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "newsletter_subscriber" ADD CONSTRAINT "newsletter_subscriber_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES contact(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "newsletter_subscriber" ADD CONSTRAINT "newsletter_subscriber_newsletterId_fkey" FOREIGN KEY ("newsletterId") REFERENCES newsletter(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "noticeAcknowledgment" ADD CONSTRAINT "noticeAcknowledgment_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES notice(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "noticeAcknowledgment" ADD CONSTRAINT "noticeAcknowledgment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "notification" ADD CONSTRAINT "notification_organization_member_fkey" FOREIGN KEY ("userId", "organizationId") REFERENCES member("userId", "organizationId") ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "notification" ADD CONSTRAINT "notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "notification" ADD CONSTRAINT "notification_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "notification_preference" ADD CONSTRAINT "notification_preference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "oauthClient"("clientId") ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_refreshId_fkey" FOREIGN KEY ("refreshId") REFERENCES "oauthRefreshToken"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES session(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "oauthClient" ADD CONSTRAINT "oauthClient_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "oauthClientResource" ADD CONSTRAINT "oauthClientResource_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "oauthClient"("clientId") ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "oauthClientResource" ADD CONSTRAINT "oauthClientResource_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "oauthResource"(identifier) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "oauthConsent" ADD CONSTRAINT "oauthConsent_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "oauthClient"("clientId") ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "oauthConsent" ADD CONSTRAINT "oauthConsent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "oauthClient"("clientId") ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES session(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "omi_daily_summary" ADD CONSTRAINT "omi_daily_summary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "omi_snippet" ADD CONSTRAINT "omi_snippet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "organizationInviteLink" ADD CONSTRAINT "organizationInviteLink_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "organizationInviteLink" ADD CONSTRAINT "organizationInviteLink_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "passkey" ADD CONSTRAINT "passkey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "polar_subscription" ADD CONSTRAINT "polar_subscription_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "polar_subscription" ADD CONSTRAINT "polar_subscription_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project" ADD CONSTRAINT "project_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_ad_account" ADD CONSTRAINT "project_ad_account_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES project_ad_connection(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_ad_account" ADD CONSTRAINT "project_ad_account_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_ad_connection" ADD CONSTRAINT "project_ad_connection_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_ad_market_ads_job" ADD CONSTRAINT "project_ad_market_ads_job_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_ad_market_profile" ADD CONSTRAINT "project_ad_market_profile_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_ad_market_snapshot" ADD CONSTRAINT "project_ad_market_snapshot_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_close_operation" ADD CONSTRAINT "project_close_operation_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "project_close_operation" ADD CONSTRAINT "project_close_operation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_event" ADD CONSTRAINT "project_event_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "project_event" ADD CONSTRAINT "project_event_closeOperationId_fkey" FOREIGN KEY ("closeOperationId") REFERENCES project_close_operation(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "project_event" ADD CONSTRAINT "project_event_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_hide" ADD CONSTRAINT "project_hide_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_hide" ADD CONSTRAINT "project_hide_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_identifier_alias" ADD CONSTRAINT "project_identifier_alias_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_identifier_alias" ADD CONSTRAINT "project_identifier_alias_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_asset" ADD CONSTRAINT "project_image_asset_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES project_image_job(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_asset" ADD CONSTRAINT "project_image_asset_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES project_image_asset(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "project_image_asset" ADD CONSTRAINT "project_image_asset_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_asset" ADD CONSTRAINT "project_image_asset_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_headline" ADD CONSTRAINT "project_image_headline_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES project_image_asset(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_job" ADD CONSTRAINT "project_image_job_batchSlotId_fkey" FOREIGN KEY ("batchSlotId") REFERENCES project_image_job(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "project_image_job" ADD CONSTRAINT "project_image_job_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_job" ADD CONSTRAINT "project_image_job_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_job" ADD CONSTRAINT "project_image_job_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES project_image_session(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "project_image_job" ADD CONSTRAINT "project_image_job_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_prompt_snapshot" ADD CONSTRAINT "project_image_prompt_snapshot_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES project_image_job(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_review" ADD CONSTRAINT "project_image_review_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES project_image_asset(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_review" ADD CONSTRAINT "project_image_review_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_session" ADD CONSTRAINT "project_image_session_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_session" ADD CONSTRAINT "project_image_session_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_image_session" ADD CONSTRAINT "project_image_session_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_action_task" ADD CONSTRAINT "project_seo_action_task_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES seo_audit(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_action_task" ADD CONSTRAINT "project_seo_action_task_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_analysis" ADD CONSTRAINT "project_seo_analysis_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES seo_audit(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_analysis" ADD CONSTRAINT "project_seo_analysis_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_audit_action_status" ADD CONSTRAINT "project_seo_audit_action_status_observationId_fkey" FOREIGN KEY ("observationId") REFERENCES project_seo_observation(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_competitor" ADD CONSTRAINT "project_seo_competitor_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES seo_audit(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_competitor" ADD CONSTRAINT "project_seo_competitor_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_derivation" ADD CONSTRAINT "project_seo_derivation_observationId_fkey" FOREIGN KEY ("observationId") REFERENCES project_seo_observation(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_impact_verdict" ADD CONSTRAINT "project_seo_impact_verdict_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_impact_verdict" ADD CONSTRAINT "project_seo_impact_verdict_suggestionId_fkey" FOREIGN KEY ("suggestionId") REFERENCES project_seo_suggestion(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_keyword" ADD CONSTRAINT "project_seo_keyword_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES seo_audit(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_keyword" ADD CONSTRAINT "project_seo_keyword_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_observation" ADD CONSTRAINT "project_seo_observation_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES seo_audit(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_observation" ADD CONSTRAINT "project_seo_observation_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_observation" ADD CONSTRAINT "project_seo_observation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_page" ADD CONSTRAINT "project_seo_page_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES seo_audit(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_page" ADD CONSTRAINT "project_seo_page_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_rank_point" ADD CONSTRAINT "project_seo_rank_point_observationId_fkey" FOREIGN KEY ("observationId") REFERENCES project_seo_observation(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_research" ADD CONSTRAINT "project_seo_research_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_scope" ADD CONSTRAINT "project_seo_scope_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES seo_audit(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_scope" ADD CONSTRAINT "project_seo_scope_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_seo_suggestion" ADD CONSTRAINT "project_seo_suggestion_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_social_connection" ADD CONSTRAINT "project_social_connection_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_social_connection_audit" ADD CONSTRAINT "project_social_connection_audit_projectSocialConnectionId_fkey" FOREIGN KEY ("projectSocialConnectionId") REFERENCES project_social_connection(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_social_connection_intent" ADD CONSTRAINT "project_social_connection_intent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_social_connection_intent" ADD CONSTRAINT "project_social_connection_intent_socialConnectionId_fkey" FOREIGN KEY ("socialConnectionId") REFERENCES project_social_connection(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "project_social_queue_slot" ADD CONSTRAINT "project_social_queue_slot_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_star" ADD CONSTRAINT "project_star_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_star" ADD CONSTRAINT "project_star_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_studio_product_catalog" ADD CONSTRAINT "project_studio_product_catalog_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_trend_source" ADD CONSTRAINT "project_trend_source_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "project_trend_source" ADD CONSTRAINT "project_trend_source_trackedCompetitorId_fkey" FOREIGN KEY ("trackedCompetitorId") REFERENCES tracked_competitor(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "project_trend_source" ADD CONSTRAINT "project_trend_source_trendAccountId_fkey" FOREIGN KEY ("trendAccountId") REFERENCES trend_account(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "push_device_consent" ADD CONSTRAINT "push_device_consent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "push_device_registration" ADD CONSTRAINT "push_device_registration_consentId_fkey" FOREIGN KEY ("consentId") REFERENCES push_device_consent(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "seo_audit" ADD CONSTRAINT "seo_audit_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "seo_audit" ADD CONSTRAINT "seo_audit_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "seo_audit_chat_turn" ADD CONSTRAINT "seo_audit_chat_turn_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES seo_audit(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "seo_audit_chat_turn" ADD CONSTRAINT "seo_audit_chat_turn_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "seo_connection" ADD CONSTRAINT "seo_connection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "seo_connection_intent" ADD CONSTRAINT "seo_connection_intent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "session" ADD CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "sign_up_context" ADD CONSTRAINT "sign_up_context_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "social_account_post" ADD CONSTRAINT "social_account_post_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES project_social_connection(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "social_comment" ADD CONSTRAINT "social_comment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "social_comment" ADD CONSTRAINT "social_comment_socialPostId_fkey" FOREIGN KEY ("socialPostId") REFERENCES social_post(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "social_performance_snapshot" ADD CONSTRAINT "social_performance_snapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES project_social_connection(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_creatorCoworkerId_fkey" FOREIGN KEY ("creatorCoworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_creatorSokoBotId_fkey" FOREIGN KEY ("creatorSokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_marketingStrategyId_fkey" FOREIGN KEY ("marketingStrategyId") REFERENCES marketing_strategy(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_quotedPostId_fkey" FOREIGN KEY ("quotedPostId") REFERENCES social_post(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_scheduledByCoworkerId_fkey" FOREIGN KEY ("scheduledByCoworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_scheduledByUserId_fkey" FOREIGN KEY ("scheduledByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_socialConnectionId_fkey" FOREIGN KEY ("socialConnectionId") REFERENCES project_social_connection(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "social_post" ADD CONSTRAINT "social_post_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "social_post_publish_attempt" ADD CONSTRAINT "social_post_publish_attempt_socialPostId_fkey" FOREIGN KEY ("socialPostId") REFERENCES social_post(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "social_post_thread_part" ADD CONSTRAINT "social_post_thread_part_postId_fkey" FOREIGN KEY ("postId") REFERENCES social_post(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot" ADD CONSTRAINT "soko_bot_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot" ADD CONSTRAINT "soko_bot_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot" ADD CONSTRAINT "soko_bot_sharedRoomId_fkey" FOREIGN KEY ("sharedRoomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot" ADD CONSTRAINT "soko_bot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot" ADD CONSTRAINT "soko_bot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_account_question" ADD CONSTRAINT "soko_bot_account_question_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_account_question" ADD CONSTRAINT "soko_bot_account_question_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_authored_version" ADD CONSTRAINT "soko_bot_authored_version_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_authority_spend" ADD CONSTRAINT "soko_bot_authority_spend_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_authority_spend" ADD CONSTRAINT "soko_bot_authority_spend_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_authority_spend" ADD CONSTRAINT "soko_bot_authority_spend_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_context_snapshot" ADD CONSTRAINT "soko_bot_context_snapshot_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_delegation" ADD CONSTRAINT "soko_bot_delegation_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_delegation" ADD CONSTRAINT "soko_bot_delegation_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_delivery" ADD CONSTRAINT "soko_bot_delivery_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_effect_outbox" ADD CONSTRAINT "soko_bot_effect_outbox_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES soko_bot_tool_call(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_event" ADD CONSTRAINT "soko_bot_event_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_event_inbox" ADD CONSTRAINT "soko_bot_event_inbox_botId_fkey" FOREIGN KEY ("botId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_event_inbox" ADD CONSTRAINT "soko_bot_event_inbox_designatedHandlerBotId_fkey" FOREIGN KEY ("designatedHandlerBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_event_inbox" ADD CONSTRAINT "soko_bot_event_inbox_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_installed_skill" ADD CONSTRAINT "soko_bot_installed_skill_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_integration" ADD CONSTRAINT "soko_bot_integration_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_intent" ADD CONSTRAINT "soko_bot_intent_originatingTurnId_fkey" FOREIGN KEY ("originatingTurnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_intent_outcome" ADD CONSTRAINT "soko_bot_intent_outcome_intentId_fkey" FOREIGN KEY ("intentId") REFERENCES soko_bot_intent(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_lab_run" ADD CONSTRAINT "soko_bot_lab_run_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_lab_run" ADD CONSTRAINT "soko_bot_lab_run_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_legacy_message" ADD CONSTRAINT "soko_bot_legacy_message_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_legacy_message" ADD CONSTRAINT "soko_bot_legacy_message_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_mail_draft" ADD CONSTRAINT "soko_bot_mail_draft_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_mcp_server" ADD CONSTRAINT "soko_bot_mcp_server_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_memory_revision" ADD CONSTRAINT "soko_bot_memory_revision_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_memory_revision" ADD CONSTRAINT "soko_bot_memory_revision_sourceTurnId_fkey" FOREIGN KEY ("sourceTurnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_model_call" ADD CONSTRAINT "soko_bot_model_call_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_nudge" ADD CONSTRAINT "soko_bot_nudge_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_pending_decision" ADD CONSTRAINT "soko_bot_pending_decision_intentId_fkey" FOREIGN KEY ("intentId") REFERENCES soko_bot_intent(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_pending_decision" ADD CONSTRAINT "soko_bot_pending_decision_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_pending_decision" ADD CONSTRAINT "soko_bot_pending_decision_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_pending_decision" ADD CONSTRAINT "soko_bot_pending_decision_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_pending_decision" ADD CONSTRAINT "soko_bot_pending_decision_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_runtime_event" ADD CONSTRAINT "soko_bot_runtime_event_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_secret" ADD CONSTRAINT "soko_bot_secret_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_task_action_claim" ADD CONSTRAINT "soko_bot_task_action_claim_handlerBotId_fkey" FOREIGN KEY ("handlerBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_task_action_claim" ADD CONSTRAINT "soko_bot_task_action_claim_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES soko_bot_tool_call(id) ON UPDATE CASCADE;

ALTER TABLE "soko_bot_task_action_claim" ADD CONSTRAINT "soko_bot_task_action_claim_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_task_action_claim" ADD CONSTRAINT "soko_bot_task_action_claim_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_task_watch" ADD CONSTRAINT "soko_bot_task_watch_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_task_watch" ADD CONSTRAINT "soko_bot_task_watch_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_tool_call" ADD CONSTRAINT "soko_bot_tool_call_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_turn" ADD CONSTRAINT "soko_bot_turn_askedByUserId_fkey" FOREIGN KEY ("askedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_turn" ADD CONSTRAINT "soko_bot_turn_chatMentionId_fkey" FOREIGN KEY ("chatMentionId") REFERENCES chat_room_mention(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_turn" ADD CONSTRAINT "soko_bot_turn_intentId_fkey" FOREIGN KEY ("intentId") REFERENCES soko_bot_intent(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_turn" ADD CONSTRAINT "soko_bot_turn_parentTurnId_fkey" FOREIGN KEY ("parentTurnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_turn" ADD CONSTRAINT "soko_bot_turn_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "soko_bot_turn" ADD CONSTRAINT "soko_bot_turn_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_turn" ADD CONSTRAINT "soko_bot_turn_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_watch" ADD CONSTRAINT "soko_bot_watch_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "soko_bot_watch" ADD CONSTRAINT "soko_bot_watch_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES soko_bot_turn(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "table_change" ADD CONSTRAINT "table_change_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES data_table(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "table_column" ADD CONSTRAINT "table_column_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES data_table(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "table_operation" ADD CONSTRAINT "table_operation_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES data_table(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "table_row" ADD CONSTRAINT "table_row_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES data_table(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "table_task_scope" ADD CONSTRAINT "table_task_scope_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES data_table(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "table_task_scope" ADD CONSTRAINT "table_task_scope_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "table_view" ADD CONSTRAINT "table_view_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES data_table(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task" ADD CONSTRAINT "task_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task" ADD CONSTRAINT "task_assigneeSokoBotId_fkey" FOREIGN KEY ("assigneeSokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task" ADD CONSTRAINT "task_assigneeUserId_fkey" FOREIGN KEY ("assigneeUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task" ADD CONSTRAINT "task_creatorCoworkerId_fkey" FOREIGN KEY ("creatorCoworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task" ADD CONSTRAINT "task_creatorSokoBotId_fkey" FOREIGN KEY ("creatorSokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task" ADD CONSTRAINT "task_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task" ADD CONSTRAINT "task_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task" ADD CONSTRAINT "task_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task" ADD CONSTRAINT "task_parentTaskId_fkey" FOREIGN KEY ("parentTaskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task" ADD CONSTRAINT "task_pendingVendorGrantId_fkey" FOREIGN KEY ("pendingVendorGrantId") REFERENCES vendor_grant(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task" ADD CONSTRAINT "task_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task" ADD CONSTRAINT "task_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES task_schedule(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task" ADD CONSTRAINT "task_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "taskEvent" ADD CONSTRAINT "taskEvent_coworkerId_fkey" FOREIGN KEY ("coworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "taskEvent" ADD CONSTRAINT "taskEvent_sokoBotId_fkey" FOREIGN KEY ("sokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "taskEvent" ADD CONSTRAINT "taskEvent_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "taskEvent" ADD CONSTRAINT "taskEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_due_date_change" ADD CONSTRAINT "task_due_date_change_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_event_mention" ADD CONSTRAINT "task_event_mention_taskEventId_fkey" FOREIGN KEY ("taskEventId") REFERENCES "taskEvent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_event_mention" ADD CONSTRAINT "task_event_mention_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_event_mention" ADD CONSTRAINT "task_event_mention_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_file" ADD CONSTRAINT "task_file_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_file" ADD CONSTRAINT "task_file_uploadedByCoworkerId_fkey" FOREIGN KEY ("uploadedByCoworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_file" ADD CONSTRAINT "task_file_uploadedBySokoBotId_fkey" FOREIGN KEY ("uploadedBySokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_file" ADD CONSTRAINT "task_file_uploadedByUserId_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_follower" ADD CONSTRAINT "task_follower_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_follower" ADD CONSTRAINT "task_follower_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_identifier_alias" ADD CONSTRAINT "task_identifier_alias_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_identifier_alias" ADD CONSTRAINT "task_identifier_alias_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_link" ADD CONSTRAINT "task_link_fromTaskId_fkey" FOREIGN KEY ("fromTaskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_link" ADD CONSTRAINT "task_link_toTaskId_fkey" FOREIGN KEY ("toTaskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_moment_delivery" ADD CONSTRAINT "task_moment_delivery_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_moment_delivery" ADD CONSTRAINT "task_moment_delivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_participant" ADD CONSTRAINT "task_participant_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_participant" ADD CONSTRAINT "task_participant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_assigneeSokoBotId_fkey" FOREIGN KEY ("assigneeSokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_assigneeUserId_fkey" FOREIGN KEY ("assigneeUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_creatorCoworkerId_fkey" FOREIGN KEY ("creatorCoworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_creatorSokoBotId_fkey" FOREIGN KEY ("creatorSokoBotId") REFERENCES soko_bot(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_creatorUserId_fkey" FOREIGN KEY ("creatorUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_schedule" ADD CONSTRAINT "task_schedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_schedule_create_operation" ADD CONSTRAINT "task_schedule_create_operation_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES task_schedule(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_schedule_create_operation" ADD CONSTRAINT "task_schedule_create_operation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_actorCoworkerId_fkey" FOREIGN KEY ("actorCoworkerId") REFERENCES coworker(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_releasedTaskId_fkey" FOREIGN KEY ("releasedTaskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES task_schedule(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_sourceProjectId_fkey" FOREIGN KEY ("sourceProjectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "task_schedule_run" ADD CONSTRAINT "task_schedule_run_sourceWorkspaceId_fkey" FOREIGN KEY ("sourceWorkspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_view_preference" ADD CONSTRAINT "task_view_preference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_view_preference" ADD CONSTRAINT "task_view_preference_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_workspace_tag" ADD CONSTRAINT "task_workspace_tag_labelId_fkey" FOREIGN KEY ("labelId") REFERENCES workspace_label(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_workspace_tag" ADD CONSTRAINT "task_workspace_tag_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_workspace_tag_decision" ADD CONSTRAINT "task_workspace_tag_decision_labelId_fkey" FOREIGN KEY ("labelId") REFERENCES workspace_label(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "task_workspace_tag_decision" ADD CONSTRAINT "task_workspace_tag_decision_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES task(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "team_standup" ADD CONSTRAINT "team_standup_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "team_standup" ADD CONSTRAINT "team_standup_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES chat_room(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "team_standup_run" ADD CONSTRAINT "team_standup_run_standupId_fkey" FOREIGN KEY ("standupId") REFERENCES team_standup(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "tracked_competitor" ADD CONSTRAINT "tracked_competitor_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES project(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "trend_account_niche" ADD CONSTRAINT "trend_account_niche_trendAccountId_fkey" FOREIGN KEY ("trendAccountId") REFERENCES trend_account(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "trend_pattern" ADD CONSTRAINT "trend_pattern_trendPostId_fkey" FOREIGN KEY ("trendPostId") REFERENCES trend_post(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "trend_post" ADD CONSTRAINT "trend_post_trendAccountId_fkey" FOREIGN KEY ("trendAccountId") REFERENCES trend_account(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "utmAttribution" ADD CONSTRAINT "utmAttribution_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "vendor" ADD CONSTRAINT "vendor_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "vendor_grant" ADD CONSTRAINT "vendor_grant_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "vendor_grant" ADD CONSTRAINT "vendor_grant_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "vendor_grant" ADD CONSTRAINT "vendor_grant_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES vendor(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "vendor_grant" ADD CONSTRAINT "vendor_grant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "vendor_member" ADD CONSTRAINT "vendor_member_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "vendor_member" ADD CONSTRAINT "vendor_member_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES vendor(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "vendor_member_invite" ADD CONSTRAINT "vendor_member_invite_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "vendor_member_invite" ADD CONSTRAINT "vendor_member_invite_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "vendor_member_invite" ADD CONSTRAINT "vendor_member_invite_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES vendor(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "workspace" ADD CONSTRAINT "workspace_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES organization(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "workspace" ADD CONSTRAINT "workspace_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "workspace_ad_data_consent" ADD CONSTRAINT "workspace_ad_data_consent_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "workspace_ad_data_consent" ADD CONSTRAINT "workspace_ad_data_consent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE "workspace_label" ADD CONSTRAINT "workspace_label_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES workspace_label(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE "workspace_label" ADD CONSTRAINT "workspace_label_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES workspace(id) ON UPDATE CASCADE ON DELETE CASCADE;

CREATE VIEW "task_visible_topic" AS  SELECT t.id AS "taskId",
    topic.id AS "topicId"
   FROM task t
     CROSS JOIN LATERAL ( WITH candidates AS (
                 SELECT m.id,
                    0 AS source,
                    m."position"
                   FROM unnest(t."manualTags") WITH ORDINALITY m(id, "position")
                UNION ALL
                 SELECT a.id,
                    1 AS source,
                    a."position"
                   FROM unnest(t."automaticTags") WITH ORDINALITY a(id, "position")
                  WHERE NOT (a.id = ANY (t."rejectedTags"))
                ), unique_topics AS (
                 SELECT DISTINCT ON (candidates.id) candidates.id,
                    candidates.source,
                    candidates."position"
                   FROM candidates
                  WHERE candidates.id = ANY (ARRAY['research'::text, 'strategy'::text, 'writing'::text, 'design'::text, 'analysis'::text, 'development'::text, 'marketing'::text, 'social'::text, 'seo'::text, 'operations'::text, 'presentations'::text, 'dashboards'::text, 'monitoring'::text, 'media'::text, 'communication'::text, 'finance'::text, 'qa'::text])
                  ORDER BY candidates.id, candidates.source, candidates."position"
                )
         SELECT ranked.id
           FROM ( SELECT unique_topics.id,
                    unique_topics.source,
                    row_number() OVER (ORDER BY unique_topics.source, unique_topics."position") AS rank
                   FROM unique_topics) ranked
          WHERE ranked.source = 0 OR ranked.rank <= 5) topic;;

CREATE TRIGGER chat_room_external_discoverability_guard BEFORE UPDATE OF discoverability ON chat_room FOR EACH ROW EXECUTE FUNCTION chat_room_external_discoverability_guard();

CREATE TRIGGER chat_room_guest_invitation_external_only BEFORE INSERT OR UPDATE OF "roomId" ON chat_room_guest_invitation FOR EACH ROW EXECUTE FUNCTION chat_room_guest_invitation_external_only();

CREATE TRIGGER chat_room_user_member_guest_external_only BEFORE INSERT OR UPDATE OF access, "roomId" ON chat_room_user_member FOR EACH ROW EXECUTE FUNCTION chat_room_guest_access_external_only();

CREATE TRIGGER calendar_contact_invalidation AFTER INSERT OR DELETE OR UPDATE ON contact FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_contact_change();

CREATE TRIGGER contact_search_contact AFTER INSERT OR UPDATE OF name, organization, role, location, summary, "whyInteresting", "nextStep", stage, kind ON contact FOR EACH ROW EXECUTE FUNCTION contact_search_on_contact();

CREATE TRIGGER contact_search_channel_delete AFTER DELETE ON contact_channel REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION contact_search_on_channel_delete();

CREATE TRIGGER contact_search_channel_insert AFTER INSERT ON contact_channel REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION contact_search_on_channel_insert();

CREATE TRIGGER contact_search_channel_update AFTER UPDATE ON contact_channel REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION contact_search_on_channel_update();

CREATE TRIGGER calendar_marketing_strategy_invalidation AFTER INSERT OR DELETE OR UPDATE ON marketing_strategy FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_marketing_strategy_change();

CREATE TRIGGER calendar_marketing_strategy_file_invalidation AFTER INSERT OR DELETE ON marketing_strategy_file FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_marketing_strategy_file_change();

CREATE TRIGGER calendar_access_cleanup_member_delete BEFORE DELETE ON member FOR EACH ROW EXECUTE FUNCTION calendar_access_cleanup_on_member_delete();

CREATE TRIGGER calendar_membership_fence_member_insert AFTER INSERT ON member FOR EACH ROW EXECUTE FUNCTION calendar_membership_fence_on_member_insert();

CREATE TRIGGER chat_room_hard_leave_on_organization_member_delete AFTER DELETE ON member FOR EACH ROW EXECUTE FUNCTION chat_room_hard_leave_on_organization_member_delete();

CREATE TRIGGER chat_room_join_shared_soko_bot_rooms_on_member_insert AFTER INSERT ON member FOR EACH ROW EXECUTE FUNCTION chat_room_join_shared_soko_bot_rooms_on_member_insert();

CREATE TRIGGER calendar_newsletter_issue_invalidation AFTER INSERT OR DELETE OR UPDATE ON newsletter_issue FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_newsletter_issue_change();

CREATE TRIGGER notification_workspace_membership_scope BEFORE INSERT OR UPDATE OF "workspaceId", "userId" ON notification FOR EACH ROW EXECUTE FUNCTION scope_notification_to_workspace_membership();

CREATE TRIGGER calendar_project_delete_invalidation BEFORE DELETE ON project FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_project_change();

CREATE TRIGGER calendar_project_invalidation AFTER INSERT OR UPDATE ON project FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_project_change();

CREATE TRIGGER project_alias_old_identifier AFTER UPDATE OF identifier ON project FOR EACH ROW WHEN (old.identifier IS NOT NULL AND old.identifier IS DISTINCT FROM new.identifier) EXECUTE FUNCTION project_alias_old_identifier();

CREATE TRIGGER project_set_identifier BEFORE INSERT OR UPDATE OF identifier ON project FOR EACH ROW EXECUTE FUNCTION project_set_identifier();

CREATE TRIGGER history_project_image_asset_sync AFTER INSERT OR DELETE OR UPDATE ON project_image_asset FOR EACH ROW EXECUTE FUNCTION sync_history_from_project_image_asset();

CREATE TRIGGER history_project_image_job_charge_sync AFTER UPDATE ON project_image_job FOR EACH ROW WHEN (old."chargedCents" IS DISTINCT FROM new."chargedCents" OR old."refundTransactionId" IS DISTINCT FROM new."refundTransactionId") EXECUTE FUNCTION sync_history_from_project_image_job_charge();

CREATE TRIGGER calendar_social_post_invalidation AFTER INSERT OR DELETE OR UPDATE ON social_post FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_social_post_change();

CREATE TRIGGER social_post_quote_before_delete BEFORE DELETE ON social_post FOR EACH ROW EXECUTE FUNCTION social_post_quote_before_delete();

CREATE TRIGGER soko_bot_admin_action_append_only BEFORE DELETE OR UPDATE OR TRUNCATE ON soko_bot_admin_action FOR EACH STATEMENT EXECUTE FUNCTION reject_soko_bot_admin_action_mutation();

CREATE TRIGGER calendar_task_invalidation BEFORE INSERT OR DELETE OR UPDATE ON task FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_task_change();

CREATE TRIGGER clear_moved_task_workspace_tags AFTER UPDATE OF "workspaceId" ON task FOR EACH ROW WHEN (old."workspaceId" IS DISTINCT FROM new."workspaceId") EXECUTE FUNCTION clear_moved_task_workspace_tags();

CREATE TRIGGER history_task_sync AFTER INSERT OR DELETE OR UPDATE ON task FOR EACH ROW EXECUTE FUNCTION sync_history_from_task();

CREATE TRIGGER invalidate_task_workspace_tag_suggestions AFTER UPDATE OF name, description ON task FOR EACH ROW WHEN (old."tagContentRevision" IS DISTINCT FROM new."tagContentRevision") EXECUTE FUNCTION invalidate_task_workspace_tag_suggestions();

CREATE TRIGGER task_alias_old_number AFTER UPDATE OF "projectId" ON task FOR EACH ROW WHEN (old."projectId" IS NOT NULL AND old.number IS NOT NULL AND new."projectId" IS DISTINCT FROM old."projectId") EXECUTE FUNCTION task_alias_old_number();

CREATE TRIGGER task_assign_number BEFORE INSERT OR UPDATE OF "projectId", number ON task FOR EACH ROW EXECUTE FUNCTION task_assign_number();

CREATE TRIGGER task_project_workspace_placement BEFORE INSERT OR UPDATE OF "projectId", "workspaceId" ON task FOR EACH ROW EXECUTE FUNCTION enforce_task_project_workspace_placement();

CREATE TRIGGER task_subtask_follow_parent AFTER UPDATE OF "projectId", "workspaceId", visibility ON task FOR EACH ROW WHEN (new."projectId" IS DISTINCT FROM old."projectId" OR new."workspaceId" IS DISTINCT FROM old."workspaceId" OR new.visibility IS DISTINCT FROM old.visibility) EXECUTE FUNCTION task_subtask_follow_parent();

CREATE TRIGGER task_subtask_guard BEFORE INSERT OR UPDATE OF "parentTaskId", "workspaceId", "projectId", visibility ON task FOR EACH ROW EXECUTE FUNCTION task_subtask_guard();

CREATE TRIGGER task_tag_revision BEFORE INSERT OR UPDATE OF name, description, "workspaceId" ON task FOR EACH ROW EXECUTE FUNCTION task_tag_revision();

CREATE TRIGGER history_task_event_sync AFTER INSERT OR DELETE OR UPDATE ON "taskEvent" FOR EACH ROW EXECUTE FUNCTION sync_history_from_task_event();

CREATE TRIGGER calendar_task_schedule_invalidation AFTER UPDATE ON task_schedule FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_task_schedule_change();

CREATE TRIGGER calendar_run_invalidation BEFORE INSERT OR DELETE OR UPDATE ON task_schedule_run FOR EACH ROW EXECUTE FUNCTION invalidate_calendar_for_run_change();

CREATE TRIGGER vendor_grant_delete_cancel_parked_tasks BEFORE DELETE ON vendor_grant FOR EACH ROW EXECUTE FUNCTION cancel_grant_pending_tasks_on_grant_delete();

CREATE TRIGGER calendar_workspace_outbox_erasure AFTER DELETE ON workspace FOR EACH ROW EXECUTE FUNCTION erase_calendar_outbox_for_workspace_delete();

CREATE TRIGGER invalidate_changed_workspace_tag_offers AFTER UPDATE OF "normalizedName", description, "archivedAt" ON workspace_label FOR EACH ROW WHEN (old."normalizedName" IS DISTINCT FROM new."normalizedName" OR old.description IS DISTINCT FROM new.description OR old."archivedAt" IS DISTINCT FROM new."archivedAt") EXECUTE FUNCTION invalidate_changed_workspace_tag_offers();

ALTER SEQUENCE "table_change_sequence_seq" OWNED BY "table_change"."sequence";
