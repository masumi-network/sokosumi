-- Backfill historical Mainnet Task charge tags and links. Safe to run twice.
-- Keep this DO block alone: Prisma submits a file containing a DO block and
-- another statement as one transaction, which prevents commits between batches.
-- After 40 consecutive refusals (55P03, 40P01, or either named link FK),
-- migrate deploy fails with P3018. Finished batches stay committed.
-- Resolve on DATABASE_URL_UNPOOLED with `pnpm exec prisma migrate resolve
-- --rolled-back 20261130203000_task_event_charge_backfill`, then deploy again
-- to resume. Inspect any other P3018 cause before resolving.
DO $backfill$
DECLARE
  tag_batch CONSTANT int := 50;
  link_batch CONSTANT int := 500;
  max_refusals CONSTANT int := 40;
  after_id text := '';
  ids text[];
  tasks text[];
  refusals int := 0;
  refused_constraint text;
BEGIN
  -- Part 1: the tag.
  LOOP
    SELECT array_agg(p."id" ORDER BY p."id"), array_agg(DISTINCT p."taskId")
    INTO ids, tasks
    FROM (
      SELECT e."id", e."taskId" FROM "taskEvent" e
      WHERE e."transactionId" IS NOT NULL AND e."network" IS NULL AND e."id" > after_id
      ORDER BY e."id" LIMIT tag_batch
    ) p;
    EXIT WHEN ids IS NULL;
    BEGIN
      SET LOCAL lock_timeout = '500ms';
      PERFORM 1 FROM "history" h
      WHERE h."kind" = 'TASK' AND h."entityId" = ANY (tasks)
      ORDER BY h."entityId" FOR NO KEY UPDATE;
      UPDATE "taskEvent" e SET "network" = 'mainnet'
      FROM "Transaction" t
      WHERE e."id" = ANY (ids) AND e."network" IS NULL
        AND t."id" = e."transactionId" AND t."amount" < 0
        AND NOT EXISTS (SELECT FROM "task_payment_claim" c WHERE c."taskEventId" = e."id"
          AND (c."transactionId" IS DISTINCT FROM e."transactionId" OR c."network" <> 'Mainnet'))
        AND NOT EXISTS (SELECT FROM "task_x402_payment" x WHERE x."taskEventId" = e."id"
          AND (x."transactionId" IS DISTINCT FROM e."transactionId" OR x."caip2Network" <> 'eip155:8453'));
      after_id := ids[array_upper(ids, 1)];
      refusals := 0;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      refusals := refusals + 1;
      IF refusals >= max_refusals THEN RAISE; END IF;
    END;
    COMMIT;
    IF refusals > 0 THEN PERFORM pg_sleep(0.2); END IF;
  END LOOP;

  -- Part 2: the link.
  after_id := '';
  refusals := 0;
  LOOP
    SELECT array_agg(p."id" ORDER BY p."id") INTO ids
    FROM (
      SELECT e."id" FROM "taskEvent" e
      WHERE e."transactionId" IS NOT NULL AND e."network" = 'mainnet' AND e."id" > after_id
        AND NOT EXISTS (SELECT FROM "task_event_charge" l WHERE l."taskEventId" = e."id")
      ORDER BY e."id" LIMIT link_batch
    ) p;
    EXIT WHEN ids IS NULL;
    BEGIN
      SET LOCAL lock_timeout = '500ms';
      INSERT INTO "task_event_charge" ("taskEventId", "network", "transactionId")
      SELECT e."id", e."network", e."transactionId"
      FROM "taskEvent" e JOIN "Transaction" t ON t."id" = e."transactionId"
      WHERE e."id" = ANY (ids) AND e."network" = 'mainnet' AND t."amount" < 0
        AND NOT EXISTS (SELECT FROM "task_payment_claim" c WHERE c."taskEventId" = e."id"
          AND (c."transactionId" IS DISTINCT FROM e."transactionId" OR c."network" <> 'Mainnet'))
        AND NOT EXISTS (SELECT FROM "task_x402_payment" x WHERE x."taskEventId" = e."id"
          AND (x."transactionId" IS DISTINCT FROM e."transactionId" OR x."caip2Network" <> 'eip155:8453'))
      ON CONFLICT ("taskEventId", "network") DO NOTHING;
      after_id := ids[array_upper(ids, 1)];
      refusals := 0;
    EXCEPTION
      WHEN lock_not_available OR deadlock_detected THEN
        refusals := refusals + 1;
        IF refusals >= max_refusals THEN RAISE; END IF;
      WHEN foreign_key_violation THEN
        GET STACKED DIAGNOSTICS refused_constraint = CONSTRAINT_NAME;
        refusals := refusals + 1;
        IF refusals >= max_refusals OR refused_constraint NOT IN
          ('task_event_charge_transactionId_fkey', 'task_event_charge_taskEventId_network_fkey') THEN RAISE; END IF;
    END;
    COMMIT;
    IF refusals > 0 THEN PERFORM pg_sleep(0.2); END IF;
  END LOOP;
END
$backfill$;
