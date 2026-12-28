-- Fills chat_room_mention."roomId" for rows older than its trigger.
--
-- One DO block and nothing else, so it may COMMIT between batches (Prisma runs
-- a lone DO block outside a wrapping transaction). A batch locks up to 500 rows
-- and skips rows a live write holds, so it never waits for a writer and cannot
-- deadlock with one; a writer waits at most for one batch. Skipped rows are
-- read again on the next pass. "updatedAt" stays as it is: unread counts read
-- it as the time of the answer.
--
-- Stops with an error after 10 minutes. Filled rows stay filled and nothing
-- reads the column yet, so mark the migration rolled back and deploy again.
DO $backfill$
DECLARE
  deadline CONSTANT timestamptz := clock_timestamp() + interval '10 minutes';
  first_id CONSTANT uuid := '00000000-0000-0000-0000-000000000000';
  last_id uuid := first_id;
  batch_ids uuid[];
BEGIN
  LOOP
    SELECT array_agg(batch.id ORDER BY batch.id) INTO batch_ids
    FROM (
      SELECT id FROM shared."chat_room_mention"
      WHERE id >= last_id AND "roomId" IS NULL
      ORDER BY id
      LIMIT 500
      FOR NO KEY UPDATE SKIP LOCKED
    ) batch;

    IF batch_ids IS NOT NULL THEN
      UPDATE shared."chat_room_mention" mention
      SET "roomId" = message."roomId"
      FROM shared."chat_room_message" message
      WHERE mention.id = ANY(batch_ids)
        AND message.id = COALESCE(mention."responseMessageId", mention."messageId");
      last_id := batch_ids[array_length(batch_ids, 1)];
    END IF;
    COMMIT;

    IF batch_ids IS NULL THEN
      EXIT WHEN NOT EXISTS (SELECT FROM shared."chat_room_mention" WHERE "roomId" IS NULL);
      last_id := first_id;
      PERFORM pg_sleep(0.2);
    END IF;
    IF clock_timestamp() > deadline THEN
      RAISE EXCEPTION 'chat_room_mention roomId backfill: out of time after %', last_id;
    END IF;
  END LOOP;
END $backfill$;
