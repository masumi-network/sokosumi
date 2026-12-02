DO $drop$
DECLARE
  deadline timestamptz := clock_timestamp() + interval '10 seconds';
  old_timeout text := current_setting('lock_timeout');
  parent_oid oid := 'public.soko_bot_delegation'::regclass;
  job_oid oid := 'public."Job"'::regclass;
  old_att smallint;
  idx oid;
  fk oid;
BEGIN
  SET LOCAL lock_timeout = '50ms';
  FOR attempt IN 1..40 LOOP
    BEGIN
      LOCK TABLE public."Job" IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.soko_bot_delegation IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.soko_bot_delegation_job IN SHARE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      -- Rolling back this attempt releases any earlier lock before the pause.
      IF attempt = 40 OR clock_timestamp() >= deadline THEN
        RAISE;
      END IF;
    END;
    PERFORM pg_sleep(least(0.225 + 0.05 * random(),
      greatest(0, extract(epoch FROM deadline - clock_timestamp()))));
  END LOOP;

  SELECT attnum INTO old_att FROM pg_attribute
    WHERE attrelid = parent_oid AND attname = 'jobId' AND NOT attisdropped;
  idx := to_regclass('public."soko_bot_delegation_jobId_idx"');
  SELECT oid INTO fk FROM pg_constraint
    WHERE conrelid = parent_oid AND conname = 'soko_bot_delegation_jobId_fkey';

  IF old_att IS NULL THEN
    IF idx IS NOT NULL OR fk IS NOT NULL THEN
      RAISE EXCEPTION 'Incomplete post-drop catalog' USING ERRCODE = '55000';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT FROM pg_attribute WHERE attrelid = parent_oid AND attnum = old_att
        AND attcollation = 'pg_catalog."default"'::regcollation
        AND atttypmod = -1 AND attidentity = '' AND attgenerated = ''
        AND atttypid = 'text'::regtype AND NOT attnotnull AND NOT atthasdef
    ) OR NOT EXISTS (
      SELECT FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_am am ON am.oid = c.relam
      WHERE i.indexrelid = idx AND i.indrelid = parent_oid AND am.amname = 'btree'
        AND i.indnatts = 1 AND i.indkey[0] = old_att AND NOT i.indisunique
        AND i.indclass[0] = (SELECT oid FROM pg_opclass
          WHERE opcmethod = am.oid AND opcnamespace = 'pg_catalog'::regnamespace
            AND opcname = 'text_ops') AND i.indoption[0] = 0
        AND i.indcollation[0] = 'pg_catalog."default"'::regcollation
        AND i.indpred IS NULL AND i.indisvalid AND i.indisready AND i.indislive
    ) OR NOT EXISTS (
      SELECT FROM pg_constraint c JOIN pg_attribute a
        ON a.attrelid = job_oid AND a.attname = 'id' AND NOT a.attisdropped
      WHERE c.oid = fk AND c.contype = 'f' AND c.confrelid = job_oid
        AND c.conkey = ARRAY[old_att] AND c.confkey = ARRAY[a.attnum]
        AND c.confdeltype = 'n' AND c.confupdtype = 'c'
        AND c.confmatchtype = 's' AND c.confdelsetcols IS NULL
        AND c.convalidated AND NOT c.condeferrable
    ) OR EXISTS (
      SELECT FROM pg_depend p WHERE p.refclassid = 'pg_class'::regclass
        AND p.refobjid = parent_oid AND p.refobjsubid = old_att
        AND NOT ((p.classid = 'pg_class'::regclass AND p.objid = idx)
              OR (p.classid = 'pg_constraint'::regclass AND p.objid = fk))
    ) THEN
      RAISE EXCEPTION 'Unexpected old delegation catalog' USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
      SELECT FROM public.soko_bot_delegation d WHERE d."jobId" IS NOT NULL
        AND (d.network IS DISTINCT FROM 'mainnet' OR NOT EXISTS (
          SELECT FROM public.soko_bot_delegation_job l
          LEFT JOIN public."Job" j ON j.id = l."jobId"
          WHERE l."delegationId" = d.id
          HAVING count(*) = 1 AND count(*) FILTER (
            WHERE l.network = d.network AND l."jobId" = d."jobId" AND j.id IS NOT NULL
          ) = 1
        ))
    ) THEN
      RAISE EXCEPTION 'Old delegation Job has no unique matching Mainnet link'
        USING ERRCODE = '55000';
    END IF;

    ALTER TABLE public.soko_bot_delegation DROP COLUMN "jobId" RESTRICT;
  END IF;
  PERFORM set_config('lock_timeout', old_timeout, true);
END
$drop$;
