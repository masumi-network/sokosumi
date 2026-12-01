SELECT count(*) AS total,
  count(*) FILTER (WHERE state='linked') AS linked,
  count(*) FILTER (WHERE state='link_differs_or_orphan') AS link_differs_or_orphan,
  count(*) FILTER (WHERE state='no_job') AS no_job,
  count(*) FILTER (WHERE state='missing_job') AS missing_job,
  count(*) FILTER (WHERE state='untagged_job') AS untagged_job,
  count(*) FILTER (WHERE state='preprod_job') AS preprod_job,
  count(*) FILTER (WHERE state='eligible') AS eligible,
  count(*) FILTER (WHERE state='unclassified') AS unclassified
FROM pg_temp.delegation_job_states;
