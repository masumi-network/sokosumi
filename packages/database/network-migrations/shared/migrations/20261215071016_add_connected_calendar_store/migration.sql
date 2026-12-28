-- CreateTable
CREATE TABLE "connected_calendar_event" (
    "id" UUID NOT NULL,
    "integrationId" UUID NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "allDay" BOOLEAN NOT NULL,
    "location" TEXT,
    "link" TEXT,
    "joinUrl" TEXT,
    "attendees" TEXT[],
    "description" TEXT,
    "eventType" TEXT,
    "workingLocation" TEXT,
    "status" TEXT,
    "declined" BOOLEAN NOT NULL,
    "visibility" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "connected_calendar_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connected_calendar_sync" (
    "integrationId" UUID NOT NULL,
    "windowFrom" TIMESTAMP(3),
    "windowTo" TIMESTAMP(3),
    "syncedAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leasedUntil" TIMESTAMP(3),
    "leaseId" UUID,
    "refreshRequestedAt" TIMESTAMP(3),

    CONSTRAINT "connected_calendar_sync_pkey" PRIMARY KEY ("integrationId")
);

-- CreateIndex
CREATE INDEX "connected_calendar_event_integrationId_startsAt_idx" ON "connected_calendar_event"("integrationId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "connected_calendar_event_integrationId_providerEventId_key" ON "connected_calendar_event"("integrationId", "providerEventId");

-- CreateIndex
CREATE INDEX "connected_calendar_sync_nextAttemptAt_idx" ON "connected_calendar_sync"("nextAttemptAt");

-- The foreign keys also lock soko_bot_integration, which mail ingest and
-- every calendar read use.
SET lock_timeout = '5s';

-- AddForeignKey
ALTER TABLE "connected_calendar_sync" ADD CONSTRAINT "connected_calendar_sync_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "soko_bot_integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connected_calendar_event" ADD CONSTRAINT "connected_calendar_event_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "connected_calendar_sync"("integrationId") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;
