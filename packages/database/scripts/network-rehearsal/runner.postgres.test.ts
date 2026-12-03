import { randomBytes, randomUUID } from "node:crypto";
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
import {
  type CatalogObject,
  quote,
  RehearsalError,
  readCatalog,
  userSchemas,
} from "./catalog.js";
import {
  applicationRoles,
  enforced,
  type LinkBinding,
  linkBinding,
  linkNetworkCheckGate,
  linkParents,
  linkTables,
  orphanGate,
  summarizeTable,
  validatedKeysGate,
  writeSmoke,
} from "./checks.js";
import { crossingKeys, move, recordTiming } from "./move.js";
import { guardedUrl, type Move, rehearse } from "./runner.js";
import { type ProbeSet, writeProbes } from "./write-probes.js";

const host = "localhost";
const databaseUrl = process.env.NETWORK_REHEARSAL_TEST_DATABASE_URL;

it.each([
  ["elsewhere", "elsewhere", ""],
  ["look-alike", "localhost.example", ""],
  ["host in user info", "localhost:fixture@elsewhere", ""],
  ["query override", host, "?host=elsewhere"],
  ["multiple hosts", "localhost,elsewhere", ""],
  ["encoded host", "%6cocalhost", ""],
  ["pooled host", "branch-pooler.example", ""],
])("refuses a %s URL", (label, hostname, query) => {
  const allow = label === "pooled host" ? hostname : host;
  const user = label === "host in user info" ? "" : "fixture:fixture@";
  expect(() =>
    guardedUrl(`postgresql://${user}${hostname}/fixture${query}`, [allow]),
  ).toThrow();
  expect(() =>
    guardedUrl("postgresql://fixture:fixture@localhost/fixture", []),
  ).toThrow();
});

