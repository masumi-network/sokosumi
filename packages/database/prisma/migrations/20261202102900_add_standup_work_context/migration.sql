-- Share sanitized owner work calls, public Tasks, and work email threads in #Stand-up (on by default).
SET lock_timeout = '5s';
ALTER TABLE "soko_bot" ADD COLUMN IF NOT EXISTS "shareWorkContextInStandup" BOOLEAN NOT NULL DEFAULT true;
RESET lock_timeout;
