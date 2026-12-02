/**
 * The reverse of the migration `history_reads_task_event_charge` (ticket 54,
 * slice 4), as an ordered list of statements: `origin/main`'s two History
 * bodies come back, then the link table's trigger and its function go. Bodies
 * first, trigger last, so every prefix is correct while both the event's
 * column and the link are written (until slice 6). Prepared SQL, not a
 * migration: it becomes one only if production needs it.
 *
 * Tests apply it to get the database `origin/main` has.
 * `helpers/__tests__/history-reads-link-migration.postgres.test.ts` holds the
 * two bodies of today's layout to the digests `origin/main` records for them.
 */

/** Today's layout: the bodies of migrations 20260602162500 and 20260604173800. */
const TODAY = [
  `CREATE OR REPLACE FUNCTION sync_history_from_transaction()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  linked_job_id TEXT;
  linked_task_id TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT "id"
    INTO linked_job_id
    FROM "Job"
    WHERE "transactionId" = OLD."id";

    IF linked_job_id IS NOT NULL THEN
      PERFORM upsert_history_job(linked_job_id);
    END IF;

    FOR linked_task_id IN
      SELECT DISTINCT "taskId"
      FROM "taskEvent"
      WHERE "transactionId" = OLD."id"
    LOOP
      PERFORM upsert_history_task(linked_task_id);
    END LOOP;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT "id"
    INTO linked_job_id
    FROM "Job"
    WHERE "transactionId" = NEW."id";

    IF linked_job_id IS NOT NULL THEN
      PERFORM upsert_history_job(linked_job_id);
    END IF;

    FOR linked_task_id IN
      SELECT DISTINCT "taskId"
      FROM "taskEvent"
      WHERE "transactionId" = NEW."id"
    LOOP
      PERFORM upsert_history_task(linked_task_id);
    END LOOP;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;`,
  `CREATE OR REPLACE FUNCTION history_task_amount(task_id TEXT)
RETURNS BIGINT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(SUM(t."amount" * -1), 0)::BIGINT
  FROM "taskEvent" AS e
  JOIN "Transaction" AS t ON t."id" = e."transactionId"
  WHERE e."taskId" = task_id
    AND t."amount" < 0;
$$;`,
  `DROP TRIGGER IF EXISTS history_task_event_charge_sync ON "task_event_charge";`,
  `DROP FUNCTION IF EXISTS sync_history_from_task_event_charge();`,
];

/** A Network's copy on the split layout, as `origin/main`'s template has it. */
const SPLIT_NETWORK_DEBIT_BODY = `CREATE OR REPLACE FUNCTION @network@.sync_history_from_transaction()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  linked_job_id TEXT;
  linked_task_id TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT "id"
    INTO linked_job_id
    FROM @network@."Job"
    WHERE "transactionId" = OLD."id";

    IF linked_job_id IS NOT NULL THEN
      PERFORM @network@.upsert_history_job(linked_job_id);
    END IF;

    FOR linked_task_id IN
      SELECT DISTINCT "taskId"
      FROM shared."taskEvent"
      WHERE "transactionId" = OLD."id"
        AND '@network@' = 'mainnet'
        AND "network" IS DISTINCT FROM 'preprod'
    LOOP
      PERFORM shared.upsert_history_task(linked_task_id);
    END LOOP;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT "id"
    INTO linked_job_id
    FROM @network@."Job"
    WHERE "transactionId" = NEW."id";

    IF linked_job_id IS NOT NULL THEN
      PERFORM @network@.upsert_history_job(linked_job_id);
    END IF;

    FOR linked_task_id IN
      SELECT DISTINCT "taskId"
      FROM shared."taskEvent"
      WHERE "transactionId" = NEW."id"
        AND '@network@' = 'mainnet'
        AND "network" IS DISTINCT FROM 'preprod'
    LOOP
      PERFORM shared.upsert_history_task(linked_task_id);
    END LOOP;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;`;

/** The split layout: `origin/main`'s bodies of the two layout files. */
const SPLIT = [
  SPLIT_NETWORK_DEBIT_BODY.replaceAll("@network@", "mainnet"),
  SPLIT_NETWORK_DEBIT_BODY.replaceAll("@network@", "preprod"),
  `CREATE OR REPLACE FUNCTION shared.history_task_amount(task_id text)
 RETURNS bigint
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(SUM(t."amount" * -1), 0)::BIGINT
  FROM shared."taskEvent" AS e
  JOIN mainnet."Transaction" AS t ON t."id" = e."transactionId"
  WHERE e."taskId" = task_id
    AND t."amount" < 0
    AND e."network" IS DISTINCT FROM 'preprod';
$function$;`,
  ...["mainnet", "preprod"].flatMap((network) => [
    `DROP TRIGGER IF EXISTS history_task_event_charge_sync ON ${network}."task_event_charge";`,
    `DROP FUNCTION IF EXISTS ${network}.sync_history_from_task_event_charge();`,
  ]),
];

/** The reverse's statements, in the order they run. */
export function historyReadsLinkReverse(layout: "today" | "split"): string[] {
  return layout === "split" ? SPLIT : TODAY;
}

/** The reverse as one text, with the lock timeout a migration carries. */
export function historyReadsLinkReverseSql(layout: "today" | "split"): string {
  return [
    "SET lock_timeout = '5s';",
    ...historyReadsLinkReverse(layout),
    "RESET lock_timeout;",
  ].join("\n\n");
}
