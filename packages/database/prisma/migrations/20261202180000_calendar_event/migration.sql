-- Own events on the workspace Calendar (docs/adr/0089-one-calendar-with-layers.md,
-- "Own events"): the person's Sokosumi calendar. Additive: one new table.
-- Idempotent.
SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE IF NOT EXISTS "calendar_event" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "allDay" BOOLEAN NOT NULL DEFAULT false,
    "location" TEXT,
    "description" TEXT,
    "guests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "visibility" "CalendarVisibility" NOT NULL DEFAULT 'BUSY',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "calendar_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "calendar_event_workspaceId_startsAt_idx" ON "calendar_event"("workspaceId", "startsAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "calendar_event_userId_idx" ON "calendar_event"("userId");

-- AddForeignKey (safe to run again)
DO $$
BEGIN
  ALTER TABLE "calendar_event" ADD CONSTRAINT "calendar_event_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  ALTER TABLE "calendar_event" ADD CONSTRAINT "calendar_event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END
$$;

RESET lock_timeout;
