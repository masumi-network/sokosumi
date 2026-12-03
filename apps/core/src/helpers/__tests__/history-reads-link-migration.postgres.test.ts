/**
 * The two migration folders that make History read a Task's charges through
 * the link (`task_event_charge`), on a real PostgreSQL, today's layout: a
 * migration always runs before the move (ticket 54, slice 4).
 *
 * - `…_task_event_charge_catch_up`: slice 3's statement once more.
 * - `…_history_reads_task_event_charge`: a guard, the link table's trigger and
 *   the two History bodies that read the link.
 *
 * Each file is sent as the migration runner sends it: one simple query on a
 * plain connection, never inside a transaction of the test's.
 *
 * - The guard refuses with 55000 for each kind of row that would change an
 *   amount, and for a linked debit that is no spend, and then nothing is
 *   applied.
 * - The second file takes one table lock, the one its CREATE TRIGGER needs on
 *   the link table, with NOWAIT: it applies beside open writers of Task
 *   events, and refuses at once (55P03) beside a transaction that holds the
 *   link table, so no writer ever queues behind it. Its guard cannot see a
 *   charge without a link that commits later: the file's precondition
 *   excludes that charge, and the first file's statement, run again, puts its
 *   amount back.
 * - On agreeing rows both files apply, no History row changes, and a second
 *   run changes nothing.
 * - The second file is right after each of its statements, and so is its
 *   reverse (`test-fixtures/history-reads-link-reverse.ts`): the amounts of a
 *   Task's charges agree at every step.
 *
 * It runs on a private copy of the migrated database: the guard counts every
 * row of the database, and the cases swap function bodies. The copy holds a
 * Task with 200 linked charges throughout.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… pnpm --filter core test src/helpers/__tests__/history-reads-link-migration.postgres.test.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { chargeLinkGateSql } from "@/test/charge-link";
import { restoreEventDebitCatalog } from "@/test/historical-task-event-database";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout } from "@/test/split-layout";
import {
  historyReadsLinkReverse,
  historyReadsLinkReverseSql,
} from "@/test-fixtures/history-reads-link-reverse";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const MIGRATIONS = new URL(
  "../../../../../packages/database/prisma/migrations/",
  import.meta.url,
);
/** A migration's SQL by its folder's name without the stamp; the stamp moves at a merge. */
function migration(name: string): string | undefined {
  const folder = readdirSync(MIGRATIONS).find((entry) =>
    entry.endsWith(`_${name}`),
  );
  return folder === undefined
    ? undefined
    : readFileSync(new URL(`${folder}/migration.sql`, MIGRATIONS), "utf8");
}
const CATCH_UP = migration("task_event_charge_catch_up") ?? "";
const READS_LINK = migration("history_reads_task_event_charge") ?? "";
const BACKFILL = migration("task_event_charge_backfill");

/** `origin/main`'s digests of the two bodies, as its layout files' guards record them. */
const MAIN_BODIES = {
  "history_task_amount(text)": "9a2b49e0572932a3cca251bd9578db25",
  "sync_history_from_transaction()": "580a797cf30c70160deff0b4109981e2",
};
const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
const WORKSPACE = "00000000-0000-7000-8000-000000000054";

/** The steps `h54_steps` takes on a Task of its own, and the amount after each. */
const STEPS = [
  ["charge 3", 3],
  ["charge 4", 7],
  ["the first debit's amount is 5", 9],
  ["the first debit's id changes", 9],
  ["the first debit is deleted", 4],
  ["the second event is deleted", 0],
  ["a charge that rolls back", 0],
  // Here: events, links and History rows that are left.
  ["the Task is deleted", 0],
] as const;
const EVERY_STEP_AGREES = STEPS.map(([step, amount]) => ({
  step,
  by_column: amount,
  by_link: amount,
  stored: amount,
  expected: amount,
}));

let copy: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
let db: Client;

/** What PostgreSQL answers to one simple query: nothing, or its refusal. */
async function refusalOf(sql: string) {
  return db.query(sql).then(
    () => null,
    (error: { code?: string; message: string }) => ({
      code: error.code,
      message: error.message,
    }),
  );
}

async function one<T>(sql: string, values: unknown[] = []): Promise<T> {
  return (await db.query(sql, values)).rows[0] as T;
}

/** More connections to the copy; open transactions are rolled back afterwards. */
async function withSessions<T>(
  count: number,
  run: (sessions: Client[]) => Promise<T>,
): Promise<T> {
  const sessions = Array.from(
    { length: count },
    () => new Client({ connectionString: copy.url }),
  );
  try {
    await Promise.all(sessions.map((session) => session.connect()));
    return await run(sessions);
  } finally {
    for (const session of sessions) {
      await session.query("ROLLBACK").catch(() => undefined);
    }
    await Promise.all(sessions.map((session) => session.end()));
  }
}

async function pidOf(session: Client) {
  const { rows } = await session.query<{ pid: number }>(
    "SELECT pg_backend_pid() AS pid",
  );
  return rows[0].pid;
}

/**
 * Until `running` settles or PostgreSQL reports `pid` blocked: the backends
 * `pid` waits for then, none if it settled without waiting.
 */
