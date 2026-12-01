-- CMO Trend Radar Phase 1A: shared multi-platform trend pool tables and
-- optional social handles on tracked_competitor. Additive only.

-- CreateEnum
CREATE TYPE "TrendPlatform" AS ENUM ('TIKTOK', 'INSTAGRAM', 'X', 'LINKEDIN', 'YOUTUBE', 'FACEBOOK', 'META_ADS');

-- CreateEnum
CREATE TYPE "TrendSourceRole" AS ENUM ('COMPETITOR', 'CATEGORY_CREATOR', 'NICHE_SEED');

-- CreateEnum
CREATE TYPE "TrendAccountStatus" AS ENUM ('ACTIVE', 'NOT_FOUND', 'PRIVATE', 'PAUSED');

-- CreateTable
CREATE TABLE "trend_account" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "platform" "TrendPlatform" NOT NULL,
    "canonicalHandle" TEXT NOT NULL,
    "externalAccountId" TEXT,
    "displayName" TEXT,
    "profileUrl" TEXT,
    "followerCount" BIGINT,
    "status" "TrendAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "baselinePostCount" INTEGER NOT NULL DEFAULT 0,
    "medianPrimary" DOUBLE PRECISION,
    "medianSecondary" DOUBLE PRECISION,
    "baselineUpdatedAt" TIMESTAMP(3),
    "lastPolledAt" TIMESTAMP(3),
    "nextPollAt" TIMESTAMP(3),
    "pollLeaseUntil" TIMESTAMP(3),
    "consecutiveErrors" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,

    CONSTRAINT "trend_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trend_account_niche" (
    "id" UUID NOT NULL,
    "trendAccountId" UUID NOT NULL,
    "gtmModel" TEXT NOT NULL,
    "nicheKey" TEXT NOT NULL,
    "isCuratedSeed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "trend_account_niche_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trend_post" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "trendAccountId" UUID NOT NULL,
    "platform" "TrendPlatform" NOT NULL,
    "externalPostId" TEXT NOT NULL,
    "postUrl" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "format" TEXT NOT NULL,
    "caption" TEXT,
    "thumbnailUrl" TEXT,
    "durationSec" INTEGER,
    "views" BIGINT,
    "likes" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "saves" INTEGER,
    "adActiveDays" INTEGER,
    "adEuReach" BIGINT,
    "primaryMetric" DOUBLE PRECISION,
    "secondaryMetric" DOUBLE PRECISION,
    "primaryMultiple" DOUBLE PRECISION,
    "breakoutScore" DOUBLE PRECISION,
    "isBreakout" BOOLEAN NOT NULL DEFAULT false,
    "metricsRefreshedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "transcript" TEXT,

    CONSTRAINT "trend_post_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trend_pattern" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "trendPostId" UUID NOT NULL,
    "platform" "TrendPlatform" NOT NULL,
    "patternTitle" TEXT NOT NULL,
    "hookType" TEXT NOT NULL,
    "formatArchetype" TEXT NOT NULL,
    "hookTemplate" TEXT NOT NULL,
    "structureSteps" JSONB NOT NULL,
    "visualMechanics" TEXT NOT NULL,
    "ctaMechanism" TEXT NOT NULL,
    "whyItWorked" TEXT NOT NULL,
    "nicheTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isNonRepeatableNoise" BOOLEAN NOT NULL DEFAULT false,
    "extractionModel" TEXT NOT NULL,
    "extractionCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,

    CONSTRAINT "trend_pattern_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_trend_source" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "projectId" UUID NOT NULL,
    "trendAccountId" UUID NOT NULL,
    "trackedCompetitorId" UUID,
    "role" "TrendSourceRole" NOT NULL,
    "addedBy" TEXT NOT NULL,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "project_trend_source_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "trend_account_status_nextPollAt_idx" ON "trend_account"("status", "nextPollAt");

-- CreateIndex
CREATE UNIQUE INDEX "trend_account_platform_canonicalHandle_key" ON "trend_account"("platform", "canonicalHandle");

-- CreateIndex
CREATE INDEX "trend_account_niche_gtmModel_nicheKey_idx" ON "trend_account_niche"("gtmModel", "nicheKey");

-- CreateIndex
CREATE UNIQUE INDEX "trend_account_niche_trendAccountId_gtmModel_nicheKey_key" ON "trend_account_niche"("trendAccountId", "gtmModel", "nicheKey");

-- CreateIndex
CREATE INDEX "trend_post_platform_isBreakout_publishedAt_idx" ON "trend_post"("platform", "isBreakout", "publishedAt");

-- CreateIndex
CREATE INDEX "trend_post_trendAccountId_publishedAt_idx" ON "trend_post"("trendAccountId", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "trend_post_trendAccountId_externalPostId_key" ON "trend_post"("trendAccountId", "externalPostId");

-- CreateIndex
CREATE UNIQUE INDEX "trend_pattern_trendPostId_key" ON "trend_pattern"("trendPostId");

-- CreateIndex
CREATE INDEX "trend_pattern_platform_isNonRepeatableNoise_createdAt_idx" ON "trend_pattern"("platform", "isNonRepeatableNoise", "createdAt");

-- CreateIndex
CREATE INDEX "trend_pattern_hookType_formatArchetype_idx" ON "trend_pattern"("hookType", "formatArchetype");

-- CreateIndex
CREATE INDEX "project_trend_source_projectId_removedAt_idx" ON "project_trend_source"("projectId", "removedAt");

-- CreateIndex
CREATE INDEX "project_trend_source_trendAccountId_idx" ON "project_trend_source"("trendAccountId");

-- CreateIndex
CREATE INDEX "project_trend_source_trackedCompetitorId_idx" ON "project_trend_source"("trackedCompetitorId");

-- CreateIndex
CREATE UNIQUE INDEX "project_trend_source_projectId_trendAccountId_key" ON "project_trend_source"("projectId", "trendAccountId");

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "tracked_competitor" ADD COLUMN     "linkedinHandle" TEXT,
ADD COLUMN     "tiktokHandle" TEXT,
ADD COLUMN     "xHandle" TEXT,
ADD COLUMN     "youtubeHandle" TEXT;

-- AddForeignKey
ALTER TABLE "trend_account_niche" ADD CONSTRAINT "trend_account_niche_trendAccountId_fkey" FOREIGN KEY ("trendAccountId") REFERENCES "trend_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trend_post" ADD CONSTRAINT "trend_post_trendAccountId_fkey" FOREIGN KEY ("trendAccountId") REFERENCES "trend_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trend_pattern" ADD CONSTRAINT "trend_pattern_trendPostId_fkey" FOREIGN KEY ("trendPostId") REFERENCES "trend_post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_trend_source" ADD CONSTRAINT "project_trend_source_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_trend_source" ADD CONSTRAINT "project_trend_source_trendAccountId_fkey" FOREIGN KEY ("trendAccountId") REFERENCES "trend_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_trend_source" ADD CONSTRAINT "project_trend_source_trackedCompetitorId_fkey" FOREIGN KEY ("trackedCompetitorId") REFERENCES "tracked_competitor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

RESET lock_timeout;
