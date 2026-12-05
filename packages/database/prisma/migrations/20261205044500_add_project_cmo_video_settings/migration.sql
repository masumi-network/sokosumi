-- Owner preferences for Cuso's talking and short videos (music, B-roll, default presenter, default voice).
ALTER TABLE "project" ADD COLUMN IF NOT EXISTS "cmoVideoSettings" JSONB;