async function waitsOf(watch: Client, pid: number, running: Promise<unknown>) {
  let settled = false;
  running.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let tries = 0; tries < 400; tries += 1) {
    const { rows } = await watch.query<{ pids: number[] }>(
      "SELECT pg_blocking_pids($1) AS pids",
      [pid],
    );
    if (rows[0].pids.length > 0) return rows[0].pids;
    if (settled) return [];
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Backend ${pid} neither finished nor waited`);
}

/** Waits until PostgreSQL reports `waiter` blocked; the backends it waits for. */
async function blockersOf(watch: Client, waiter: number) {
  for (let tries = 0; tries < 400; tries += 1) {
    const { rows } = await watch.query<{ pids: number[] }>(
      "SELECT pg_blocking_pids($1) AS pids",
      [waiter],
    );
    if (rows[0].pids.length > 0) return rows[0].pids;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Backend ${waiter} did not wait`);
}

function debit(on: Client, id: string, cents: number) {
  return on.query(
    `INSERT INTO "Transaction" (id, "updatedAt", amount) VALUES ('${id}', now(), ${-cents})`,
  );
}

/** The tagged event of a debit and, unless `link` is false, the link. */
function eventOf(on: Client, task: string, id: string, link = true) {
  return on.query(
    `INSERT INTO "taskEvent" (id, "updatedAt", "taskId", "transactionId", network)
       VALUES ('${id}', now(), '${task}', '${id}', 'mainnet');
     ${link ? `INSERT INTO task_event_charge VALUES ('${id}', 'mainnet', '${id}');` : ""}`,
  );
}

/** A charge of a Task: the debit, then its event and link. */
async function charge(on: Client, task: string, id: string, cents: number) {
  await debit(on, id, cents);
  await eventOf(on, task, id);
}

/** Tasks of the copy's workspace, named by their ids. */
async function tasks(...ids: string[]) {
  for (const id of ids) {
    await db.query(
      `INSERT INTO task (id, "updatedAt", name, "workspaceId") VALUES ($1, now(), $1, $2)`,
      [id, WORKSPACE],
    );
  }
}

/** Removes Tasks and the debits whose ids start with a Task's id. */
async function removeTasks(...ids: string[]) {
  for (const id of ids) {
    await db.query("DELETE FROM task WHERE id = $1", [id]);
    await db.query(`DELETE FROM "Transaction" WHERE id LIKE $1 || '-%'`, [id]);
  }
}

async function amountsOf(on: Client, task: string) {
  const { rows } = await on.query(
    "SELECT by_column::int, by_link::int, stored::int FROM h54_amounts($1)",
    [task],
  );
  return rows[0];
}

/** The guard's digest formula of the layout files, for the two bodies. */
async function bodies() {
  const { rows } = await db.query<{ signature: string; digest: string }>(
    `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature,
       md5(concat_ws(E'\\n', p.prosrc, l.lanname, p.provolatile, p.proisstrict, p.prosecdef, p.proconfig,
         pg_get_function_arguments(p.oid), pg_get_function_result(p.oid),
         p.proparallel, p.procost::numeric, p.prorows::numeric, p.proleakproof, p.prosupport)) AS digest
     FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('history_task_amount', 'sync_history_from_transaction')`,
  );
  return Object.fromEntries(
    rows.map((row) => [
      row.signature.replace("task_id text", "text"),
      row.digest,
    ]),
  );
}

/** The link table's own triggers and the function this slice adds. */
async function added() {
  return one<{ triggers: string[]; functions: number }>(
    `SELECT
       ARRAY(SELECT tgname::text FROM pg_trigger
             WHERE tgrelid = 'task_event_charge'::regclass AND NOT tgisinternal ORDER BY 1) AS triggers,
       (SELECT count(*)::int FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname = 'sync_history_from_task_event_charge') AS functions`,
  );
}

/** One digest of everything the second folder creates or replaces. */
async function catalog() {
  const { digest } = await one<{ digest: string }>(
    `SELECT md5(string_agg(definition, E'\\n' ORDER BY definition)) AS digest FROM (
       SELECT pg_get_functiondef(p.oid) AS definition FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
         ('history_task_amount', 'sync_history_from_transaction', 'sync_history_from_task_event_charge')
       UNION ALL
       SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t
       WHERE t.tgrelid = 'task_event_charge'::regclass AND NOT t.tgisinternal
     ) AS definitions`,
  );
  return digest;
}

/** One digest per table of every row of `history` and of the link table. */
async function rows() {
  return one<{ history: string; links: string }>(
    `SELECT
       (SELECT md5(coalesce(string_agg(h::text, E'\\n' ORDER BY h.id), '')) FROM history h) AS history,
       (SELECT md5(coalesce(string_agg(c::text, E'\\n' ORDER BY c."taskEventId"), ''))
        FROM task_event_charge c) AS links`,
  );
}

/** TASK rows of History, and how many store another amount than the function gives now. */
async function storedAgainstFunction() {
  return one<{ tasks: number; differ: number }>(
    `SELECT count(*)::int AS tasks,
       count(*) FILTER (WHERE h.amount IS DISTINCT FROM history_task_amount(h."entityId"))::int AS differ
     FROM history h WHERE h.kind = 'TASK'`,
  );
}

async function steps() {
  const { rows: taken } = await db.query(
    `SELECT step, by_column::int, by_link::int, stored::int, expected::int
     FROM h54_steps($1) WITH ORDINALITY ORDER BY ordinality`,
    [WORKSPACE],
  );
  return taken;
}

/** The database `origin/main` has: its two bodies, no trigger on the link table. */
async function toMain() {
  await db.query(historyReadsLinkReverseSql("today"));
}

