-- An optional daily credit limit per Soko Bot, and the bot that ran a
-- Contacts lookup so the limit can count it. Both columns are nullable with
-- no default: catalog-only changes, but they take a short lock.
SET lock_timeout = '5s';

ALTER TABLE "soko_bot" ADD COLUMN "dailyCreditCap" INTEGER;

ALTER TABLE "contact_people_search" ADD COLUMN "sokoBotId" UUID;

CREATE INDEX "contact_people_search_sokoBotId_createdAt_idx"
  ON "contact_people_search"("sokoBotId", "createdAt");

RESET lock_timeout;
