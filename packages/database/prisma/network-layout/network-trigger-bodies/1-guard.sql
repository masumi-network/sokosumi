-- Trigger and function bodies for the three-schema layout (`shared`, `mainnet`,
-- `preprod`): the functions behind the triggers and CHECKs on Network tables,
-- and the helpers only they call (`networkFunctions` in
-- `prisma/network-tables.json`). Each Network schema holds its own copy. Each
-- body is the one the migrations created, with every table, type and function
-- named with its schema: the Network's own for a Network object, `shared` for
-- a shared one. A trigger runs on its caller's search path, so a bare name
-- would resolve there or not at all.
--
-- The text is split by responsibility into files that are applied in name
-- order, as one text:
-- - `1-guard.sql` (this file): the guard, with the digest of every function;
-- - `2-write-rules.sql`: the functions that check or complete a write to a
--   Network table (credit cost units, Job placement, Task x402 payments);
-- - `3-history.sql`: the functions that keep `shared."history"` in step with
--   the Network's Jobs, Transactions and Task charges.
--
-- A template, not SQL to apply as it is: `@network@` stands for the Network's
-- schema, and it is the only thing that differs between the two copies. Each
-- copy is the files' text with that one replacement, which is all a reader
-- needs to get the plain SQL of a Network:
--
--   cat network-trigger-bodies/*.sql | sed 's/@network@/mainnet/g'
--   cat network-trigger-bodies/*.sql | sed 's/@network@/preprod/g'
--
-- One fixed word replaced, rather than a generator or two committed copies:
-- the split script and the cutover can both do it, nothing can be edited in
-- one copy and forgotten in the other, and PostgreSQL refuses the text when
-- the replacement was not made. Never write `mainnet.` or `preprod.` before a
-- name in a body here: that copy would then reach into the other Network. The
-- schema's name is also the value of a shared row's `network` column, so
-- `'@network@'` is how a body writes or matches its own Network on
-- `shared."history"`. The one place a body compares it with a Network's name
-- is the Task refresh in `3-history.sql`.
--
-- Not a migration. Today's layout keeps the migrations' bodies.
-- `scripts/split-network-layout.sh` applies these files, once per Network, to
-- the reference database that the Network baselines are generated from; CI
-- builds its split test database from those committed baselines
-- (`prisma:apply-baselines`). The move script of the maintenance window applies
-- the same text.
--
-- Contract: apply each copy once, in one transaction that stops at the first
-- error (`psql --single-transaction -v ON_ERROR_STOP=1`), after the Network's
-- functions are in its schema with the triggers and CHECKs of its tables bound
-- to them. The files do not open that transaction; the split script does, and
-- the cutover's script owns it at the window. Without it a refusal of the
-- guard does not stop the statements after it.
--
-- The guard refuses unless each function of the files is in the Network's
-- schema with the body the migrations create, by digest. So a second run
-- refuses too. No code checks how a body here differs from its migration's: it
-- was compared once for this text, and every later change to a body is
-- reviewed against its migration before its digest is updated. Apart from
-- schema names, the differences are the two that `3-history.sql`'s header
-- lists, both in the History functions. Keep them when you copy a migration's
-- new body over one of these.

DO $guard$
DECLARE
  file CONSTANT text := 'packages/database/prisma/network-layout/network-trigger-bodies/1-guard.sql';
  bodies CONSTANT text := 'packages/database/prisma/network-layout/network-trigger-bodies';
  network CONSTANT regnamespace := to_regnamespace('@network@');
  -- The digests hold catalog text that these two settings change.
  settings CONSTANT text[] := ARRAY[current_setting('search_path'), current_setting('quote_all_identifiers')];
  problem text;
  changed text;
  checked oid[] := '{}';
  fn record;
BEGIN
  SELECT string_agg(name, ', ' ORDER BY name) INTO problem
  FROM unnest(ARRAY['shared', '@network@']) AS expected(name)
  WHERE to_regnamespace(name) IS NULL;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'network-trigger-bodies needs the three-schema layout; missing schema: %', problem;
  END IF;
  PERFORM set_config('search_path', 'pg_catalog', true), set_config('quote_all_identifiers', 'off', true);

  -- Every function these files replace, with the digest of what the migrations
  -- create: body, language, volatility, strictness, security, settings,
  -- arguments and return type, and what else CREATE OR REPLACE sets again:
  -- parallel safety, cost, rows, leakproof and the support function. A window
  -- function is refused below (`prokind`).
  -- Cost and rows are `real`: as numeric their text does not follow the
  -- session's `extra_float_digits`.
  FOR fn IN
    SELECT '@network@.' || listed.signature AS signature, listed.digest, p.oid, p.proname, p.prokind,
      md5(concat_ws(E'\n', p.prosrc, l.lanname, p.provolatile, p.proisstrict, p.prosecdef, p.proconfig,
        pg_get_function_arguments(p.oid), pg_get_function_result(p.oid),
        p.proparallel, p.procost::numeric, p.prorows::numeric, p.proleakproof, p.prosupport)) AS found
    FROM (VALUES
      ('canonical_credit_cost_unit(text)', '7eb707322590dbe6169be1902a7cf904'),
      ('canonicalize_credit_cost_unit_write()', '0cc3908554473ec121e38746a4698ebb'),
      ('complete_task_x402_payment_action_snapshot()', '708d42f9fb18e6744588ae98a711607a'),
      ('compute_history_job_status(text)', '4a76a0061da7491c059bd5930ecfabc1'),
      ('enforce_job_project_workspace_placement()', '236c56cf1e4537c8dc2ad7c2b8f1639c'),
      ('history_job_amount(text)', 'dac4d7e001dafb319b0639ea64f99cfb'),
      ('normalize_task_x402_payment_replay_key()', '03c423a077261b9551e660240868ab3c'),
      ('record_task_x402_payment_failure_outcome()', '6d2c9c21bd2204ad67840cc5a6cc0b40'),
      ('sync_history_from_job()', '744228a94191023b5c32e1ef8b13f0a4'),
      ('sync_history_from_job_event()', '446d58b8108a70029a99816a868d037c'),
      ('sync_history_from_job_input()', '3a59446d6e2b7380f0d4d7bc6e574975'),
      ('sync_history_from_job_purchase()', '446d58b8108a70029a99816a868d037c'),
      ('sync_history_from_task_event_charge()', 'e3ed7ca929cd34bf15cdb5fc9f0ea394'),
      ('sync_history_from_transaction()', '3aca31bffb884405c2613c08cb5d2c37'),
      ('upsert_history_job(text)', 'c0094858168f917afeca9d3ff4627c67')
    ) AS listed(signature, digest)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure('@network@.' || listed.signature)
    LEFT JOIN pg_language l ON l.oid = p.prolang
    ORDER BY 1
  LOOP
    IF fn.prokind IS DISTINCT FROM 'f' THEN
      RAISE EXCEPTION 'network-trigger-bodies needs the three-schema layout; missing function: %', fn.signature;
    END IF;
    checked := checked || fn.oid;

    -- A trigger or a CHECK keeps the function it was created with, so a
    -- function of this name left outside the Network's schema, in `shared` or
    -- in the other Network, would go on running there.
    SELECT string_agg(bound_by.what, ', ') INTO problem
    FROM (
      SELECT format('trigger %s on %s', t.tgname, t.tgrelid::regclass) AS what, t.tgrelid AS relation, t.tgfoid AS runs
      FROM pg_trigger t
      UNION ALL
      SELECT format('constraint %s on %s', c.conname, c.conrelid::regclass), c.conrelid, d.refobjid
      FROM pg_constraint c
      JOIN pg_depend d ON d.classid = 'pg_constraint'::regclass AND d.objid = c.oid
        AND d.refclassid = 'pg_proc'::regclass
    ) AS bound_by
    JOIN pg_class c ON c.oid = bound_by.relation AND c.relnamespace = network
    JOIN pg_proc bound ON bound.oid = bound_by.runs
    WHERE bound.proname = fn.proname AND bound.pronamespace <> network;
    IF problem IS NOT NULL THEN
      RAISE EXCEPTION 'network-trigger-bodies needs the three-schema layout; % runs a % that is not in @network@', problem, fn.proname;
    END IF;

    IF fn.found <> fn.digest THEN
      changed := concat_ws(', ', changed, format('%s (digest now %s)', fn.signature, fn.found));
    END IF;
  END LOOP;
  -- These files replace every function of the Network's schema, so each must
  -- have had its digest compared above: one without a line there would be
  -- replaced whatever a migration made of it. Except the functions a Network
  -- migration created after the cutover, already free of Network names: these
  -- files neither hold nor replace them, and a database being moved has none.
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text) INTO problem
  FROM pg_proc p
  WHERE p.pronamespace = network AND p.oid <> ALL (checked)
    -- 20261221061310_credit_bucket_consumed_cents
    AND p.proname <> ALL (ARRAY['credit_consumption_consumed_cents'])
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e');
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'no digest for %: add its line to the guard of %', problem, file;
  END IF;
  IF changed IS NOT NULL THEN
    RAISE EXCEPTION 'a migration changed this function: %. Update its body under %: copy the migration''s new body, put the schema names in again and keep every difference the file''s header lists (the Network a body reads, filters by or writes, and the History conflict targets). Check by eye that nothing else differs from the migration''s body, then update its digest in %',
      changed, bodies, file;
  END IF;
  PERFORM set_config('search_path', settings[1], true), set_config('quote_all_identifiers', settings[2], true);
END
$guard$;
