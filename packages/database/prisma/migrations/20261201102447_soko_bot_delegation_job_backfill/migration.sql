-- A single atomic copy, with or without an enclosing transaction.
-- After a refusal, release the lock, inspect the cause and gate, and close the failed session.
-- Resolve a recorded failure on the direct connection with
-- pnpm exec prisma migrate resolve --rolled-back 20261201102447_soko_bot_delegation_job_backfill
-- before redeploying.
SET lock_timeout = '500ms';
INSERT INTO public.soko_bot_delegation_job ("delegationId", network, "jobId")
SELECT d.id, d.network, d."jobId"
FROM public.soko_bot_delegation d
JOIN public."Job" j ON j.id = d."jobId"
WHERE d.network = 'mainnet'
  AND NOT EXISTS (
    SELECT FROM public.soko_bot_delegation_job l WHERE l."delegationId" = d.id
  )
ON CONFLICT ("delegationId", network) DO NOTHING;
RESET lock_timeout;
