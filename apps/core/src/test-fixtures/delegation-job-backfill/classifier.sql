CREATE TEMP VIEW delegation_job_states AS
SELECT coalesce(d.id, l."delegationId") AS id, CASE
  WHEN l."delegationId" IS NOT NULL AND
       (d.id IS NULL OR d."jobId" IS DISTINCT FROM l."jobId"
        OR d.network IS DISTINCT FROM l.network OR linked_job.id IS NULL)
    THEN 'link_differs_or_orphan'
  WHEN d.network NOT IN ('mainnet', 'preprod') THEN 'unclassified'
  WHEN l."delegationId" IS NOT NULL THEN 'linked'
  WHEN d."jobId" IS NULL THEN 'no_job'
  WHEN column_job.id IS NULL THEN 'missing_job'
  WHEN d.network IS NULL THEN 'untagged_job'
  WHEN d.network = 'preprod' THEN 'preprod_job'
  WHEN d.network = 'mainnet' THEN 'eligible'
  ELSE 'unclassified'
END AS state
FROM public.soko_bot_delegation d
FULL JOIN public.soko_bot_delegation_job l ON l."delegationId" = d.id
LEFT JOIN public."Job" column_job ON column_job.id = d."jobId"
LEFT JOIN public."Job" linked_job ON linked_job.id = l."jobId";
