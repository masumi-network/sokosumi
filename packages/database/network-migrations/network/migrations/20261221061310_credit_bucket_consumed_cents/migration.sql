-- credit_bucket."consumedCents" = SUM(credit_consumption.amount) of the bucket,
-- kept by a trigger in every writer's own transaction (inserts, deletes and
-- cascades alike, from this Core release or the previous one), so a balance
-- read no longer sums a bucket's whole history.
--
-- One DO block and nothing else, so it may COMMIT between steps (Prisma runs a
-- lone DO block outside a wrapping transaction):
--   1. Replace the trigger function, then add the column (metadata only, with
--      a constant default) and the trigger, each only when missing, under a
--      5 s lock timeout, bucket table first as a spend takes them, and commit.
--      From here every write moves the column by its delta.
--   2. Backfill 500 buckets per transaction. A batch locks its bucket rows
--      FOR UPDATE NOWAIT: if a writer whose trigger already touched one has
--      not committed, the batch rolls back and runs again, so the migration
--      never waits inside a lock cycle with a spend. Holding the rows, it sets
--      the column from a SUM taken in a later statement, whose snapshot sees
--      every committed consumption. A consumption not yet committed is not in
--      that SUM and its trigger adds its delta after the batch, so no row is
--      counted twice or missed. Writers wait at most for one batch; nothing
--      locks the tables during the backfill.
-- A rerun takes no table lock and repeats the backfill, so a failed run can be
-- resolved as rolled back and deployed again.
DO $consumed_cents$
DECLARE
  last_id text := '';
  batch_ids text[];
  done boolean := false;
BEGIN
  -- Function body first: it takes no table lock. The body names the bucket
  -- table through TG_TABLE_SCHEMA, the schema of the consumption row: always
  -- its own Network, and one text, so one digest, for both Networks.
  EXECUTE replace($network_template$
    CREATE OR REPLACE FUNCTION @network@.credit_consumption_consumed_cents()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP IN ('UPDATE', 'DELETE') THEN
        EXECUTE format('UPDATE %I."credit_bucket" SET "consumedCents" = "consumedCents" - $1 WHERE id = $2', TG_TABLE_SCHEMA)
        USING OLD.amount, OLD."bucketId";
      END IF;
      IF TG_OP IN ('INSERT', 'UPDATE') THEN
        EXECUTE format('UPDATE %I."credit_bucket" SET "consumedCents" = "consumedCents" + $1 WHERE id = $2', TG_TABLE_SCHEMA)
        USING NEW.amount, NEW."bucketId";
      END IF;
      RETURN NULL;
    END $$;
  $network_template$, '@network@', quote_ident(current_schema()));
  -- The table locks only when the column or the trigger is missing, bucket
  -- table first, as a spend reads the buckets before it writes consumptions.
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
  RESET lock_timeout;
  COMMIT;

  LOOP
    BEGIN
      EXECUTE format(
        'SELECT array_agg(id ORDER BY id) FROM (SELECT id FROM %1$I."credit_bucket" WHERE id > $1 ORDER BY id LIMIT 500 FOR UPDATE NOWAIT) AS b',
        current_schema()
      ) INTO batch_ids USING last_id;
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
      END IF;
    EXCEPTION WHEN lock_not_available THEN
      -- A spend holds one of these buckets: never wait inside a lock cycle,
      -- take the same batch again once it has committed.
      PERFORM pg_sleep(0.1);
    END;
    COMMIT;
    EXIT WHEN done;
  END LOOP;
END $consumed_cents$;
