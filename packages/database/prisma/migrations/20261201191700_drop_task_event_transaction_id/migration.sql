DO $drop$
DECLARE
  verified record;
  checked boolean;
  old_timeout text := current_setting('lock_timeout');
BEGIN
  SET lock_timeout = '50ms';
  IF EXISTS (
    SELECT FROM pg_attribute WHERE attrelid = 'public."taskEvent"'::regclass
      AND attname = 'transactionId' AND NOT attisdropped
  ) THEN
    FOR attempt IN 1..40 LOOP
      BEGIN
        IF checked IS NULL THEN
          IF current_setting('transaction_isolation') <> 'read committed' THEN
            RAISE EXCEPTION 'Debit verification requires READ COMMITTED' USING ERRCODE = '55000';
          END IF;
          SELECT array_agg(ROW(e.id, e.network, e."transactionId") ORDER BY e.id COLLATE "C") AS pairs,
            array_agg(l.ctid) AS link_tids, bool_and(l.network IS NOT DISTINCT FROM 'mainnet'
              AND l."transactionId" IS NOT DISTINCT FROM e."transactionId" AND d.id IS NOT NULL) AS valid
          INTO verified
          FROM public."taskEvent" e
          LEFT JOIN public.task_event_charge l ON (l."taskEventId", l.network) = (e.id, e.network)
          LEFT JOIN public."Transaction" d ON d.id = l."transactionId"
          WHERE e."transactionId" IS NOT NULL;
          IF verified.valid IS FALSE THEN
            RAISE EXCEPTION 'A Task event debit has no matching Mainnet link' USING ERRCODE = '55000';
          END IF;
          checked := true;
        END IF;
        LOCK TABLE public."Transaction", public."taskEvent" IN ACCESS EXCLUSIVE MODE NOWAIT;
        LOCK TABLE public.task_event_charge IN SHARE MODE NOWAIT;
        EXIT;
      EXCEPTION WHEN lock_not_available THEN
        IF attempt = 40 THEN RAISE; END IF;
      END;
      -- A miss rolls back both lock acquisitions before sleeping.
      PERFORM pg_sleep(0.200 + random() * 0.050);
    END LOOP;
    IF to_regclass('public."taskEvent_transactionId_idx"') IS NULL OR NOT EXISTS (
      SELECT FROM pg_constraint WHERE conrelid = 'public."taskEvent"'::regclass
        AND conname = 'taskEvent_transactionId_fkey' AND convalidated
    ) THEN
      RAISE EXCEPTION 'Unexpected pre-drop catalog' USING ERRCODE = '55000';
    END IF;
    -- Re-read just the valued events and the verified link locations. The location
    -- narrows the lookup; equality is on all three logical fields, even after row reuse.
    IF verified.pairs IS DISTINCT FROM (
      SELECT array_agg(ROW(id, network, "transactionId") ORDER BY id COLLATE "C")
      FROM public."taskEvent" WHERE "transactionId" IS NOT NULL
    ) OR verified.pairs IS DISTINCT FROM (
      SELECT array_agg(ROW("taskEventId", network, "transactionId") ORDER BY "taskEventId" COLLATE "C")
      FROM public.task_event_charge WHERE ctid = ANY(verified.link_tids)
    ) THEN
      RAISE EXCEPTION 'Task event debit evidence changed after verification' USING ERRCODE = '55000';
    END IF;
    ALTER TABLE public."taskEvent" DROP COLUMN "transactionId" RESTRICT;
  ELSIF to_regclass('public."taskEvent_transactionId_idx"') IS NOT NULL OR EXISTS (
    SELECT FROM pg_constraint WHERE conrelid = 'public."taskEvent"'::regclass
      AND conname = 'taskEvent_transactionId_fkey'
  ) THEN
    RAISE EXCEPTION 'Unexpected post-drop catalog' USING ERRCODE = '55000';
  END IF;
  PERFORM set_config('lock_timeout', old_timeout, false);
END
$drop$;
