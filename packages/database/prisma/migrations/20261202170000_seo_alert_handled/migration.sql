-- A new table only: CREATE TABLE takes no lock on an existing table.
-- CreateTable
CREATE TABLE IF NOT EXISTS "seo_alert_handled" (
    "alertId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "reasons" TEXT[],
    "note" TEXT,
    "handledBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "handledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seo_alert_handled_pkey" PRIMARY KEY ("alertId")
);
