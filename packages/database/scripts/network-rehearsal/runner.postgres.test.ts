import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { quote, readCatalog, userSchemas } from "./catalog.js";
import { crossingKeys, move } from "./move.js";
import { guardedUrl, type Move, rehearse } from "./runner.js";

const host = "localhost";
const databaseUrl = process.env.NETWORK_REHEARSAL_TEST_DATABASE_URL;

it.each([
  ["elsewhere", "elsewhere", ""],
  ["look-alike", "localhost.example", ""],
  ["host in user info", "localhost@elsewhere", ""],
  ["query override", host, "?host=elsewhere"],
  ["multiple hosts", "localhost,elsewhere", ""],
  ["encoded host", "%6cocalhost", ""],
  ["pooled host", "branch-pooler.example", ""],
])("refuses a %s URL", (label, hostname, query) => {
  const allow = label === "pooled host" ? hostname : host;
  const user = label === "host in user info" ? "" : "fixture@";
  expect(() =>
    guardedUrl(`postgresql://${user}${hostname}/fixture${query}`, [allow]),
  ).toThrow();
  expect(() =>
    guardedUrl("postgresql://fixture@localhost/fixture", []),
  ).toThrow();
});

describe.skipIf(!databaseUrl)(
  "Network rehearsal on a migrated database",
  () => {
    const prefix = `rehearsal_${randomBytes(5).toString("hex")}`;
    const template = `${prefix}_seed`;
    const databases = new Set<string>();
    let base: URL;
    let admin: Client;
    let output: string;
    let expectedCrossingKeys: (readonly [string, string[], string])[];

    function url(database: string) {
      const result = new URL(base);
      result.pathname = `/${database}`;
      return result.href;
    }

    async function withDatabase<T>(
      database: string,
      run: (db: Client) => Promise<T>,
    ) {
      const db = new Client(url(database));
      await db.connect();
      try {
        return await run(db);
      } finally {
        await db.end();
      }
    }

    async function copy(database: string, source = template) {
      await admin.query(
        `CREATE DATABASE ${quote(database)} TEMPLATE ${quote(source)}`,
      );
      databases.add(database);
      return database;
    }

    beforeAll(async () => {
      base = new URL(guardedUrl(databaseUrl, [host, "127.0.0.1"]));
      output = await mkdtemp(join(tmpdir(), "network-rehearsal-"));
      admin = new Client(url("postgres"));
      await admin.connect();
      await copy(template, decodeURIComponent(base.pathname.slice(1)));
      await withDatabase(template, async (db) => {
        await db.query(`
        SET search_path TO public;
        INSERT INTO "user"(id, name, email, "emailVerified", "createdAt", "updatedAt")
          VALUES ('fixture-user', 'Fixture', 'fixture@example.invalid', false, now(), now());
        INSERT INTO workspace(id, "updatedAt", "userId")
          VALUES ('00000000-0000-4000-8000-000000000040', now(), 'fixture-user');
        INSERT INTO project(id, "updatedAt", "workspaceId", name)
          VALUES ('00000000-0000-4000-8000-000000000041', now(),
            '00000000-0000-4000-8000-000000000040', 'Fixture');
        INSERT INTO task(id, "updatedAt", name, "workspaceId")
          VALUES ('fixture-task', now(), 'Fixture', '00000000-0000-4000-8000-000000000040');
        INSERT INTO "AgentPricing"(id, "updatedAt", "pricingType")
          VALUES ('fixture-pricing', now(), 'FREE');
        INSERT INTO "Agent"(id, "updatedAt", "blockchainIdentifier", name, "lastUptimeCheck",
          "uptimeCount", "uptimeCheckCount", "pricingId", "isShown")
          VALUES ('fixture-agent', now(), 'fixture-agent', 'Fixture', now(), 1, 1, 'fixture-pricing', true);
        INSERT INTO "Transaction"(id, amount, "userId", "updatedAt")
          VALUES ('fixture-transaction', 17, 'fixture-user', now());
        -- Ticket 54: a schedule that follows a Job, a run bound to a turn, a
        -- run change. The three tables move into the Network with the Job.
        -- Tagged as the catch-up and the History backfill leave them.
        INSERT INTO "Job"(id, "updatedAt", "agentId", "agentJobId", "jobType", "workspaceId")
          VALUES ('fixture-job', now(), 'fixture-agent', 'fixture-job', 'FREE',
            '00000000-0000-4000-8000-000000000040');
        UPDATE history SET network = 'mainnet' WHERE kind = 'JOB' AND "entityId" = 'fixture-job';
        INSERT INTO soko_bot(id, "updatedAt", "workspaceId")
          VALUES ('00000000-0000-4000-8000-000000000050', now(),
            '00000000-0000-4000-8000-000000000040');
        INSERT INTO soko_bot_turn(id, "updatedAt", "sokoBotId", "workspaceId", source,
          "clientTurnId", "userMessage", "capabilityNames", "deadlineAt", network)
          VALUES ('00000000-0000-4000-8000-000000000051', now(),
            '00000000-0000-4000-8000-000000000050', '00000000-0000-4000-8000-000000000040',
            'SCHEDULE', 'fixture-turn', 'Fixture', '{}', now(), 'mainnet');
        INSERT INTO soko_bot_schedule(id, "updatedAt", "sokoBotId", "workspaceId", name,
          timezone, "cronExpression", prompt, "nextRunAt", "jobId", network)
          VALUES ('00000000-0000-4000-8000-000000000052', now(),
            '00000000-0000-4000-8000-000000000050', '00000000-0000-4000-8000-000000000040',
            'Fixture', 'UTC', '* * * * *', 'Fixture', now(), 'fixture-job', 'mainnet');
        INSERT INTO soko_bot_schedule_run(id, "updatedAt", "scheduleId", "turnId", "scheduledFor")
          VALUES ('00000000-0000-4000-8000-000000000053', now(),
            '00000000-0000-4000-8000-000000000052', '00000000-0000-4000-8000-000000000051', now());
        INSERT INTO soko_bot_schedule_run_change(id, "updatedAt", "scheduleId", "originalAt")
          VALUES ('00000000-0000-4000-8000-000000000054', now(),
            '00000000-0000-4000-8000-000000000052', now());
      `);
        await db.query("BEGIN");
        expectedCrossingKeys = crossingKeys(
          await readCatalog(db, ["public"]),
        ).map(
          ({ table, details }) =>
            [
              table,
              details.reference?.sourceColumns ?? [],
              details.reference?.table ?? "",
            ] as const,
        );
        await db.query("ROLLBACK");
      });
    });

    async function dropDatabases(names: Iterable<string>) {
      for (const database of names) {
        await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
        databases.delete(database);
      }
    }

    // Only the seeded template is shared. Release each case's clones while
    // its cleanup hook owns them, including when an assertion fails.
    afterEach(() =>
      dropDatabases([...databases].filter((db) => db !== template)),
    );

    afterAll(async () => {
      try {
        await dropDatabases(databases);
      } finally {
        await admin?.end();
        if (output) await rm(output, { force: true, recursive: true });
      }
    });

    async function execute(
      mode: "run" | "rollback",
      database: string,
      directory: string,
      runMove?: Move,
    ) {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        return await rehearse(
          [mode, "--allow-host", base.hostname, "--output-dir", directory],
          url(database),
          { expectedCrossingKeys, historyGate: async () => [], runMove },
        );
      } finally {
        log.mockRestore();
      }
    }

    async function prepareSmokeFixture(database: string) {
      await withDatabase(database, (db) =>
        db.query(`
      -- The production skeleton intentionally keeps the legacy bodies.
      -- These qualified fixture bodies let the positive control reach all writes.
      CREATE OR REPLACE FUNCTION public.sync_history_from_task_event() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM shared.task; RETURN NULL; END $$;
      CREATE OR REPLACE FUNCTION public.sync_history_from_transaction() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM shared."user"; RETURN NULL; END $$;
      CREATE OR REPLACE FUNCTION public.sync_history_from_task_event_charge() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM shared."taskEvent"; RETURN NULL; END $$;
      CREATE OR REPLACE FUNCTION public.sync_history_from_job() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM shared.project; RETURN NULL; END $$;
      CREATE OR REPLACE FUNCTION public.sync_history_from_job_event() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM mainnet."Job"; RETURN NULL; END $$;
      CREATE OR REPLACE FUNCTION public.sync_history_from_job_input() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM mainnet."jobEvent"; RETURN NULL; END $$;
      CREATE OR REPLACE FUNCTION public.sync_history_from_job_purchase() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM mainnet."Job"; RETURN NULL; END $$;
      DO $$ BEGIN
        EXECUTE replace(pg_get_functiondef('public.enforce_job_project_workspace_placement()'::regprocedure),
          'FROM "project"', 'FROM shared."project"');
      END $$;
    `),
      );
    }

    it("passes the seeded move, exercises the writes, and reverses to the original catalog", async () => {
      const database = await copy(`${prefix}_clean`);
      await prepareSmokeFixture(database);
      const directory = join(output, "clean");
      expect(await execute("run", database, directory)).toBe(0);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(
        report.match(
          /INSERT, UPDATE and DELETE succeeded and were rolled back/g,
        ),
      ).toHaveLength(12);
      expect(report).toMatch(
        /successful probe firing for 8 of \d+ original user triggers/,
      );
      for (const network of ["mainnet", "preprod"]) {
        expect(report).toContain(
          `"${network}"."task_event_charge"."history_task_event_charge_sync" | Covered: 6/6`,
        );
      }
      expect(report).toContain(
        '"mainnet"."Job"."job_project_workspace_placement" | Covered: 4/4',
      );
      expect(report).toContain(
        '"mainnet"."jobInput"."history_job_input_sync" | Covered: 6/6',
      );
      expect(report).toContain(
        '"preprod"."jobInput"."history_job_input_sync" | NOT CHECKED:',
      );
      for (const gate of [
        "Each Network's task_event_charge CHECK accepts only its own tag | PASS",
        "Each Network's soko_bot_delegation_job CHECK accepts only its own tag | PASS",
        "Preprod is empty | PASS",
        "Orphans on catalogued keys | PASS",
        "Preprod-tagged Soko Bot schedules | PASS",
      ]) {
        expect(report).toContain(gate);
      }
      // Ticket 54: the schedule, its run and its run change are Mainnet's,
      // its key to the Job points into Mainnet, and Preprod's copies are
      // empty with keys of their own.
      await withDatabase(database, async (db) => {
        const { rows: counts } = await db.query(`
          SELECT
            (SELECT count(*)::int FROM mainnet.soko_bot_schedule WHERE "jobId" = 'fixture-job') AS mainnet_schedules,
            (SELECT count(*)::int FROM mainnet.soko_bot_schedule_run WHERE "turnId" IS NOT NULL) AS mainnet_runs,
            (SELECT count(*)::int FROM mainnet.soko_bot_schedule_run_change) AS mainnet_changes,
            (SELECT count(*)::int FROM preprod.soko_bot_schedule) AS preprod_schedules,
            (SELECT count(*)::int FROM preprod.soko_bot_schedule_run) AS preprod_runs,
            (SELECT count(*)::int FROM preprod.soko_bot_schedule_run_change) AS preprod_changes
        `);
        expect(counts).toEqual([
          {
            mainnet_schedules: 1,
            mainnet_runs: 1,
            mainnet_changes: 1,
            preprod_schedules: 0,
            preprod_runs: 0,
            preprod_changes: 0,
          },
        ]);
        const { rows: keys } = await db.query(`
          SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent
          FROM pg_constraint WHERE conname = 'soko_bot_schedule_jobId_fkey'
          ORDER BY conrelid::regclass::text COLLATE "C"
        `);
        expect(keys).toEqual([
          { child: "mainnet.soko_bot_schedule", parent: 'mainnet."Job"' },
          { child: "preprod.soko_bot_schedule", parent: 'preprod."Job"' },
        ]);
      });
      expect(await execute("rollback", database, directory)).toBe(0);
      expect(
        await readFile(join(directory, "catalog.rollback.json"), "utf8"),
      ).toEqual(await readFile(join(directory, "catalog.before.json"), "utf8"));
    }, 15_000);

    it.each([
      [
        "row",
        'UPDATE shared."user" SET "firstName" = \'Changed\'',
        /Rows and checksum "shared"\."user" \| FAIL/,
      ],
      [
        "money",
        'UPDATE mainnet."Transaction" SET amount = amount + 1',
        /Transaction credits \| FAIL/,
      ],
      [
        "catalog",
        'DROP INDEX mainnet."jobEvent_jobId_status_idx"',
        /index mainnet.jobEvent.jobEvent_jobId_status_idx \| FAIL/,
      ],
      [
        "ACL",
        'GRANT SELECT ON shared."user" TO PUBLIC',
        /table shared.user \| FAIL/,
      ],
      [
        "procedure",
        "CREATE PROCEDURE shared.fixture_procedure() LANGUAGE SQL AS 'SELECT 1'",
        /unsupported procedure shared\.fixture_procedure\(\) \| FAIL/,
      ],
      [
        "wrong_literal",
        `ALTER TABLE preprod.task_event_charge DROP CONSTRAINT task_event_charge_network_check,
          ADD CONSTRAINT task_event_charge_network_check CHECK (network = 'mainnet')`,
        /Each Network's task_event_charge CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 1, shared_tags = 1/,
      ],
      [
        "missing_check",
        "ALTER TABLE mainnet.task_event_charge DROP CONSTRAINT task_event_charge_network_check",
        /Each Network's task_event_charge CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 1, shared_tags = 1/,
      ],
      [
        "widening_collation",
        // The CHECK's text stays the same; the column's collation equates
        // the two tags (PostgreSQL 18 refuses it while the key exists).
        `CREATE COLLATION shared.fault_same (provider = icu, locale = 'und',
           deterministic = false, rules = '&m=p=n=r=a &e=i=o &t=d');
         ALTER TABLE mainnet.task_event_charge
           DROP CONSTRAINT "task_event_charge_taskEventId_network_fkey",
           ALTER COLUMN network TYPE text COLLATE shared.fault_same`,
        /Each Network's task_event_charge CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 0, shared_tags = 1/,
      ],
      [
        "preprod_link",
        `INSERT INTO shared."taskEvent"(id, "updatedAt", "taskId", network)
           VALUES ('fault-event', now(), 'fixture-task', 'preprod');
         INSERT INTO preprod."Transaction"(id, amount, "updatedAt") VALUES ('fault-debit', -1, now());
         INSERT INTO preprod.task_event_charge("taskEventId", network, "transactionId")
           VALUES ('fault-event', 'preprod', 'fault-debit')`,
        /Preprod is empty \| FAIL \| Expected zero\. nonempty_preprod_tables = 2/,
      ],
      [
        "two_column_orphan",
        // The event exists, untagged: only both of the key's columns show the
        // link has no parent. The keys are skipped for this insert alone.
        `INSERT INTO shared."taskEvent"(id, "updatedAt", "taskId")
           VALUES ('fault-untagged', now(), 'fixture-task');
         SET LOCAL session_replication_role = replica;
         INSERT INTO mainnet.task_event_charge("taskEventId", network, "transactionId")
           VALUES ('fault-untagged', 'mainnet', 'fixture-transaction');
         SET LOCAL session_replication_role = origin`,
        /Orphans on catalogued keys \| FAIL \| Expected zero\. orphan_rows = 1/,
      ],
      [
        "preprod_refresh",
        // Preprod's copy of the link trigger's function refreshing a Task:
        // only Mainnet's links count towards a Task's amount.
        `CREATE OR REPLACE FUNCTION preprod.sync_history_from_task_event_charge() RETURNS trigger
           LANGUAGE plpgsql AS $$ BEGIN PERFORM shared.upsert_history_task('fixture-task'); RETURN NULL; END $$`,
        /function preprod\.sync_history_from_task_event_charge\(\) \| FAIL/,
      ],
      [
        "nonempty_charge_clone",
        // Before Preprod's CHECK gets its literal: the move refuses.
        `SET LOCAL session_replication_role = replica;
         INSERT INTO preprod.task_event_charge("taskEventId", network, "transactionId")
           VALUES ('fault-event', 'mainnet', 'fault-debit');
         SET LOCAL session_replication_role = origin`,
        /Preprod's task_event_charge is not empty: its CHECK literal is set only on the empty copy\./,
        "SELECT EXISTS (SELECT FROM preprod.task_event_charge) AS occupied",
      ],
      [
        "job_wrong_literal",
        `ALTER TABLE preprod.soko_bot_delegation_job DROP CONSTRAINT soko_bot_delegation_job_network_check,
          ADD CONSTRAINT soko_bot_delegation_job_network_check CHECK (network = 'mainnet')`,
        /Each Network's soko_bot_delegation_job CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 1, shared_tags = 1/,
      ],
      [
        "job_missing_check",
        "ALTER TABLE mainnet.soko_bot_delegation_job DROP CONSTRAINT soko_bot_delegation_job_network_check",
        /Each Network's soko_bot_delegation_job CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 1, shared_tags = 1/,
      ],
      [
        "nonempty_job_clone",
        // Before Preprod's CHECK gets its literal: the move refuses.
        `SET LOCAL session_replication_role = replica;
         INSERT INTO preprod.soko_bot_delegation_job("delegationId", network, "jobId")
           VALUES ('00000000-0000-7000-8000-000000000001', 'mainnet', 'fault-job');
         SET LOCAL session_replication_role = origin`,
        /Preprod's soko_bot_delegation_job is not empty: its CHECK literal is set only on the empty copy\./,
        "SELECT EXISTS (SELECT FROM preprod.soko_bot_delegation_job) AS occupied",
      ],
    ])(
      "detects a %s fault injected just before commit",
      async (kind, fault, failure, at = "COMMIT") => {
        const database = await copy(`${prefix}_${kind.toLowerCase()}`);
        const directory = join(output, kind);
        let injected = false;
        const corruptMove: Move = (db, time, mode, log, runId) =>
          move(
            new Proxy(db, {
              get(target, key, receiver) {
                if (key !== "query") return Reflect.get(target, key, receiver);
                return async (sql: string, values?: unknown[]) => {
                  if (sql === at) {
                    await db.query(
                      `SET LOCAL search_path TO mainnet, shared, public; ${fault}`,
                    );
                    injected = true;
                  }
                  return db.query(sql, values);
                };
              },
            }),
            time,
            mode,
            log,
            runId,
          );
        expect(await execute("run", database, directory, corruptMove)).toBe(1);
        expect(injected).toBe(true);
        expect(await readFile(join(directory, "report.md"), "utf8")).toMatch(
          failure,
        );
      },
      15_000,
    );

    // Ticket 54: every schedule of today's layout lands in Mainnet's table.
    // A Preprod-tagged one stops the rehearsal before the move, and inside
    // the move before commit.
    it("refuses a Preprod-tagged schedule before the move", async () => {
      const database = await copy(`${prefix}_preprod_schedule`);
      await prepareSmokeFixture(database);
      await withDatabase(database, (db) =>
        db.query(`UPDATE public.soko_bot_schedule SET network = 'preprod'`),
      );
      const directory = join(output, "preprod-schedule");
      expect(await execute("run", database, directory)).toBe(1);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(report).toContain(
        "Preprod-tagged Soko Bot schedules | FAIL | Expected zero. preprod_soko_bot_schedules = 1",
      );
      expect(report).toContain("Pre-move gates failed. The move did not run.");
    }, 15_000);

    it("refuses a Preprod-tagged schedule in Mainnet's table before commit", async () => {
      const database = await copy(`${prefix}_preprod_schedule_commit`);
      await prepareSmokeFixture(database);
      const directory = join(output, "preprod-schedule-commit");
      let injected = false;
      const corruptMove: Move = (db, time, mode, log, runId) =>
        move(
          new Proxy(db, {
            get(target, key, receiver) {
              if (key !== "query") return Reflect.get(target, key, receiver);
              return async (sql: string, values?: unknown[]) => {
                if (
                  typeof sql === "string" &&
                  sql.includes("preprod_soko_bot_schedules")
                ) {
                  await db.query(
                    `UPDATE mainnet.soko_bot_schedule SET network = 'preprod'`,
                  );
                  injected = true;
                }
                return db.query(sql, values);
              };
            },
          }),
          time,
          mode,
          log,
          runId,
        );
      expect(await execute("run", database, directory, corruptMove)).toBe(1);
      expect(injected).toBe(true);
      // The move rolls back and names the gate.
      expect(await readFile(join(directory, "report.md"), "utf8")).toContain(
        "Move schemas | FAIL | Preprod-tagged Soko Bot schedules: Expected zero. preprod_soko_bot_schedules = 1",
      );
    }, 15_000);

    it("reports the legacy trigger failures and the skipped writes", async () => {
      const database = await copy(`${prefix}_legacy`);
      const directory = join(output, "legacy");
      expect(await execute("run", database, directory)).toBe(1);
      expect(await readFile(join(directory, "report.md"), "utf8")).toMatch(
        /Trigger write smoke[^\n]*\| FAIL \| INSERT: operation failed \[\w+\]\. NOT CHECKED: UPDATE, DELETE/,
      );
    }, 15_000);

    it("fails when the Job input trigger cannot resolve the Job on the login path", async () => {
      const database = await copy(`${prefix}_job_input`);
      await prepareSmokeFixture(database);
      await withDatabase(database, (db) =>
        db.query(`
        CREATE OR REPLACE FUNCTION public.sync_history_from_job_input() RETURNS trigger
          LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 FROM "Job"; RETURN NULL; END $$;
      `),
      );
      const directory = join(output, "job-input");
      expect(await execute("run", database, directory)).toBe(1);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(report).toContain(
        'login path, mainnet.Job | FAIL | INSERT "mainnet"."jobInput": operation failed [42P01]',
      );
      expect(report).toContain(
        '"mainnet"."jobInput"."history_job_input_sync" | NOT CHECKED: 3/6',
      );
    }, 15_000);

    it.each([
      ["foreign", "COMMENT ON SCHEMA mainnet IS NULL"],
      ["drift", 'GRANT SELECT ON shared."user" TO PUBLIC'],
    ])(
      "refuses a reverse with %s catalog evidence",
      async (kind, fault) => {
        const database = await copy(`${prefix}_${kind}`);
        await prepareSmokeFixture(database);
        const directory = join(output, kind);
        expect(await execute("run", database, directory)).toBe(0);
        if (kind === "foreign") {
          // The fixture must reappear at the same URL with a different database
          // OID. Keep the original as the template and account for both names
          // in cleanup even if creating its replacement fails.
          const original = `${prefix}_original`;
          databases.add(original);
          await admin.query(
            `ALTER DATABASE ${quote(database)} RENAME TO ${quote(original)}`,
          );
          await copy(database, original);
        }
        await withDatabase(database, (db) => db.query(fault));
        expect(await execute("rollback", database, directory)).toBe(1);
        expect(
          await readFile(join(directory, "rollback-report.md"), "utf8"),
        ).toContain("Move marker or catalog digest differs");
        expect(await withDatabase(database, userSchemas)).toEqual([
          "mainnet",
          "preprod",
          "public",
          "shared",
        ]);
      },
      15_000,
    );
  },
);
