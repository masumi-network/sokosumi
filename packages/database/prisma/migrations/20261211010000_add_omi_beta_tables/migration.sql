-- CreateTable
CREATE TABLE "omi_snippet" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "externalId" TEXT,
    "sessionId" TEXT,
    "source" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "durationSeconds" INTEGER,
    "audioBlobUrl" TEXT,
    "transcript" TEXT NOT NULL,
    "title" TEXT,
    "summary" TEXT,
    "keyPoints" JSONB NOT NULL DEFAULT '[]',
    "actionItems" JSONB NOT NULL DEFAULT '[]',
    "category" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "omi_snippet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "omi_daily_summary" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "highlights" JSONB NOT NULL DEFAULT '[]',
    "actionItems" JSONB NOT NULL DEFAULT '[]',
    "snippetCount" INTEGER NOT NULL DEFAULT 0,
    "lastSnippetAt" TIMESTAMP(3),
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "omi_daily_summary_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "omi_snippet_userId_recordedAt_idx" ON "omi_snippet"("userId", "recordedAt");

-- CreateIndex
CREATE INDEX "omi_snippet_userId_sessionId_idx" ON "omi_snippet"("userId", "sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "omi_snippet_userId_externalId_key" ON "omi_snippet"("userId", "externalId");

-- CreateIndex
CREATE INDEX "omi_daily_summary_userId_date_idx" ON "omi_daily_summary"("userId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "omi_daily_summary_userId_date_key" ON "omi_daily_summary"("userId", "date");

SET lock_timeout = '5s';

-- AddForeignKey
ALTER TABLE "omi_snippet" ADD CONSTRAINT "omi_snippet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "omi_daily_summary" ADD CONSTRAINT "omi_daily_summary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
