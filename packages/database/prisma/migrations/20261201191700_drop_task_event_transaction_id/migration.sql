DO $drop$
DECLARE
  old_timeout text := current_setting('lock_timeout');
BEGIN
  SET lock_timeout = '50ms';
  IF EXISTS (
    SELECT FROM pg_attribute WHERE attrelid = 'public."taskEvent"'::regclass
      AND attname = 'transactionId' AND NOT attisdropped
  ) THEN
    FOR attempt IN 1..40 LOOP
      BEGIN
        LOCK TABLE public."Transaction", public."taskEvent" IN ACCESS EXCLUSIVE MODE NOWAIT;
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
    IF EXISTS (
      SELECT FROM public."taskEvent" e
      LEFT JOIN public.task_event_charge l
        ON (l."taskEventId", l.network) = (e.id, e.network)
      LEFT JOIN public."Transaction" d ON d.id = l."transactionId"
      WHERE e."transactionId" IS NOT NULL AND
        (l.network IS DISTINCT FROM 'mainnet' OR
         l."transactionId" IS DISTINCT FROM e."transactionId" OR d.id IS NULL)
    ) THEN
      RAISE EXCEPTION 'A Task event debit has no matching Mainnet link' USING ERRCODE = '55000';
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
