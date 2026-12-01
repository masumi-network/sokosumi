-- Connected calendars on the workspace Calendar
-- (docs/adr/0089-one-calendar-with-layers.md): what teammates see of a
-- connected Google or Outlook calendar, and the events hidden one by one.
-- Additive: one enum and two defaulted columns on soko_bot_integration.
SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "CalendarVisibility" AS ENUM ('PRIVATE', 'BUSY', 'SHARED');

-- AlterTable
ALTER TABLE "soko_bot_integration"
  ADD COLUMN IF NOT EXISTS "calendarVisibility" "CalendarVisibility" NOT NULL DEFAULT 'BUSY',
  ADD COLUMN IF NOT EXISTS "hiddenCalendarEventIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

RESET lock_timeout;
