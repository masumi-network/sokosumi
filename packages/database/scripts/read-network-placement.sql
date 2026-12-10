DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
    WHERE n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name
      AND c.relname OPERATOR(pg_catalog.=) 'sokosumi_network_placement'::pg_catalog.name)
  THEN RAISE EXCEPTION USING MESSAGE = 'SOKOSUMI_LEGACY_DEPLOY_PLACED_DATABASE'; END IF;
END $$;