/** A Task with one event, charged as `charge` says; resolves to what removes it. */
async function hostile(charge: {
  tag: string | null;
  /** The amount of the debit the event's column names; null leaves the column empty. */
  column: number | null;
  /** The amount of the debit the link names: `same` is the column's debit. */
  link?: number | "same";
}) {
  const id = `h54-hostile-${crypto.randomUUID()}`;
  const debits = { column: `${id}-column`, link: `${id}-link` };
  await db.query(
    `INSERT INTO task (id, "updatedAt", name, "workspaceId") VALUES ($1, now(), 'Hostile', $2)`,
    [id, WORKSPACE],
  );
  if (charge.column !== null) {
    await db.query(
      `INSERT INTO "Transaction" (id, "updatedAt", amount) VALUES ($1, now(), $2)`,
      [debits.column, charge.column],
    );
  }
  if (typeof charge.link === "number") {
    await db.query(
      `INSERT INTO "Transaction" (id, "updatedAt", amount) VALUES ($1, now(), $2)`,
      [debits.link, charge.link],
    );
  }
  await db.query(
    `INSERT INTO "taskEvent" (id, "updatedAt", "taskId", "transactionId", network)
     VALUES ($1, now(), $1, $2, $3)`,
    [id, charge.column === null ? null : debits.column, charge.tag],
  );
  if (charge.link !== undefined) {
    await db.query(
      `INSERT INTO task_event_charge ("taskEventId", network, "transactionId") VALUES ($1, $2, $3)`,
      [id, charge.tag, charge.link === "same" ? debits.column : debits.link],
    );
  }
  return async () => {
    await db.query("DELETE FROM task WHERE id = $1", [id]);
    await db.query(`DELETE FROM "Transaction" WHERE id = ANY($1::text[])`, [
      Object.values(debits),
    ]);
  };
}

