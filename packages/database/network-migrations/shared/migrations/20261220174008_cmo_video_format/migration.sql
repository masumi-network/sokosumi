SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "CmoVideoFormatStatus" AS ENUM ('ANALYZING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "cmo_video_format" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "kinds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "needsPresenter" BOOLEAN NOT NULL DEFAULT false,
    "aspectRatio" TEXT,
    "durationSec" DOUBLE PRECISION,
    "cutTimes" JSONB,
    "card" JSONB,
    "soundCard" JSONB,
    "status" "CmoVideoFormatStatus" NOT NULL DEFAULT 'ANALYZING',
    "error" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "cmo_video_format_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cmo_video_format_sourceUrl_key" ON "cmo_video_format"("sourceUrl");

-- CreateIndex
CREATE INDEX "cmo_video_format_createdAt_idx" ON "cmo_video_format"("createdAt");

RESET lock_timeout;
