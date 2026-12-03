-- Older User API keys stored the 60-second default in a millisecond column.
UPDATE "apikey"
SET "rateLimitTimeWindow" = 60000
WHERE "rateLimitTimeWindow" = 60;