describe.runIf(enabled && !onSplitLayout)(
  "the migrations that make History read the link",
  () => {
    beforeAll(async () => {
      const source =
        process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
      if (!source) throw new Error("Missing DATABASE_URL");
      copy = await copyPostgresTestDatabase(source, "history_link_test");
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await restoreEventDebitCatalog(db);
      await db.query(
        `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
           VALUES ('h54-user', 'History', 'h54@example.test', true, now(), now());
         INSERT INTO workspace (id, "updatedAt", "userId") VALUES ('${WORKSPACE}', now(), 'h54-user');
         -- The refresh cost: one Task with 200 linked charges, each 2.
         INSERT INTO task (id, "updatedAt", name, "workspaceId")
           VALUES ('h54-many', now(), 'Many charges', '${WORKSPACE}');
         INSERT INTO "Transaction" (id, "updatedAt", amount)
           SELECT 'h54-many-' || n, now(), -2 FROM generate_series(1, 200) AS n;
         INSERT INTO "taskEvent" (id, "updatedAt", "taskId", "transactionId", network)
           SELECT 'h54-many-' || n, now(), 'h54-many', 'h54-many-' || n, 'mainnet'
           FROM generate_series(1, 200) AS n;
         INSERT INTO task_event_charge ("taskEventId", network, "transactionId")
           SELECT 'h54-many-' || n, 'mainnet', 'h54-many-' || n FROM generate_series(1, 200) AS n;

         CREATE FUNCTION h54_amounts(task text)
         RETURNS TABLE (by_column bigint, by_link bigint, stored bigint) LANGUAGE sql AS $amounts$
           SELECT
             (SELECT COALESCE(SUM(-t.amount), 0)::bigint FROM "taskEvent" e
                JOIN "Transaction" t ON t.id = e."transactionId"
               WHERE e."taskId" = task AND t.amount < 0),
             (SELECT COALESCE(SUM(-t.amount), 0)::bigint FROM "taskEvent" e
                JOIN task_event_charge c ON c."taskEventId" = e.id
                JOIN "Transaction" t ON t.id = c."transactionId"
               WHERE e."taskId" = task AND t.amount < 0),
             (SELECT h.amount FROM history h WHERE h.kind = 'TASK' AND h."entityId" = task)
         $amounts$;

         -- A Task of its own through every write of a charge: each row is the
         -- column's sum, the link's sum, the stored amount and the amount due.
         CREATE FUNCTION h54_steps(workspace uuid)
         RETURNS TABLE (step text, by_column bigint, by_link bigint, stored bigint, expected bigint)
         LANGUAGE plpgsql AS $steps$
         DECLARE
           run text := 'h54-steps-' || gen_random_uuid();
           first text := run || '-1';
           second text := run || '-2';
           third text := run || '-3';
         BEGIN
           INSERT INTO task (id, "updatedAt", name, "workspaceId") VALUES (run, now(), 'Steps', workspace);

           INSERT INTO "Transaction" (id, "updatedAt", amount) VALUES (first, now(), -3);
           INSERT INTO "taskEvent" (id, "updatedAt", "taskId", "transactionId", network)
             VALUES (first, now(), run, first, 'mainnet');
           INSERT INTO task_event_charge VALUES (first, 'mainnet', first);
           RETURN QUERY SELECT 'charge 3', a.*, 3::bigint FROM h54_amounts(run) a;

           INSERT INTO "Transaction" (id, "updatedAt", amount) VALUES (second, now(), -4);
           INSERT INTO "taskEvent" (id, "updatedAt", "taskId", "transactionId", network)
             VALUES (second, now(), run, second, 'mainnet');
           INSERT INTO task_event_charge VALUES (second, 'mainnet', second);
           RETURN QUERY SELECT 'charge 4', a.*, 7::bigint FROM h54_amounts(run) a;

           UPDATE "Transaction" SET amount = -5 WHERE id = first;
           RETURN QUERY SELECT 'the first debit''s amount is 5', a.*, 9::bigint FROM h54_amounts(run) a;

           UPDATE "Transaction" SET id = first || '-renamed' WHERE id = first;
           RETURN QUERY SELECT 'the first debit''s id changes', a.*, 9::bigint FROM h54_amounts(run) a;

           DELETE FROM "Transaction" WHERE id = first || '-renamed';
           RETURN QUERY SELECT 'the first debit is deleted', a.*, 4::bigint FROM h54_amounts(run) a;

           DELETE FROM "taskEvent" WHERE id = second;
           RETURN QUERY SELECT 'the second event is deleted', a.*, 0::bigint FROM h54_amounts(run) a;

           BEGIN
             INSERT INTO "Transaction" (id, "updatedAt", amount) VALUES (third, now(), -9);
             INSERT INTO "taskEvent" (id, "updatedAt", "taskId", "transactionId", network)
               VALUES (third, now(), run, third, 'mainnet');
             INSERT INTO task_event_charge VALUES (third, 'mainnet', third);
             RAISE EXCEPTION 'rolled back by the step table' USING ERRCODE = 'H5401';
           EXCEPTION WHEN SQLSTATE 'H5401' THEN NULL;
           END;
           RETURN QUERY SELECT 'a charge that rolls back', a.*, 0::bigint FROM h54_amounts(run) a;

           DELETE FROM task WHERE id = run;
           RETURN QUERY SELECT 'the Task is deleted',
             (SELECT count(*) FROM "taskEvent" WHERE "taskId" = run),
             (SELECT count(*) FROM task_event_charge WHERE "taskEventId" IN (first, second, third)),
             (SELECT count(*) FROM history WHERE "entityId" = run),
             0::bigint;
           DELETE FROM "Transaction" WHERE id = second;
         END
         $steps$;

         -- For the case that applies the second folder under an event trigger:
         -- the step table after each of its commands, while the file runs.
         CREATE TABLE h54_prefix (
           at int GENERATED ALWAYS AS IDENTITY, command text, object text, steps jsonb);
         CREATE FUNCTION h54_after_command() RETURNS event_trigger LANGUAGE plpgsql AS $prefix$
         DECLARE
           done record;
         BEGIN
           FOR done IN
             SELECT command_tag, CASE WHEN classid = 'pg_proc'::regclass
               THEN objid::regprocedure::text ELSE object_identity END AS object_identity
             FROM pg_event_trigger_ddl_commands()
           LOOP
             INSERT INTO h54_prefix (command, object, steps)
             SELECT done.command_tag, done.object_identity,
               jsonb_agg(jsonb_build_object('step', s.step, 'by_column', s.by_column,
                 'by_link', s.by_link, 'stored', s.stored, 'expected', s.expected) ORDER BY s.ordinality)
             FROM h54_steps('${WORKSPACE}') WITH ORDINALITY AS s;
           END LOOP;
         END
         $prefix$;

         -- For the case that holds the second folder between its guard and its
         -- bodies: an advisory lock, waited for without the file's lock timeout.
         CREATE FUNCTION h54_hold() RETURNS event_trigger LANGUAGE plpgsql
         SET lock_timeout = 0 AS $hold$
         BEGIN
           PERFORM pg_advisory_xact_lock(54);
         END
         $hold$;

         -- For the cases beside a held link table: after the second folder's
         -- first statement its lock timeout is 30 s instead of 50 ms, so a
         -- wait of the file shows in the blocking chain and cannot end unseen.
         CREATE FUNCTION h54_patient() RETURNS event_trigger LANGUAGE plpgsql AS $patient$
         BEGIN
           PERFORM set_config('lock_timeout', '30s', true);
         END
         $patient$;`,
      );
    }, SETUP_TIMEOUT);

    afterAll(async () => {
      await db?.end();
      await copy?.drop();
    }, SETUP_TIMEOUT);

    it(
      "is applied on the migrated database, where the amounts agree at every step",
      async () => {
        expect(await added()).toEqual({
          triggers: ["history_task_event_charge_sync"],
          functions: 1,
        });
        expect(await bodies()).not.toEqual(MAIN_BODIES);
        expect(await steps()).toEqual(EVERY_STEP_AGREES);
        expect(await storedAgainstFunction()).toEqual({ tasks: 1, differ: 0 });
      },
      CASE_TIMEOUT,
    );

    it.skipIf(BACKFILL === undefined)(
      "runs slice 3's statement again, byte for byte",
      () => {
        const statement = (sql: string) => sql.slice(sql.indexOf("DO $"));
        expect(statement(CATCH_UP)).toBe(statement(BACKFILL ?? ""));
      },
    );

    it(
      "is reversed to origin/main's two bodies, statement by statement, and the amounts agree after each",
      async () => {
        await db.query(READS_LINK);
        const afterEach: unknown[] = [];
        for (const statement of historyReadsLinkReverse("today")) {
          await db.query(statement);
          afterEach.push(await steps());
        }
        expect(afterEach).toEqual([
          EVERY_STEP_AGREES,
          EVERY_STEP_AGREES,
          EVERY_STEP_AGREES,
          EVERY_STEP_AGREES,
        ]);
        expect(await bodies()).toEqual(MAIN_BODIES);
        expect(await added()).toEqual({ triggers: [], functions: 0 });
        // The reverse leaves the amounts the link's bodies stored.
        expect(await storedAgainstFunction()).toEqual({ tasks: 1, differ: 0 });
      },
      CASE_TIMEOUT,
    );

    it.each([
      [
        "a charged event without a link",
        { tag: "mainnet", column: -7 },
        [1, 0, 0],
      ],
      [
        "a link that names another debit",
        { tag: "mainnet", column: -7, link: -7 },
        [1, 0, 0],
      ],
      [
        "a charged event tagged preprod",
        { tag: "preprod", column: -7 },
        [1, 0, 0],
      ],
      [
        "a charged event without a link whose debit is no spend",
        { tag: null, column: 5 },
        [1, 0, 0],
      ],
      [
        "a link whose event has no value in its column",
        { tag: "mainnet", column: null, link: -7 },
        [0, 1, 0],
      ],
      [
        "a charged event with its equal link whose debit is zero",
        { tag: "mainnet", column: 0, link: "same" },
        [0, 0, 1],
      ],
      [
        "a charged event with its equal link whose debit is positive",
        { tag: "mainnet", column: 13, link: "same" },
        [0, 0, 1],
      ],
    ] as const)(
      "refuses with 55000 and applies nothing while the database holds %s",
      async (_name, row, [withoutLink, withoutColumn, withoutSpend]) => {
        await toMain();
        const remove = await hostile(row);
        try {
          const before = await rows();
          expect(await refusalOf(READS_LINK)).toEqual({
            code: "55000",
            message: `History cannot read task_event_charge yet: ${withoutLink} charged Task events without an equal link, ${withoutColumn} links whose event has no charge column, ${withoutSpend} links whose debit is not a spend`,
          });
          expect(await bodies()).toEqual(MAIN_BODIES);
          expect(await added()).toEqual({ triggers: [], functions: 0 });
          expect(await rows()).toEqual(before);
        } finally {
          await remove();
        }
      },
      CASE_TIMEOUT,
    );

    // The reviewer's schedule of round 2. A request of a release older than
    // #8763 holds its debit before either file runs and writes its event, with
    // no link, after both: no guard can see it. The file's precondition (no
    // such release has served for ten minutes) is what excludes it. `by_column`
    // is the amount origin/main's body gives.
    it(
      "needs its precondition: a request of a release before the link that is open across both files leaves its Task at 13 where origin/main has 20, and the catch-up's statement, run again, stores 20 and changes nothing else",
      async () => {
        const [OLD, LINKED] = ["h54-two-old", "h54-two-linked"];
        await toMain();
        try {
          await tasks(OLD, LINKED);
          await charge(db, OLD, `${OLD}-13`, 13);
          await withSessions(2, async ([old, linked]) => {
            await old.query("BEGIN");
            await debit(old, `${OLD}-7`, 7);
            await linked.query("BEGIN");
            await charge(linked, LINKED, `${LINKED}-5`, 5);
            expect(await refusalOf(CATCH_UP)).toBeNull();
            await linked.query("COMMIT");
            expect(await refusalOf(READS_LINK)).toBeNull();
            await eventOf(old, OLD, `${OLD}-7`, false);
            await old.query("COMMIT");
          });
          const detected = () =>
            one(chargeLinkGateSql("mainnet"), ["-infinity"]);
          const missing = { by_column: 20, by_link: 13, stored: 13 };
          expect(await amountsOf(db, OLD)).toEqual(missing);
          expect(await detected()).toMatchObject({ charged_without_link: 1 });
          await db.query(
            `INSERT INTO "taskEvent" (id, "updatedAt", "taskId", comment)
             VALUES ('${OLD}-comment', now(), '${OLD}', 'no charge')`,
          );
          expect(await amountsOf(db, OLD)).toEqual(missing);
          expect(await amountsOf(db, LINKED)).toEqual({
            by_column: 5,
            by_link: 5,
            stored: 5,
          });

          // Everything but the one link and the amount of the one History row.
          const others = async () => ({
            catalog: await catalog(),
            ...(await one<Record<string, string>>(
              `SELECT
                 (SELECT md5(string_agg(e::text, E'\\n' ORDER BY e.id)) FROM "taskEvent" e) AS events,
                 (SELECT md5(string_agg(t::text, E'\\n' ORDER BY t.id)) FROM "Transaction" t) AS debits,
                 (SELECT md5(string_agg(c::text, E'\\n' ORDER BY c."taskEventId")) FROM task_event_charge c
                   WHERE c."taskEventId" <> $2) AS links,
                 (SELECT md5(string_agg((to_jsonb(h) - CASE WHEN h."entityId" = $1 THEN 'amount' ELSE '' END)::text,
                     E'\\n' ORDER BY h.id)) FROM history h) AS history`,
              [OLD, `${OLD}-7`],
            )),
          });
          const before = await others();
          expect(await refusalOf(CATCH_UP)).toBeNull();
          expect(await amountsOf(db, OLD)).toEqual({
            by_column: 20,
            by_link: 20,
            stored: 20,
          });
          expect(
            await one(
              `SELECT network, "transactionId" FROM task_event_charge WHERE "taskEventId" = $1`,
              [`${OLD}-7`],
            ),
          ).toEqual({ network: "mainnet", transactionId: `${OLD}-7` });
          expect(await others()).toEqual(before);
          expect(await detected()).toMatchObject({ charged_without_link: 0 });
        } finally {
          await removeTasks(OLD, LINKED);
        }
      },
      CASE_TIMEOUT,
    );

    // No statement of the file locks the event table, and a charge takes the
    // link table only with its link.
    it(
      "waits for no writer of a Task event: it applies beside an open comment and beside a charge that holds its debit, and that charge's amount is stored",
      async () => {
        const TASK = "h54-beside";
        await toMain();
        try {
          await tasks(TASK);
          await withSessions(2, async ([commenting, charging]) => {
            await commenting.query("BEGIN");
            await commenting.query(
              `INSERT INTO "taskEvent" (id, "updatedAt", "taskId", comment)
               VALUES ('${TASK}-comment', now(), 'h54-many', 'open')`,
            );
            await charging.query("BEGIN");
            await debit(charging, `${TASK}-9`, 9);
            expect(await refusalOf(READS_LINK)).toBeNull();
            expect(await added()).toEqual({
              triggers: ["history_task_event_charge_sync"],
              functions: 1,
            });
            await eventOf(charging, TASK, `${TASK}-9`);
            await charging.query("COMMIT");
          });
          expect(await amountsOf(db, TASK)).toEqual({
            by_column: 9,
            by_link: 9,
            stored: 9,
          });
        } finally {
          await removeTasks(TASK);
        }
      },
      CASE_TIMEOUT,
    );

    // The file's lock on the link table is never waited for. With its lock
    // timeout lengthened to 30 s for the case, the refusal comes at once.
    it(
      "is refused with 55P03 at once beside an open charge that holds its link, leaves the catalog as it was, and applies when run again",
      async () => {
        const TASK = "h54-held";
        await toMain();
        const before = {
          catalog: await catalog(),
          timeout: await one("SHOW lock_timeout"),
        };
        await db.query(
          `CREATE EVENT TRIGGER h54_patient ON ddl_command_end
           WHEN TAG IN ('CREATE FUNCTION') EXECUTE FUNCTION h54_patient()`,
        );
        try {
          await tasks(TASK);
          await withSessions(1, async ([holder]) => {
            await holder.query("BEGIN");
            await charge(holder, TASK, `${TASK}-3`, 3);
            const began = performance.now();
            expect(await refusalOf(READS_LINK)).toMatchObject({
              code: "55P03",
            });
            expect(performance.now() - began).toBeLessThan(5_000);
            expect({
              catalog: await catalog(),
              timeout: await one("SHOW lock_timeout"),
            }).toEqual(before);
            expect(await bodies()).toEqual(MAIN_BODIES);
            expect(await added()).toEqual({ triggers: [], functions: 0 });
          });
          expect(await refusalOf(READS_LINK)).toBeNull();
          expect(await added()).toEqual({
            triggers: ["history_task_event_charge_sync"],
            functions: 1,
          });
          expect(await storedAgainstFunction()).toMatchObject({ differ: 0 });
        } finally {
          await db.query("DROP EVENT TRIGGER IF EXISTS h54_patient");
          await removeTasks(TASK);
        }
      },
      CASE_TIMEOUT,
    );

    // A charge that holds its link, a second charge that starts while the
    // file runs (held after its first statement), and the file let go before
    // the second charge writes its link: what each of the two waits for.
    async function secondCharge(deploy: boolean) {
      const [HELD, LATER] = ["h54-first", "h54-later"];
      await toMain();
      await tasks(HELD, LATER);
      const self = await pidOf(db);
      await db.query(
        `CREATE EVENT TRIGGER h54_hold ON ddl_command_end
           WHEN TAG IN ('CREATE FUNCTION') EXECUTE FUNCTION h54_hold();
         CREATE EVENT TRIGGER h54_patient ON ddl_command_end
           WHEN TAG IN ('CREATE FUNCTION') EXECUTE FUNCTION h54_patient()`,
      );
      let deploying: ReturnType<typeof refusalOf> | undefined;
      try {
        return await withSessions(4, async ([holder, writer, gate, watch]) => {
          // Asked before the writer is busy: a query queues behind its insert.
          const writerPid = await pidOf(writer);
          const names = new Map([
            [self, "the file"],
            [await pidOf(holder), "the first charge"],
          ]);
          const named = (pids: number[]) =>
            pids.map((pid) => names.get(pid) ?? "another backend");
          await holder.query("BEGIN");
          await charge(holder, HELD, `${HELD}-3`, 3);
          await gate.query("SELECT pg_advisory_lock(54)");
          if (deploy) {
            deploying = refusalOf(READS_LINK);
            await blockersOf(watch, self);
          }
          await writer.query("BEGIN");
          await debit(writer, `${LATER}-4`, 4);
          await gate.query("SELECT pg_advisory_unlock(54)");
          const fileWaitedFor = deploying
            ? await waitsOf(watch, self, deploying)
            : [];
          const linking = eventOf(writer, LATER, `${LATER}-4`);
          const chargeWaitedFor = await waitsOf(watch, writerPid, linking);
          await holder.query("ROLLBACK");
          await linking;
          await writer.query("COMMIT");
          return {
            fileWaitedFor: named(fileWaitedFor),
            chargeWaitedFor: named(chargeWaitedFor),
            refusal: (await deploying)?.code ?? null,
            amount: await amountsOf(watch, LATER),
          };
        });
      } finally {
        await deploying?.catch(() => undefined);
        await db.query(
          "DROP EVENT TRIGGER IF EXISTS h54_hold; DROP EVENT TRIGGER IF EXISTS h54_patient",
        );
        await removeTasks(HELD, LATER);
      }
    }

    it(
      "makes no charge wait: one that starts while the refused file runs waits for what it waits for without the file",
      async () => {
        const without = await secondCharge(false);
        const beside = await secondCharge(true);
        expect(without).toEqual({
          fileWaitedFor: [],
          chargeWaitedFor: [],
          refusal: null,
          amount: { by_column: 4, by_link: 4, stored: 4 },
        });
        expect(beside).toEqual({ ...without, refusal: "55P03" });
      },
      CASE_TIMEOUT,
    );

    // The file waits for no lock on the link table, so it holds no lock that a
    // writer waits for while it waits itself. Which writer is first is left
    // open, and so is whether the file is refused or applied.
    it.each([
      ["a charge, then a debit's delete", "charge"],
      ["a debit's delete, then a charge", "delete"],
    ] as const)(
      "deadlocks with no writer and makes none wait: %s, the file between them",
      async (_name, first) => {
        const [CHARGED, DELETED] = ["h54-cycle-charge", "h54-cycle-delete"];
        await toMain();
        await tasks(CHARGED, DELETED);
        await charge(db, DELETED, `${DELETED}-6`, 6);
        const self = await pidOf(db);
        await db.query(
          `CREATE EVENT TRIGGER h54_patient ON ddl_command_end
           WHEN TAG IN ('CREATE FUNCTION') EXECUTE FUNCTION h54_patient()`,
        );
        try {
          await withSessions(3, async ([charging, deleting, watch]) => {
            const sessions = { charge: charging, delete: deleting };
            const writes = {
              charge: () => charge(charging, CHARGED, `${CHARGED}-2`, 2),
              delete: () =>
                deleting.query(
                  `DELETE FROM "Transaction" WHERE id = '${DELETED}-6'`,
                ),
            };
            const second = first === "charge" ? "delete" : "charge";
            const secondPid = await pidOf(sessions[second]);
            await sessions[first].query("BEGIN");
            await writes[first]();

            const deploying = refusalOf(READS_LINK);
            expect(await waitsOf(watch, self, deploying)).toEqual([]);
            expect([null, "55P03"]).toContain((await deploying)?.code ?? null);

            await sessions[second].query("BEGIN");
            const writing = writes[second]();
            expect(await waitsOf(watch, secondPid, writing)).toEqual([]);
            await writing;
            await sessions[first].query("COMMIT");
            await sessions[second].query("COMMIT");
          });
          await db.query("DROP EVENT TRIGGER h54_patient");
          expect(await refusalOf(READS_LINK)).toBeNull();
          expect(await amountsOf(db, CHARGED)).toEqual({
            by_column: 2,
            by_link: 2,
            stored: 2,
          });
          expect(await storedAgainstFunction()).toMatchObject({ differ: 0 });
        } finally {
          await db.query("DROP EVENT TRIGGER IF EXISTS h54_patient");
          await removeTasks(CHARGED, DELETED);
        }
      },
      CASE_TIMEOUT,
    );

    // With every event's column and link on one debit, both bodies read the
    // same debit rows, whatever their amounts. So the rule on spends holds for
    // what the guard read, as it does for a debit that changes a moment after
    // the migration.
    it(
      "takes no lock on the debits: one that stops being a spend after the guard read it leaves the amounts equal, and the next run refuses it",
      async () => {
        const TASK = "h54-turns";
        await toMain();
        let applying: ReturnType<typeof refusalOf> | undefined;
        try {
          await tasks(TASK);
          await charge(db, TASK, `${TASK}-11`, 11);
          await charge(db, TASK, `${TASK}-7`, 7);
          const self = await pidOf(db);
          // The migration's guard passes; after its CREATE TRIGGER it waits
          // for the holder's advisory lock, as long as the case needs: a
          // table lock would be given up after the file's lock timeout.
          await db.query(
            `CREATE EVENT TRIGGER h54_hold ON ddl_command_end
             WHEN TAG IN ('CREATE TRIGGER') EXECUTE FUNCTION h54_hold()`,
          );
          const seen = await withSessions(
            3,
            async ([holder, writer, watch]) => {
              await holder.query("SELECT pg_advisory_lock(54)");
              applying = refusalOf(READS_LINK);
              await blockersOf(watch, self);
              await writer.query(
                `UPDATE "Transaction" SET amount = 13 WHERE id = '${TASK}-11'`,
              );
              const beforeItApplied = await amountsOf(watch, TASK);
              await holder.query("SELECT pg_advisory_unlock(54)");
              return {
                beforeItApplied,
                refusal: await applying,
              };
            },
          );
          expect({ ...seen, applied: await amountsOf(db, TASK) }).toEqual({
            beforeItApplied: { by_column: 7, by_link: 7, stored: 7 },
            refusal: null,
            applied: { by_column: 7, by_link: 7, stored: 7 },
          });

          await toMain();
          expect(await refusalOf(READS_LINK)).toEqual({
            code: "55000",
            message:
              "History cannot read task_event_charge yet: 0 charged Task events without an equal link, 0 links whose event has no charge column, 1 links whose debit is not a spend",
          });
        } finally {
          await applying;
          await db.query("DROP EVENT TRIGGER IF EXISTS h54_hold");
          await removeTasks(TASK);
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "applies after the catch-up linked the charges of an earlier release, changes no History row, and changes nothing when run again",
      async () => {
        await toMain();
        // Charges as releases before the link wrote them: tagged, and untagged.
        const remove = [
          await hostile({ tag: "mainnet", column: -11 }),
          await hostile({ tag: null, column: -13 }),
        ];
        try {
          const before = await rows();
          expect(await refusalOf(READS_LINK)).toMatchObject({ code: "55000" });

          expect(await refusalOf(CATCH_UP)).toBeNull();
          expect(await refusalOf(READS_LINK)).toBeNull();
          expect(await added()).toEqual({
            triggers: ["history_task_event_charge_sync"],
            functions: 1,
          });
          const applied = { catalog: await catalog(), rows: await rows() };
          expect(applied.rows.history).toBe(before.history);
          expect(applied.rows.links).not.toBe(before.links);
          expect(await storedAgainstFunction()).toEqual({
            tasks: 3,
            differ: 0,
          });
          expect(await steps()).toEqual(EVERY_STEP_AGREES);

          expect(await refusalOf(CATCH_UP)).toBeNull();
          expect(await refusalOf(READS_LINK)).toBeNull();
          expect({ catalog: await catalog(), rows: await rows() }).toEqual(
            applied,
          );
        } finally {
          for (const each of remove) await each();
        }
      },
      CASE_TIMEOUT,
    );

    // State row 11. A release older than #8763 writes the event with its
    // column and its tag, and no link.
    it(
      "the rollback rule: a charge without a link is missing from its Task's amount until the catch-up links it",
      async () => {
        await db.query(READS_LINK);
        const remove = await hostile({ tag: "mainnet", column: -11 });
        try {
          const amounts = () =>
            one(
              `SELECT a.by_column::int, a.by_link::int, a.stored::int
               FROM task t, h54_amounts(t.id) a WHERE t.name = 'Hostile'`,
            );
          expect(await amounts()).toEqual({
            by_column: 11,
            by_link: 0,
            stored: 0,
          });
          // The link's insert is the refresh.
          expect(await refusalOf(CATCH_UP)).toBeNull();
          expect(await amounts()).toEqual({
            by_column: 11,
            by_link: 11,
            stored: 11,
          });
        } finally {
          await remove();
        }
      },
      CASE_TIMEOUT,
    );

    // With the event's key to its debit, a debit's delete also updates the
    // event, whose trigger refreshes the Task twice. Slice 7 drops that key:
    // then the link's delete is the only refresh, and it must wait for the
    // History row before it computes.
    it(
      "waits for an open charge of the same Task before it refreshes: a debit deleted beside it stores both, also without the event's key to its debit",
      async () => {
        await db.query(READS_LINK);
        const { definition } = await one<{ definition: string }>(
          `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
           WHERE conname = 'taskEvent_transactionId_fkey'`,
        );
        const [open, other] = [
          new Client({ connectionString: copy.url }),
          new Client({ connectionString: copy.url }),
        ];
        await db.query(
          `ALTER TABLE "taskEvent" DROP CONSTRAINT "taskEvent_transactionId_fkey"`,
        );
        try {
          await Promise.all([open.connect(), other.connect()]);
          await db.query(
            `INSERT INTO task (id, "updatedAt", name, "workspaceId")
             VALUES ('h54-open', now(), 'Open charge', '${WORKSPACE}')`,
          );
          await charge(db, "h54-open", "h54-open-1", 3);
          await charge(db, "h54-open", "h54-open-2", 4);

          const { pid } = (await open.query("SELECT pg_backend_pid() AS pid"))
            .rows[0] as { pid: number };
          await open.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
          await charge(open, "h54-open", "h54-open-3", 5);
          const deleting = other.query(
            `DELETE FROM "Transaction" WHERE id = 'h54-open-2'`,
          );
          for (let tries = 0; ; tries += 1) {
            const { waiting } = await one<{ waiting: number }>(
              `SELECT count(*)::int AS waiting FROM pg_stat_activity
               WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))`,
              [pid],
            );
            if (waiting > 0) break;
            if (tries > 400) throw new Error("The delete did not wait");
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          await open.query("COMMIT");
          await deleting;

          expect(
            await one(
              `SELECT by_link::int, stored::int FROM h54_amounts('h54-open')`,
            ),
          ).toEqual({ by_link: 8, stored: 8 });
        } finally {
          await open.query("ROLLBACK").catch(() => undefined);
          await Promise.all([open.end(), other.end()]);
          await db.query(
            `DELETE FROM task WHERE id = 'h54-open';
             DELETE FROM "Transaction" WHERE id LIKE 'h54-open-%';
             ALTER TABLE "taskEvent" ADD CONSTRAINT "taskEvent_transactionId_fkey" ${definition}`,
          );
        }
      },
      CASE_TIMEOUT,
    );

    it(
      "is right after each of its statements: the amounts agree at every step while the file runs",
      async () => {
        await toMain();
        expect(await steps()).toEqual(EVERY_STEP_AGREES);
        await db.query("TRUNCATE h54_prefix RESTART IDENTITY");
        await db.query(
          "CREATE EVENT TRIGGER h54_after_command ON ddl_command_end EXECUTE FUNCTION h54_after_command()",
        );
        try {
          expect(await refusalOf(READS_LINK)).toBeNull();
        } finally {
          await db.query("DROP EVENT TRIGGER h54_after_command");
        }
        const { rows: after } = await db.query(
          "SELECT command, object, steps FROM h54_prefix ORDER BY at",
        );
        // The file's order: the trigger exists before a body reads the link.
        expect(after).toEqual([
          {
            command: "CREATE FUNCTION",
            object: "sync_history_from_task_event_charge()",
            steps: EVERY_STEP_AGREES,
          },
          {
            command: "CREATE TRIGGER",
            object:
              "history_task_event_charge_sync on public.task_event_charge",
            steps: EVERY_STEP_AGREES,
          },
          {
            command: "CREATE FUNCTION",
            object: "history_task_amount(text)",
            steps: EVERY_STEP_AGREES,
          },
          {
            command: "CREATE FUNCTION",
            object: "sync_history_from_transaction()",
            steps: EVERY_STEP_AGREES,
          },
        ]);
      },
      CASE_TIMEOUT,
    );
  },
);
