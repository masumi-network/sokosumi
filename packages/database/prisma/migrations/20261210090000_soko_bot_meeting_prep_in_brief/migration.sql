-- Meeting prep moves into the morning brief, with guest research on by
-- default. ADD COLUMN with a constant default only touches the catalog, but
-- still takes a short lock on soko_bot: wait at most 5 s, then fail and retry.
SET lock_timeout = '5s';

ALTER TABLE "soko_bot"
  ADD COLUMN "meetingPrepInBrief" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "meetingGuestResearch" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "meetingResearchCredits" INTEGER NOT NULL DEFAULT 50;

RESET lock_timeout;

-- The meeting-prep rhythm is retired: Core no longer creates it, and the
-- rows that exist stop firing. They stay for run history.
UPDATE "soko_bot_schedule"
SET "enabled" = false, "updatedAt" = now()
WHERE "systemKey" = 'meeting-prep' AND "enabled" = true;