describe.skipIf(!databaseUrl)(
  "Network rehearsal on a migrated database",
  () => {
    const prefix = `rehearsal_${randomBytes(5).toString("hex")}`;
    const template = `${prefix}_seed`;
    const databases = new Set<string>();
    const roles = new Set<string>();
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
      const port = new URL(databaseUrl!).port || "5432";
      base = new URL(
        guardedUrl(databaseUrl, [`${host}:${port}`, `127.0.0.1:${port}`]),
      );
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
      dropDatabases(
        [...databases].filter(
          (db) => db !== template && !db.startsWith(`${prefix}_moved_`),
        ),
      ),
    );

    afterAll(async () => {
      try {
        await dropDatabases(databases);
        for (const role of roles) {
          await admin.query(`DROP ROLE IF EXISTS ${quote(role)}`);
        }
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
      options: { roles?: string[]; probes?: () => ProbeSet } = {},
    ) {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        return await rehearse(
          [
            mode,
            "--allow-host",
            base.host,
            "--output-dir",
            directory,
            ...(mode === "run"
              ? (options.roles ?? []).flatMap((role) => ["--app-role", role])
              : []),
          ],
          url(database),
          {
            expectedCrossingKeys,
            historyGate: async () => [],
            runMove,
            probes: options.probes,
          },
        );
      } finally {
        log.mockRestore();
      }
    }

    // The positive control: every trigger function keeps the write's effect
    // (RETURN OLD for DELETE, RETURN NEW otherwise; AFTER and statement
    // triggers ignore the value). Found by OID in pg_trigger, applied before
    // the move so the catalog comparison still sees equal bodies. A function
    // that refuses every write it fires on keeps its real body.
    async function prepareSmokeFixture(
      database: string,
      keep = ["soko_bot_admin_action_append_only"],
    ) {
      await withDatabase(database, async (db) => {
        const { rows } = await db.query<{ fn: string }>(
          `SELECT DISTINCT t.tgfoid::regprocedure::text AS fn
           FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
           WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
             AND t.tgname <> ALL($1)`,
          [keep],
        );
        for (const { fn } of rows) {
          await db.query(`CREATE OR REPLACE FUNCTION ${fn} RETURNS trigger LANGUAGE plpgsql
            AS $$ BEGIN IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$`);
        }
      });
    }

    const probeKeys = (set: ProbeSet) =>
      set.probes
        .flatMap(({ schema, table, triggers }) =>
          triggers.map(({ name }) => `${schema}.${table}.${name}`),
        )
        .toSorted();

    async function triggerKeys(database: string) {
      return withDatabase(database, async (db) =>
        (
          await db.query<{ key: string }>(`
            SELECT n.nspname || '.' || c.relname || '.' || t.tgname AS key
            FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE NOT t.tgisinternal AND n.nspname IN ('shared', 'mainnet', 'preprod')
            `)
        ).rows
          .map(({ key }) => key)
          .toSorted(),
      );
    }

    it("audits the surviving charge link to its tagged Task event", async () => {
      await withDatabase(template, async (db) => {
        await db.query("BEGIN");
        try {
          const keys = crossingKeys(await readCatalog(db, ["public"]));
          const eventKey = keys.filter(
            ({ table, name }) =>
              table === "taskEvent" && name === "taskEvent_transactionId_fkey",
          );
          expect(eventKey).toHaveLength(0);
          const linkKey = keys.filter(
            ({ name }) => name === "task_event_charge_taskEventId_network_fkey",
          );
          expect(linkKey).toHaveLength(1);
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            'INSERT INTO task_event_charge ("taskEventId", network, "transactionId") VALUES ($1,$2,$3)',
            ["absent-event", "mainnet", "fixture-transaction"],
          );
          expect(await orphanGate(db, linkKey)).toMatchObject({
            pass: false,
            detail: "Expected zero. orphan_rows = 1",
          });
        } finally {
          await db.query("ROLLBACK");
        }
      });
    });

    it("passes the seeded move, exercises the writes, and reverses to the original catalog", async () => {
      const database = await copy(`${prefix}_clean`);
      await prepareSmokeFixture(database);
      const directory = join(output, "clean");
      expect(await execute("run", database, directory)).toBe(0);
      const report = await readFile(join(directory, "report.md"), "utf8");
      // One probe transaction per role and search path.
      expect(
        report.match(/probe writes ran in savepoints and were rolled back/g),
      ).toHaveLength(2);
      expect(report).toMatch(
        /every planned firing for (\d+) of \1 original user triggers and (\d+) of \2 Preprod copies/,
      );
      expect(report).toContain(
        "every planned firing for 52 of 52 original user triggers and 11 of 11 Preprod copies",
      );
      for (const network of ["mainnet", "preprod"]) {
        expect(report).toContain(
          `"${network}"."task_event_charge"."history_task_event_charge_sync" | Covered: 6/6`,
        );
      }
      expect(report).toContain("Every user trigger fired as planned | PASS");
      expect(report).toContain("Role memberships | PASS");
      expect(report).toContain(
        '"mainnet"."Job"."job_project_workspace_placement" | Covered: 4/4',
      );
      expect(report).toContain(
        '"mainnet"."jobInput"."history_job_input_sync" | Covered: 6/6',
      );
      expect(report).toContain(
        '"preprod"."jobInput"."history_job_input_sync" | Covered: 6/6',
      );
      expect(report).toContain(
        '"shared"."soko_bot_admin_action"."soko_bot_admin_action_append_only" | Covered: 2/2',
      );
      expect(report).not.toMatch(/NOT CHECKED: No write probe/);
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
        /Each Network's task_event_charge CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 1, invalid_checks = 0, unsafe_checks = 0/,
      ],
      [
        "missing_check",
        "ALTER TABLE mainnet.task_event_charge DROP CONSTRAINT task_event_charge_network_check",
        /Each Network's task_event_charge CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 1, invalid_checks = 1, unsafe_checks = 0/,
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
        /Each Network's task_event_charge CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 0, invalid_checks = 0, unsafe_checks = 1/,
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
        /Each Network's soko_bot_delegation_job CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 1, invalid_checks = 0, unsafe_checks = 0/,
      ],
      [
        "job_missing_check",
        "ALTER TABLE mainnet.soko_bot_delegation_job DROP CONSTRAINT soko_bot_delegation_job_network_check",
        /Each Network's soko_bot_delegation_job CHECK accepts only its own tag \| FAIL \| Expected zero\. missing_tables = 0, wrong_checks = 1, invalid_checks = 1, unsafe_checks = 0/,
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
      const report = await readFile(join(directory, "report.md"), "utf8");
      // The legacy bodies read unqualified names: SQLSTATE only, no server text.
      expect(report).toMatch(
        /Trigger write smoke[^\n]*\| FAIL \| Create parent rows: operation failed \[\w+\]\./,
      );
      expect(report).toMatch(
        /NOT CHECKED: the parent rows or the probe session failed/,
      );
      expect(report).not.toMatch(/relation/);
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
        'login path | FAIL | insert "mainnet"."jobInput": operation failed [42P01]',
      );
      // The schema path resolves the Job: three of the six planned firings.
      expect(report).toContain(
        '"mainnet"."jobInput"."history_job_input_sync" | FAIL: fired 3 of 6',
      );
      // The failed write is rolled back to its savepoint: later tables still run.
      expect(report).toContain(
        '"mainnet"."jobPurchase"."history_job_purchase_sync" | Covered: 6/6',
      );
    }, 15_000);

    const smokeRow = (report: string, trigger: string) =>
      report.split("\n").find((line) => line.startsWith(`| ${trigger} `));

    it("has one probe for every user trigger of the moved database", async () => {
      const database = await copy(`${prefix}_inventory`);
      await prepareSmokeFixture(database);
      expect(await execute("run", database, join(output, "inventory"))).toBe(0);
      expect(probeKeys(writeProbes())).toEqual(await triggerKeys(database));
    }, 15_000);

    it.each([
      [
        "a trigger without a probe",
        `CREATE FUNCTION public.t_extra_fn() RETURNS trigger LANGUAGE plpgsql
           AS $$ BEGIN RETURN NEW; END $$;
         CREATE TRIGGER t_extra BEFORE INSERT ON task
           FOR EACH ROW EXECUTE FUNCTION public.t_extra_fn()`,
        /No probe for "shared"\."task"\."t_extra"/,
      ],
      [
        "a probe without its trigger",
        "DROP TRIGGER calendar_contact_invalidation ON contact",
        /Probe for a trigger that does not exist: "shared"\."contact"\."calendar_contact_invalidation"/,
      ],
    ])(
      "fails the report with %s",
      async (kind, fault, failure) => {
        const database = await copy(`${prefix}_${kind.replaceAll(" ", "_")}`);
        await prepareSmokeFixture(database);
        await withDatabase(database, (db) => db.query(fault));
        const directory = join(output, kind);
        expect(await execute("run", database, directory)).toBe(1);
        expect(await readFile(join(directory, "report.md"), "utf8")).toMatch(
          failure,
        );
      },
      15_000,
    );

    it("fails a trigger whose WHEN clause the probe values do not meet", async () => {
      const database = await copy(`${prefix}_when`);
      await prepareSmokeFixture(database);
      const directory = join(output, "when");
      const probes = () => {
        const set = writeProbes();
        const task = set.probes.find(({ table }) => table === "task")!;
        const move = task.writes.find(({ name }) => name === "move_project")!;
        // The Project does not change, so the WHEN clauses on it are false.
        move.statement.text = move.statement.text
          .replace('"projectId" = $1', '"projectId" = "projectId"')
          .replace("$2", "$1");
        move.statement.values = move.statement.values.slice(1);
        return set;
      };
      expect(
        await execute("run", database, directory, undefined, { probes }),
      ).toBe(1);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(
        smokeRow(report, '"shared"."task"."task_alias_old_number"'),
      ).toContain(
        "FAIL: fired 0 times, not 1, for move_project under role 1, login path",
      );
      expect(report).toMatch(/# Network rehearsal — FAIL/);
    }, 15_000);

    it("fails a trigger that is disabled", async () => {
      const database = await copy(`${prefix}_disabled`);
      await prepareSmokeFixture(database);
      // Disabled before the move, so the catalog comparison stays equal.
      await withDatabase(database, (db) =>
        db.query(
          "ALTER TABLE contact DISABLE TRIGGER calendar_contact_invalidation",
        ),
      );
      const directory = join(output, "disabled");
      expect(await execute("run", database, directory)).toBe(1);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(
        smokeRow(report, '"shared"."contact"."calendar_contact_invalidation"'),
      ).toContain("FAIL: the trigger is absent or disabled");
    }, 15_000);

    it("fails a trigger that fires more often than planned", async () => {
      const database = await copy(`${prefix}_twice`);
      await prepareSmokeFixture(database);
      // The first call writes the row again, which fires the trigger a second time.
      await withDatabase(database, (db) =>
        db.query(`CREATE OR REPLACE FUNCTION public.invalidate_calendar_for_contact_change()
          RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            IF pg_trigger_depth() = 1 AND TG_OP <> 'DELETE' THEN
              UPDATE shared.contact SET "updatedAt" = "updatedAt" WHERE id = NEW.id;
            END IF;
            RETURN NULL; END $$`),
      );
      const directory = join(output, "twice");
      expect(await execute("run", database, directory)).toBe(1);
      expect(
        smokeRow(
          await readFile(join(directory, "report.md"), "utf8"),
          '"shared"."contact"."calendar_contact_invalidation"',
        ),
      ).toContain(
        "FAIL: fired 2 times, not 1, for insert under role 1, login path",
      );
    }, 15_000);

    it("fails a trigger that did not fire on one search path although extra firings on another make the sum right", async () => {
      const database = await copy(`${prefix}_offset`);
      await prepareSmokeFixture(database);
      // Zero firings on the login path; on the schema path every write also
      // updates a side row, which fires the trigger a second time: 0 + 6 = 6.
      await withDatabase(database, (db) =>
        db.query(`
          INSERT INTO contact(id, "workspaceId", name, "updatedAt")
            VALUES ('00000000-0000-4000-8000-000000000042',
              '00000000-0000-4000-8000-000000000040', 'Side', now());
          CREATE OR REPLACE FUNCTION public.invalidate_calendar_for_contact_change()
            RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
              IF pg_trigger_depth() = 1 THEN
                UPDATE shared.contact SET "updatedAt" = "updatedAt"
                  WHERE id = '00000000-0000-4000-8000-000000000042';
              END IF;
              RETURN NULL; END $$;
          DROP TRIGGER calendar_contact_invalidation ON contact;
          CREATE TRIGGER calendar_contact_invalidation
            AFTER INSERT OR DELETE OR UPDATE ON contact FOR EACH ROW
            WHEN (current_setting('search_path') = '"shared"')
            EXECUTE FUNCTION public.invalidate_calendar_for_contact_change()`),
      );
      const directory = join(output, "offset");
      expect(await execute("run", database, directory)).toBe(1);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(
        smokeRow(report, '"shared"."contact"."calendar_contact_invalidation"'),
      ).toMatch(/FAIL: fired 0 times, not 1, for .* under role 1, login path/);
      expect(report).toMatch(
        /Trigger probe "shared"."contact"."calendar_contact_invalidation"/,
      );
    }, 15_000);

    it("refuses the append-only write only with its trigger enabled", async () => {
      const database = await copy(`${prefix}_append_only`);
      // Every function, the refusing one included, passes the write through.
      await prepareSmokeFixture(database, []);
      const directory = join(output, "append-only");
      expect(await execute("run", database, directory)).toBe(1);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(report).toContain(
        'update "shared"."soko_bot_admin_action": accepted with the trigger enabled.',
      );
      expect(
        smokeRow(
          report,
          '"shared"."soko_bot_admin_action"."soko_bot_admin_action_append_only"',
        ),
      ).toContain("FAIL: fired 0 of 2");
    }, 15_000);

    it("fails when the append-only write is refused with its trigger disabled too", async () => {
      const database = await copy(`${prefix}_refused_twice`);
      await prepareSmokeFixture(database);
      // A constraint refuses the probe's write whatever the trigger does.
      await withDatabase(database, (db) =>
        db.query(
          "ALTER TABLE soko_bot_admin_action ADD CONSTRAINT fixture_reason CHECK (reason = 'Probe')",
        ),
      );
      const directory = join(output, "refused-twice");
      expect(await execute("run", database, directory)).toBe(1);
      expect(await readFile(join(directory, "report.md"), "utf8")).toContain(
        'update "shared"."soko_bot_admin_action": refused also with the trigger disabled.',
      );
    }, 15_000);

    it("marks every trigger NOT CHECKED when the role cannot count calls", async () => {
      const database = await copy(`${prefix}_plain`);
      await prepareSmokeFixture(database);
      expect(await execute("run", database, join(output, "plain"))).toBe(0);
      const role = `${prefix}_plain`;
      const password = randomBytes(24).toString("hex");
      await admin.query(
        `CREATE ROLE ${quote(role)} LOGIN PASSWORD '${password}'`,
      );
      roles.add(role);
      const asPlain = new URL(url(database));
      asPlain.username = role;
      asPlain.password = password;
      const plain = new Client({ connectionString: asPlain.href });
      await plain.connect();
      try {
        const { checks, evidence } = await writeSmoke(
          plain,
          await applicationRoles(plain, []),
        );
        expect(checks.some(({ pass }) => pass)).toBe(false);
        expect(checks[0].detail).toContain(
          "NOT CHECKED: PostgreSQL cannot count function calls for this role",
        );
        expect(evidence.size).toBe((await triggerKeys(database)).length);
        for (const entry of evidence.values()) {
          expect(entry.notChecked).toContain("cannot count function calls");
        }
      } finally {
        await plain.end();
      }
    }, 15_000);

    describe("role memberships", () => {
      const grant = (database: string, sql: string, runMove = false) => {
        if (!runMove) return withDatabase(database, (db) => db.query(sql));
        const injected: Move = async (db, time, mode, log, runId) => {
          const result = await move(db, time, mode, log, runId);
          await db.query(sql);
          return result;
        };
        return injected;
      };
      async function membership(sql: string, before = "", name = "member") {
        const [app, other] = [
          `${prefix}_${name}_app`,
          `${prefix}_${name}_other`,
        ];
        for (const role of [app, other]) {
          await admin.query(`CREATE ROLE ${quote(role)} LOGIN`);
          roles.add(role);
        }
        const database = await copy(`${prefix}_${name}`);
        if (before)
          await grant(
            database,
            before
              .replaceAll("$app", quote(app))
              .replaceAll("$other", quote(other)),
          );
        const directory = join(output, name);
        const exit = await execute(
          "run",
          database,
          directory,
          grant(
            database,
            sql
              .replaceAll("$app", quote(app))
              .replaceAll("$other", quote(other)),
            true,
          ) as Move,
          { roles: [app] },
        );
        return {
          exit,
          app,
          other,
          report: await readFile(join(directory, "report.md"), "utf8"),
        };
      }

      it("fails when a role is granted to a selected role after the move", async () => {
        const { exit, app, other, report } = await membership(
          "GRANT $other TO $app",
          "",
          "grant",
        );
        expect(exit).toBe(1);
        expect(report).toContain(
          `Role membership changed. added: ${other} granted to ${app} by `,
        );
      });

      it("fails when an option of a membership changes", async () => {
        const { exit, app, other, report } = await membership(
          "GRANT $other TO $app WITH INHERIT FALSE",
          "GRANT $other TO $app WITH INHERIT TRUE",
          "option",
        );
        expect(exit).toBe(1);
        expect(report).toContain(`changed: ${other} granted to ${app} by `);
        expect(report).toMatch(/inherit true[^;]*became[^;]*inherit false/);
      });

      it("passes when no membership changes", async () => {
        const { report } = await membership(
          "SELECT 1",
          "GRANT $other TO $app",
          "same",
        );
        expect(report).toMatch(
          /\| Role memberships \| PASS \| Equal before and after: [^|]*granted to/,
        );
      });
    });

    it("commits nothing", async () => {
      const database = await copy(`${prefix}_commit`);
      await prepareSmokeFixture(database);
      expect(await execute("run", database, join(output, "commit"))).toBe(0);
      await withDatabase(database, async (db) => {
        const tables = async () => {
          const { rows } = await db.query<{ schema: string; name: string }>(`
            SELECT schemaname AS schema, tablename AS name FROM pg_catalog.pg_tables
            WHERE schemaname IN ('shared', 'mainnet', 'preprod') ORDER BY 1, 2`);
          const summaries: Record<string, unknown> = {};
          for (const { schema, name } of rows) {
            summaries[`${schema}.${name}`] = await summarizeTable(db, {
              schema,
              name,
            } as CatalogObject);
          }
          return summaries;
        };
        const before = await tables();
        const { checks } = await writeSmoke(db, await applicationRoles(db, []));
        expect(checks.every(({ pass }) => pass)).toBe(true);
        expect(await tables()).toEqual(before);
      });
    }, 30_000);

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

    // The split database as CI builds it for this file: moved, with no record.
    describe.each(linkTables)(
      "Both link CHECKs accept precisely one own tag: %s",
      (link) => {
        const moved = `${prefix}_moved_${link}`;
        // A copy of a database keeps every OID, so one binding fits them all.
        let trusted: LinkBinding;
        beforeAll(async () => {
          await copy(moved);
          await withDatabase(moved, async (db) => {
            await db.query("SET search_path = pg_catalog");
            await move(db, recordTiming([]), "move", () => {}, randomUUID());
            trusted = await linkBinding(db, link);
          });
        }, 60_000);
        const parent = `shared.${quote(linkParents[link].table)}`;
        const parentKey = (network: string) =>
          `conrelid = '${network}.${link}'::regclass AND confrelid = '${parent}'::regclass`;
        // Preprod's copy is empty: any key on it validates.
        const rekey = (columns: string) =>
          `DO $$ DECLARE k record; BEGIN
             SELECT conname INTO k FROM pg_catalog.pg_constraint WHERE ${parentKey("preprod")};
             EXECUTE format('ALTER TABLE preprod.${link} DROP CONSTRAINT %I', k.conname);
           END $$;
           ${columns && `ALTER TABLE preprod.${link} ADD FOREIGN KEY ${columns}`}`;
        const own = quote(linkParents[link].columns[0]);
        const spare = link === "task_event_charge" ? "text" : "uuid";
        const check = `${link}_network_check`;
        const replace = (network: string, definition: string) =>
          `ALTER TABLE ${network}.${link} DROP CONSTRAINT ${check},
             ADD CONSTRAINT ${check} CHECK (${definition})`;
        const dropKeys = `DO $$ DECLARE k record; BEGIN
          FOR k IN SELECT conname FROM pg_catalog.pg_constraint
            WHERE conrelid = 'mainnet.${link}'::regclass AND contype = 'f' LOOP
            EXECUTE format('ALTER TABLE mainnet.${link} DROP CONSTRAINT %I', k.conname);
          END LOOP; END $$`;
        const ownOperator = `CREATE FUNCTION shared.fault_equal(text, text) RETURNS boolean
            LANGUAGE sql IMMUTABLE AS 'SELECT true';
          CREATE OPERATOR shared.= (LEFTARG = text, RIGHTARG = text, FUNCTION = shared.fault_equal);
          ${replace("mainnet", "network OPERATOR(shared.=) 'mainnet'")}`;
        const detail = (counts: readonly number[]) =>
          `Expected zero. missing_tables = ${counts[0]}, wrong_checks = ${counts[1]}, invalid_checks = ${counts[2]}, unsafe_checks = ${counts[3]}, missing_keys = ${counts[4] ?? 0}`;
        const extra = `ALTER TABLE mainnet.${link} ADD CONSTRAINT extra CHECK (network <> 'none')`;

        // Every case is one transaction on the moved database, never committed.
        it.for([
          ["each accepts its own tag only", "", [0, 0, 0, 0]],
          [
            "a missing table",
            `DROP TABLE preprod.${link} CASCADE`,
            [1, 0, 0, 0],
          ],
          [
            "a view under the table's name",
            `ALTER TABLE preprod.${link} RENAME TO real;
             CREATE VIEW preprod.${link} AS SELECT * FROM preprod.real`,
            [1, 0, 0, 0],
          ],
          [
            "an absent CHECK",
            `ALTER TABLE mainnet.${link} DROP CONSTRAINT ${check}`,
            [0, 1, 1, 0],
          ],
          ["an extra CHECK", extra, [0, 1, 1, 0]],
          [
            "a CHECK that is NOT VALID",
            `${replace("preprod", "network = 'preprod'")} NOT VALID`,
            [0, 1, 1, 0],
          ],
          [
            "a CHECK that is NOT ENFORCED",
            `${replace("preprod", "network = 'preprod'")} NOT ENFORCED`,
            [0, 1, 1, 0],
          ],
          [
            // Enforcement alone: PostgreSQL's own DDL also clears validation.
            "a validated CHECK the catalog marks NOT ENFORCED",
            `UPDATE pg_catalog.pg_constraint SET conenforced = false
               WHERE conrelid = 'preprod.${link}'::regclass AND contype = 'c'`,
            [0, 1, 1, 0],
          ],
          [
            "two CHECKs that accept no tag",
            `${replace("mainnet", "network = 'none'")}; ${replace("preprod", "network = 'none'")}`,
            [0, 2, 0, 0],
          ],
          [
            "a tag both accept",
            replace("preprod", "network IN ('mainnet', 'preprod')"),
            [0, 1, 0, 0],
          ],
          [
            "a wider CHECK",
            replace("mainnet", "network <> 'preprod'"),
            [0, 1, 0, 0],
          ],
          [
            "a built-in call beside the canonical comparison",
            replace("mainnet", "network = 'mainnet' AND lower(network) <> ''"),
            [0, 1, 0, 0],
          ],
          [
            "a nondeterministic collation",
            `CREATE COLLATION shared.fault_same (provider = icu, locale = 'und',
               deterministic = false, rules = '&m=p=n=r=a &e=i=o &t=d');
             ${dropKeys};
             ALTER TABLE mainnet.${link} ALTER COLUMN network TYPE text COLLATE shared.fault_same`,
            [0, 0, 0, 1, 1],
          ],
          [
            "a changed column type",
            `${dropKeys}; ALTER TABLE mainnet.${link} ALTER COLUMN network TYPE varchar`,
            [0, 1, 0, 1, 1],
          ],
          [
            "a view under the shared parent's name",
            `ALTER TABLE ${parent} RENAME TO genuine;
             CREATE VIEW ${parent} AS SELECT * FROM shared.genuine`,
            [1, 0, 0, 0],
          ],
          [
            // The keys follow the heap: they no longer reach the name.
            "another table under the shared parent's name",
            `ALTER TABLE ${parent} RENAME TO genuine;
             CREATE TABLE ${parent} (LIKE shared.genuine INCLUDING ALL)`,
            [1, 0, 0, 0, 2],
          ],
          ["no key to the shared parent", rekey(""), [0, 0, 0, 0, 1]],
          [
            // The parent's columns as expected, another of the link's own.
            "a key from another column of the link table",
            `ALTER TABLE preprod.${link} ADD COLUMN spare ${spare};
             ${rekey(`(spare, network) REFERENCES ${parent} (id, network)`)}`,
            [0, 0, 0, 0, 1],
          ],
          [
            // The link's columns as expected, another of the parent's.
            "a key to another column of the shared parent",
            `ALTER TABLE ${parent} ADD COLUMN spare ${spare}, ADD UNIQUE (spare, network);
             ${rekey(`(${own}, network) REFERENCES ${parent} (spare, network)`)}`,
            [0, 0, 0, 0, 1],
          ],
          [
            "a key to the shared parent that is NOT VALID",
            `UPDATE pg_catalog.pg_constraint SET convalidated = false
               WHERE ${parentKey("preprod")}`,
            [0, 0, 0, 0, 1],
          ],
          [
            "a key to the shared parent the catalog marks NOT ENFORCED",
            `UPDATE pg_catalog.pg_constraint SET conenforced = false
               WHERE ${parentKey("preprod")}`,
            [0, 0, 0, 0, 1],
          ],
          ["a changed operator", ownOperator, [0, 1, 0, 1]],
          [
            // Under this path PostgreSQL prints the operator as a bare "=".
            "a changed operator the caller's search path prints as built-in",
            `${ownOperator}; ${replace("preprod", "network OPERATOR(shared.=) 'preprod'")};
             SET LOCAL search_path = shared, pg_catalog`,
            [0, 2, 0, 2],
          ],
          [
            // The deparser then prints "network" and "text" in quotes.
            "a session that quotes every identifier",
            "SET LOCAL quote_all_identifiers = on",
            [0, 0, 0, 0],
          ],
        ] as const)("%s", async ([name, fault, counts], { skip }) => {
          await withDatabase(moved, async (db) => {
            const {
              rows: [{ server_version_num: version }],
            } = await db.query("SHOW server_version_num");
            // PostgreSQL 17 has no unenforced CHECK to refuse.
            skip(name.endsWith("NOT ENFORCED") && Number(version) < 180000);
            // Read only from here: the gate may not write.
            await db.query(`BEGIN; ${fault}; SET TRANSACTION READ ONLY`);
            const path = () =>
              db.query(
                "SELECT current_setting('search_path') AS path, current_setting('quote_all_identifiers') AS quoting",
              );
            const before = (await path()).rows;
            expect(await linkNetworkCheckGate(db, link, trusted)).toMatchObject(
              {
                pass: counts.every((count) => count === 0),
                detail: detail(counts),
              },
            );
            // A refusal costs the caller neither its transaction nor its path.
            expect((await path()).rows).toEqual(before);
          });
        });

        // Two sessions, ordered by lock waits. `at` runs a step once, right
        // before the gate's first statement that contains `marker`.
        const at = (
          db: Client,
          marker: string,
          step: () => Promise<unknown>,
        ) => {
          let pending = true;
          return new Proxy(db, {
            get: (target, key) =>
              key === "query"
                ? async (...query: Parameters<Client["query"]>) => {
                    if (pending && String(query[0]).includes(marker)) {
                      pending = false;
                      await step();
                    }
                    return target.query(...query);
                  }
                : Reflect.get(target, key),
          });
        };
        // True once PostgreSQL shows the statement waiting for a lock, false
        // if it ended without waiting.
        async function blocked(db: Client, sql: string) {
          const { rows } = await db.query("SELECT pg_backend_pid() AS pid");
          let settled = false;
          const statement = db.query(sql).finally(() => {
            settled = true;
          });
          statement.catch(() => {});
          const deadline = Date.now() + 20_000;
          while (!settled && Date.now() < deadline) {
            const waiting = await admin.query(
              "SELECT FROM pg_catalog.pg_locks WHERE pid = $1 AND NOT granted",
              [rows[0].pid],
            );
            if (waiting.rowCount) return { waited: true, statement };
          }
          return { waited: false, statement };
        }
        const twoSessions = async (
          run: (a: Client, b: Client) => Promise<void>,
        ) => {
          const database = await copy(
            `${prefix}_${randomBytes(4).toString("hex")}`,
            moved,
          );
          await withDatabase(database, (a) =>
            withDatabase(database, (b) => run(a, b)),
          );
        };
        const beforeLock = "LOCK TABLE";
        const afterLock = "pg_get_constraintdef";

        it("sees a CHECK committed after its first read", async () => {
          await twoSessions(async (a, b) => {
            await a.query("BEGIN READ ONLY");
            expect(
              await linkNetworkCheckGate(
                at(a, beforeLock, () => b.query(extra)),
                link,
                trusted,
              ),
            ).toMatchObject({ pass: false, detail: detail([0, 1, 1, 0]) });
          });
        }, 30_000);

        it("makes a CHECK change wait once it holds its locks", async () => {
          await twoSessions(async (a, b) => {
            await a.query("BEGIN READ ONLY");
            let change: Awaited<ReturnType<typeof blocked>> | undefined;
            const gate = await linkNetworkCheckGate(
              at(a, afterLock, async () => {
                change = await blocked(b, extra);
              }),
              link,
              trusted,
            );
            expect(change?.waited).toBe(true);
            expect(gate).toMatchObject({ pass: true });
            await a.query("ROLLBACK");
            await change?.statement;
            await a.query("BEGIN READ ONLY");
            expect(await linkNetworkCheckGate(a, link, trusted)).toMatchObject({
              detail: detail([0, 1, 1, 0]),
            });
          });
        }, 30_000);

        it("refuses a replaced table against the caller's OIDs", async () => {
          await twoSessions(async (a, b) => {
            await a.query("BEGIN READ ONLY");
            // The same definition under the same name: only the OID tells.
            const replaced = at(a, beforeLock, () =>
              b.query(`ALTER TABLE mainnet.${link} RENAME TO replaced;
                CREATE TABLE mainnet.${link} (network text,
                  CONSTRAINT ${check} CHECK (network = 'mainnet'))`),
            );
            expect(
              await linkNetworkCheckGate(replaced, link, trusted),
            ).toMatchObject({ pass: false, detail: detail([1, 0, 0, 0]) });
            // Bound to the newcomer, only its missing key refuses: the OID decided.
            expect(
              await linkNetworkCheckGate(a, link, await linkBinding(a, link)),
            ).toMatchObject({ detail: detail([0, 0, 0, 0, 1]) });
          });
        }, 30_000);

        it("refuses a partitioned table that took the name before its locks", async () => {
          await twoSessions(async (a, b) => {
            // The canonical CHECK on a partitioned newcomer, and a caller
            // that trusts its OID: only the kind, read after the locks, tells.
            const {
              rows: [{ oid }],
            } = await b
              .query<{ oid: string }>(
                `CREATE TABLE mainnet.newcomer (network text,
                 CONSTRAINT ${check} CHECK (network = 'mainnet'))
                 PARTITION BY LIST (network);
               SELECT 'mainnet.newcomer'::regclass::oid::text AS oid`,
              )
              .then((results) => (results as unknown as (typeof results)[])[1]);
            await a.query("BEGIN READ ONLY");
            // An ordinary table at entry, the newcomer before the locks.
            const swapped = at(a, beforeLock, () =>
              b.query(`ALTER TABLE mainnet.${link} RENAME TO aside;
                ALTER TABLE mainnet.newcomer RENAME TO ${link}`),
            );
            expect(
              await linkNetworkCheckGate(swapped, link, {
                ...trusted,
                mainnet: oid,
              }),
            ).toMatchObject({ pass: false, detail: detail([1, 0, 0, 0]) });
          });
        }, 30_000);

        it("refuses a table it holds no lock on", async () => {
          await twoSessions(async (a, b) => {
            // A table lock does not hold the schema's name: a canonical decoy
            // takes the name after the locks. The caller trusts the decoy's
            // OID, so only the missing lock tells.
            const {
              rows: [{ oid }],
            } = await b
              .query<{ oid: string }>(
                `CREATE SCHEMA decoy;
               CREATE TABLE decoy.${link} (network text,
                 CONSTRAINT ${check} CHECK (network = 'mainnet'));
               SELECT 'decoy.${link}'::regclass::oid::text AS oid`,
              )
              .then((results) => (results as unknown as (typeof results)[])[2]);
            await a.query("BEGIN READ ONLY");
            const decoy = at(a, afterLock, () =>
              b.query(`ALTER SCHEMA mainnet RENAME TO aside;
                ALTER SCHEMA decoy RENAME TO mainnet`),
            );
            expect(
              await linkNetworkCheckGate(decoy, link, {
                ...trusted,
                mainnet: oid,
              }),
            ).toMatchObject({ pass: false, detail: detail([1, 0, 0, 0]) });
          });
        }, 30_000);

        it("refuses a snapshot that can predate its locks", async () => {
          await withDatabase(moved, async (db) => {
            await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
            await expect(
              linkNetworkCheckGate(db, link, trusted),
            ).rejects.toThrow("needs READ COMMITTED");
          });
        });

        it("leaves the caller's transaction usable when a lock fails", async () => {
          await twoSessions(async (a, b) => {
            await b.query(
              `BEGIN; LOCK TABLE preprod.${link} IN ACCESS EXCLUSIVE MODE`,
            );
            await a.query("BEGIN READ ONLY; SET LOCAL lock_timeout = '50ms'");
            await expect(
              linkNetworkCheckGate(a, link, trusted),
            ).rejects.toThrow(`${link} cannot be locked`);
            expect((await a.query("SELECT 1 AS usable")).rows).toEqual([
              { usable: 1 },
            ]);
            await b.query("ROLLBACK");
          });
        }, 30_000);
      },
    );

    // Same name, CHECK and keys on another heap: only the OID tells.
    const impostor = (schema: string, link: string) =>
      `CREATE TABLE ${schema}.impostor (LIKE ${schema}.${link} INCLUDING ALL);
       DO $$ DECLARE k record; BEGIN
         FOR k IN SELECT conname, pg_get_constraintdef(oid) AS definition
           FROM pg_catalog.pg_constraint
           WHERE conrelid = '${schema}.${link}'::regclass AND contype = 'f' LOOP
           EXECUTE format('ALTER TABLE ${schema}.${link} DROP CONSTRAINT %I', k.conname);
           EXECUTE format('ALTER TABLE ${schema}.impostor ADD CONSTRAINT %I %s',
             k.conname, k.definition);
         END LOOP; END $$;
       DROP TABLE ${schema}.${link};
       ALTER TABLE ${schema}.impostor RENAME TO ${link}`;
    const directMove = (db: Client, mode: "move" | "rollback", runId: string) =>
      move(db, recordTiming([]), mode, () => {}, runId);

    // A second owner's change, committed before the move or during it. The
    // writer itself must refuse: nothing after its COMMIT can undo it.
    describe.each(linkTables)(
      "The move requires %s's parent and key",
      (link) => {
        const parent = quote(linkParents[link].table);
        it.each([
          [
            "the shared parent is a view",
            `DROP TABLE public.${parent} CASCADE;
           CREATE VIEW public.${parent} AS SELECT 'e'::text AS id, 'mainnet'::text AS network`,
          ],
          [
            "the key to the shared parent is gone",
            `DO $$ DECLARE k record; BEGIN
             FOR k IN SELECT conname FROM pg_catalog.pg_constraint
               WHERE conrelid = 'public.${link}'::regclass
                 AND confrelid = 'public.${parent}'::regclass LOOP
               EXECUTE format('ALTER TABLE public.${link} DROP CONSTRAINT %I', k.conname);
             END LOOP; END $$`,
          ],
          [
            "the key to the shared parent is NOT VALID",
            `UPDATE pg_catalog.pg_constraint SET convalidated = false
             WHERE conrelid = 'public.${link}'::regclass
               AND confrelid = 'public.${parent}'::regclass`,
          ],
        ])(
          "rolls back when %s",
          async (_, change) => {
            const database = await copy(
              `${prefix}_${randomBytes(4).toString("hex")}`,
            );
            await withDatabase(database, (other) => other.query(change));
            await withDatabase(database, async (db) => {
              await db.query("SET search_path = pg_catalog");
              await expect(
                directMove(db, "move", randomUUID()),
              ).rejects.toThrow(RehearsalError);
              expect(await userSchemas(db)).toEqual(["public"]);
            });
          },
          30_000,
        );

        it("rolls back when the link table is replaced after the inventory", async () => {
          const database = await copy(
            `${prefix}_${randomBytes(4).toString("hex")}`,
          );
          await withDatabase(database, (other) =>
            withDatabase(database, async (db) => {
              await db.query("SET search_path = pg_catalog");
              let pending = true;
              const swapped = new Proxy(db, {
                get: (target, key) =>
                  key === "query"
                    ? async (...query: Parameters<Client["query"]>) => {
                        if (
                          pending &&
                          String(query[0]).includes("CREATE SCHEMA")
                        ) {
                          pending = false;
                          await other.query(impostor("public", link));
                        }
                        return target.query(...query);
                      }
                    : Reflect.get(target, key),
              });
              await expect(
                directMove(swapped, "move", randomUUID()),
              ).rejects.toThrow(RehearsalError);
              expect(pending).toBe(false);
              expect(await userSchemas(db)).toEqual(["public"]);
            }),
          );
        }, 30_000);
      },
    );

    // The runner's writes come after its evidence transactions: each one must
    // prove again, under its own locks, what it writes to.
    const view = `ALTER TABLE shared."taskEvent" RENAME TO genuine;
      CREATE VIEW shared."taskEvent" AS SELECT * FROM shared.genuine`;
    it.each([
      [
        "a view holds the shared parent's name before the link gate's transaction",
        "BEGIN ISOLATION LEVEL READ COMMITTED",
        view,
      ],
      [
        "a view holds the shared parent's name before the smoke transactions",
        "SET LOCAL track_functions",
        view,
      ],
      [
        "a view holds the shared parent's name before ANALYZE",
        "FROM pg_catalog.pg_tables WHERE schemaname IN",
        view,
      ],
      [
        // Same name, CHECK and keys on another heap: only the evidence's OID tells.
        "another heap holds a link table's name before the link gate's transaction",
        "BEGIN ISOLATION LEVEL READ COMMITTED",
        impostor("mainnet", "task_event_charge"),
      ],
    ])(
      "writes nothing once %s",
      async (_, marker, change) => {
        const database = await copy(
          `${prefix}_${randomBytes(4).toString("hex")}`,
        );
        await prepareSmokeFixture(database);
        let moved = false;
        let pending = true;
        const later: string[] = [];
        const runMove: Move = async (...args) => {
          await move(...args);
          moved = true;
        };
        const query = Client.prototype.query;
        const spy = vi
          .spyOn(Client.prototype, "query")
          .mockImplementation(async function (
            this: Client,
            ...args: unknown[]
          ) {
            const first = args[0] as string | { text: string };
            const sql = typeof first === "string" ? first : first.text;
            if (moved && pending && sql.includes(marker)) {
              pending = false;
              // The keys still point at the renamed heap.
              await withDatabase(database, (other) => other.query(change));
            } else if (!pending && /^\s*(INSERT|ANALYZE)\b/i.test(sql))
              later.push(sql.trim().split(/\s+/, 1)[0]);
            return (query as (...query: unknown[]) => unknown).apply(
              this,
              args,
            );
          } as never);
        try {
          expect(
            await execute(
              "run",
              database,
              join(output, randomBytes(4).toString("hex")),
              runMove,
            ),
          ).toBe(1);
        } finally {
          spy.mockRestore();
        }
        expect(pending).toBe(false);
        expect(later).toEqual([]);
      },
      60_000,
    );

    describe("outside READ COMMITTED", () => {
      const repeatable =
        "SET default_transaction_isolation = 'repeatable read'";
      it("refuses a move before its first change", async () => {
        const database = await copy(`${prefix}_level_move`);
        await withDatabase(database, async (db) => {
          await db.query(`SET search_path = pg_catalog; ${repeatable}`);
          const statements: string[] = [];
          const logged = new Proxy(db, {
            get: (target, key) =>
              key === "query"
                ? (...query: Parameters<Client["query"]>) => {
                    statements.push(String(query[0]));
                    return target.query(...query);
                  }
                : Reflect.get(target, key),
          });
          await expect(
            directMove(logged, "move", randomUUID()),
          ).rejects.toThrow("READ COMMITTED");
          expect(statements.filter((sql) => sql.includes("CREATE"))).toEqual(
            [],
          );
        });
      }, 30_000);

      it("refuses a reversal", async () => {
        const database = await copy(`${prefix}_level_back`);
        await withDatabase(database, async (db) => {
          const runId = randomUUID();
          await db.query("SET search_path = pg_catalog");
          await directMove(db, "move", runId);
          await db.query(repeatable);
          await expect(directMove(db, "rollback", runId)).rejects.toThrow(
            "READ COMMITTED",
          );
          expect(await userSchemas(db)).toHaveLength(4);
        });
      }, 30_000);

      it("refuses the foreign key gate", async () => {
        await withDatabase(template, async (db) => {
          await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY");
          await expect(validatedKeysGate(db)).rejects.toThrow("READ COMMITTED");
        });
      });
    });

    it("counts a CHECK as enforced only where the catalog says so", async () => {
      const state = async (rows: string) =>
        (
          await admin.query<{ enforced: boolean }>(
            `SELECT ${enforced("c")} AS enforced FROM (${rows}) c`,
          )
        ).rows.map((row) => row.enforced);
      // PostgreSQL 17 has no such column; a later server's may hold anything.
      expect(await state("SELECT 1 AS conname")).toEqual([true]);
      expect(
        await state(
          "SELECT * FROM (VALUES (true), (false), (NULL::boolean)) v(conenforced)",
        ),
      ).toEqual([true, false, false]);
    });
  },
);
