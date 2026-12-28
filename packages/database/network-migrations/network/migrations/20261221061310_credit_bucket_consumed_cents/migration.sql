-- credit_bucket."consumedCents" = SUM(credit_consumption.amount) of the bucket,
-- kept by a trigger in every writer's own transaction (inserts, deletes and
-- cascades alike, from this Core release or the previous one), so a balance
-- read no longer sums a bucket's whole history.
--
-- Only inserts and deletes move it. No Core writer updates a consumption's
-- amount or bucket or a bucket's id, so the trigger refuses those updates
-- instead of following them (`feature_not_supported`): a correction is a new
-- consumption or a deleted one.
--
-- One DO block and nothing else, so it may COMMIT between steps (Prisma runs a
-- lone DO block outside a wrapping transaction):
--   1. In one transaction, under a 5 s lock timeout: add the column (metadata
--      only, with a constant default; ACCESS EXCLUSIVE on credit_bucket), then
--      lock both tables SHARE ROW EXCLUSIVE, so no bucket or consumption is
--      written or deleted until the commit. Holding that, refuse a bucket
--      whose consumptions sum past bigint (Mainnet's largest was 1.4e16 at
--      review, bigint holds 9.2e18), then create the function and triggers,
--      and commit. A refusal rolls all of it back. Writers wait for this step:
--      one scan of credit_consumption: 1.8 M rows take 0.4 s warm, 1.5 s cold. From the
--      commit every write moves the column by its delta, and an insert that
--      would pass bigint fails (22003).
--   2. Backfill in id order, up to 500 buckets per transaction. A batch locks
--      its bucket rows FOR NO KEY UPDATE NOWAIT (consumption FK checks pass,
--      a trigger's update conflicts): if a writer whose trigger already
--      touched one has not committed, the batch rolls back, halves and runs
--      again, so the migration never waits inside a lock cycle with a spend
--      and never moves past a bucket it has not set. Holding the rows, it sets
--      the column from a SUM taken in a later statement, whose snapshot sees
--      every committed consumption. A consumption not yet committed is not in
--      that SUM and its trigger adds its delta after the batch, so no row is
--      counted twice or missed. Writers wait at most for one batch; nothing
--      locks the tables during the backfill.
--      Bounded: one locked bucket is retried with backoff (50 ms doubling to
--      1 s) 30 times, about 25 s, and the whole backfill stops after 10
--      minutes; either raises with the bucket id. Every retry is a NOTICE.
-- A rerun finds the column and both triggers in the catalog, skips step 1
-- without taking a table lock (so it cannot deadlock with spends, which lock
-- the tables in the other order) and repeats the backfill, so a failed run can
-- be resolved as rolled back and deployed again; until then no Core release
-- reads the column. The `sokosumi_backfill.*` settings exist for the tests
-- only.
DO $consumed_cents$
DECLARE
  max_batch CONSTANT int := COALESCE(NULLIF(current_setting('sokosumi_backfill.batch_size', true), '')::int, 500);
  max_tries CONSTANT int := COALESCE(NULLIF(current_setting('sokosumi_backfill.row_tries', true), '')::int, 30);
  deadline CONSTANT timestamptz := clock_timestamp()
    + COALESCE(NULLIF(current_setting('sokosumi_backfill.deadline', true), '')::interval, interval '10 minutes');
  batch_size int := max_batch;
  tries int := 0;
  last_id text := '';
  next_id text;
  batch_ids text[];
  done boolean := false;
BEGIN
  IF NOT (
    EXISTS (
      SELECT FROM pg_attribute
      WHERE attrelid = format('%I."credit_bucket"', current_schema())::regclass
        AND attname = 'consumedCents' AND NOT attisdropped
    )
    AND EXISTS (
      SELECT FROM pg_trigger
      WHERE tgrelid = format('%I."credit_consumption"', current_schema())::regclass
        AND tgname = 'credit_consumption_consumed_cents'
    )
    AND EXISTS (
      SELECT FROM pg_trigger
      WHERE tgrelid = format('%I."credit_bucket"', current_schema())::regclass
        AND tgname = 'credit_bucket_id_fixed'
    )
  ) THEN
    -- Bucket table first, then consumptions, as a spend takes them.
    SET lock_timeout = '5s';
    IF NOT EXISTS (
      SELECT FROM pg_attribute
      WHERE attrelid = format('%I."credit_bucket"', current_schema())::regclass
        AND attname = 'consumedCents' AND NOT attisdropped
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I."credit_bucket" ADD COLUMN "consumedCents" BIGINT NOT NULL DEFAULT 0',
        current_schema()
      );
    END IF;
    EXECUTE format('LOCK TABLE %I."credit_bucket" IN SHARE ROW EXCLUSIVE MODE', current_schema());
    EXECUTE format('LOCK TABLE %I."credit_consumption" IN SHARE ROW EXCLUSIVE MODE', current_schema());

    EXECUTE format(
      'SELECT "bucketId" FROM %I."credit_consumption" GROUP BY "bucketId"
       HAVING SUM(amount) NOT BETWEEN -9223372036854775808 AND 9223372036854775807 LIMIT 1',
      current_schema()
    ) INTO next_id;
    IF next_id IS NOT NULL THEN
      RAISE EXCEPTION 'consumedCents: the consumptions of credit bucket % sum past bigint', next_id
        USING ERRCODE = 'numeric_value_out_of_range',
          HINT = 'Nothing was changed. Widen the column in this migration before deploying it.';
    END IF;

    -- The body names the bucket table through TG_TABLE_SCHEMA, the schema of
    -- the row: always its own Network, and one text, so one digest, for both.
    EXECUTE replace($network_template$
      CREATE OR REPLACE FUNCTION @network@.credit_consumption_consumed_cents()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          RAISE EXCEPTION 'Updating %.% is refused: credit_bucket."consumedCents" follows inserts and deletes of consumptions only', TG_TABLE_NAME,
            CASE TG_TABLE_NAME WHEN 'credit_bucket' THEN 'id' ELSE 'amount or "bucketId"' END
            USING ERRCODE = 'feature_not_supported',
              HINT = 'Delete the consumption and insert a corrected one.';
        END IF;
        EXECUTE format('UPDATE %I."credit_bucket" SET "consumedCents" = "consumedCents" + $1 WHERE id = $2', TG_TABLE_SCHEMA)
        USING CASE TG_OP WHEN 'INSERT' THEN NEW.amount ELSE -OLD.amount END,
          CASE TG_OP WHEN 'INSERT' THEN NEW."bucketId" ELSE OLD."bucketId" END;
        RETURN NULL;
      END $$;
    $network_template$, '@network@', quote_ident(current_schema()));
    IF NOT EXISTS (
      SELECT FROM pg_trigger
      WHERE tgrelid = format('%I."credit_consumption"', current_schema())::regclass
        AND tgname = 'credit_consumption_consumed_cents'
    ) THEN
      EXECUTE replace($network_template$
        CREATE TRIGGER credit_consumption_consumed_cents
        AFTER INSERT OR DELETE OR UPDATE OF amount, "bucketId" ON @network@."credit_consumption"
        FOR EACH ROW EXECUTE FUNCTION @network@.credit_consumption_consumed_cents();
      $network_template$, '@network@', quote_ident(current_schema()));
    END IF;
    IF NOT EXISTS (
      SELECT FROM pg_trigger
      WHERE tgrelid = format('%I."credit_bucket"', current_schema())::regclass
        AND tgname = 'credit_bucket_id_fixed'
    ) THEN
      EXECUTE replace($network_template$
        CREATE TRIGGER credit_bucket_id_fixed
        BEFORE UPDATE OF id ON @network@."credit_bucket"
        FOR EACH ROW WHEN (OLD.id IS DISTINCT FROM NEW.id)
        EXECUTE FUNCTION @network@.credit_consumption_consumed_cents();
      $network_template$, '@network@', quote_ident(current_schema()));
    END IF;
    RESET lock_timeout;
  END IF;
  COMMIT;

  LOOP
    BEGIN
      EXECUTE format(
        'SELECT array_agg(id ORDER BY id) FROM (SELECT id FROM %1$I."credit_bucket" WHERE id > $1 ORDER BY id LIMIT $2 FOR NO KEY UPDATE NOWAIT) AS b',
        current_schema()
      ) INTO batch_ids USING last_id, batch_size;
      done := batch_ids IS NULL;
      IF NOT done THEN
        EXECUTE format(
          'UPDATE %1$I."credit_bucket" AS cb SET "consumedCents" = COALESCE(s.used, 0)
           FROM unnest($1::text[]) AS b(id)
           LEFT JOIN (
             SELECT cc."bucketId", SUM(cc.amount) AS used
             FROM %1$I."credit_consumption" AS cc
             WHERE cc."bucketId" = ANY($1::text[])
             GROUP BY cc."bucketId"
           ) AS s ON s."bucketId" = b.id
           WHERE cb.id = b.id AND cb."consumedCents" IS DISTINCT FROM COALESCE(s.used, 0)',
          current_schema()
        ) USING batch_ids;
        last_id := batch_ids[array_length(batch_ids, 1)];
        batch_size := least(batch_size * 2, max_batch);
        tries := 0;
      END IF;
    EXCEPTION WHEN lock_not_available THEN
      -- A write holds one of these buckets: never wait inside a lock cycle.
      -- Halve the batch down to the held bucket, then retry it with backoff.
      EXECUTE format('SELECT min(id) FROM %I."credit_bucket" WHERE id > $1', current_schema())
      INTO next_id USING last_id;
      IF batch_size > 1 THEN
        batch_size := batch_size / 2;
      ELSE
        tries := tries + 1;
        IF tries > max_tries THEN
          RAISE EXCEPTION 'consumedCents backfill: credit bucket % stayed locked through % tries', next_id, max_tries
            USING ERRCODE = 'lock_not_available',
              HINT = 'Find the holder with pg_blocking_pids. Buckets before it are set; mark the migration rolled back and deploy again.';
        END IF;
        RAISE NOTICE 'consumedCents backfill: credit bucket % is held by an open write, try % of %', next_id, tries, max_tries;
        PERFORM pg_sleep(least(0.05 * 2 ^ (tries - 1), 1));
      END IF;
    END;
    COMMIT;
    EXIT WHEN done;
    IF clock_timestamp() > deadline THEN
      RAISE EXCEPTION 'consumedCents backfill: out of time after credit bucket %', last_id
        USING HINT = 'Buckets up to it are set; mark the migration rolled back and deploy again.';
    END IF;
  END LOOP;
END $consumed_cents$;
