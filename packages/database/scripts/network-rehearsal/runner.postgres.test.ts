import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { format, isDeepStrictEqual } from "node:util";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  cursorSnapshot,
  expectedCursorMove,
  seedCursorKeys,
} from "./__tests__/__fixtures__/cursor-keys.js";
import {
  interruptionCauses,
  lockTableRows,
  type RecordedLockObservation,
  samplerPolled,
} from "./__tests__/__fixtures__/interruptions.js";
import {
  buildAssetSplit,
  legacyKeys,
  liveKeyNames,
  publicDefinitions,
  savedDelta,
  splitFunctions,
} from "./__tests__/__fixtures__/trigger-delta.js";
import {
  type CatalogObject,
  destination,
  digest,
  networkTables,
  qualified,
  quote,
  readCatalog,
  readSplitCatalog,
  requiredKind,
  sharedObjects,
  userSchemas,
} from "./catalog.js";
import {
  applicationRoles,
  layouts,
  ledger,
  orphanGate,
  summarizeTable,
  triggerFiringChecks,
  writeSmoke,
} from "./checks.js";
import { crossingKeyManifest } from "./crossing-keys.js";
import { crossingKeys, matchesMoveMarker, move, recordTiming } from "./move.js";
import { readAssetOutcome } from "./outcome.js";
import { OUTSIDE_SURFACE_FORMAT } from "./outside-surface.js";
import {
  inventory,
  lockRelations,
  lockSchemas,
  placementSchemas,
} from "./placement.js";
import { type MoveDelta, placementRecord, readPlacement } from "./record.js";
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
    const expectedCrossingKeys = crossingKeyManifest.map(
      (key) => [key.child, key.sourceColumns, key.parent] as const,
    );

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

    async function expectDeltaFunctions(db: Client, delta: MoveDelta) {
      for (const schema of ["shared", "mainnet", "preprod"]) {
        await db.query("SAVEPOINT identities");
        await db.query(
          `SET LOCAL search_path TO ${schema === "preprod" ? "preprod" : "mainnet"}, shared, public`,
        );
        const entries = delta.functions.filter((fn) => fn.schema === schema);
        const live = await splitFunctions(db, schema);
        expect(entries.map((fn) => fn.signature).sort()).toEqual(
          live.map((fn) => fn.signature).sort(),
        );
        const resolved = await db.query(
          `SELECT format('%I.%s',$1::text,s)::regprocedure::oid AS oid
          FROM unnest($2::text[]) s ORDER BY oid`,
          [schema, entries.map((fn) => fn.signature)],
        );
        expect(resolved.rows).toEqual(
          (
            await db.query(
              "SELECT oid FROM pg_proc WHERE pronamespace=$1::regnamespace ORDER BY oid",
              [schema],
            )
          ).rows,
        );
        for (const entry of entries)
          expect(entry.previous === null).toBe(schema === "preprod");
        await db.query("ROLLBACK TO identities; RELEASE identities");
      }
    }

    function expectDeltaIndexes(
      delta: MoveDelta,
      keys: Awaited<ReturnType<typeof legacyKeys>>,
    ) {
      const entries = delta.indexes.map(({ name, table }) => ({ name, table }));
      expect(entries).toHaveLength(keys.length);
      expect(entries).toEqual(expect.arrayContaining(keys));
    }

    async function expectPending(database: string, directory: string) {
      const { runId, outside } = JSON.parse(
        await readFile(join(directory, "baseline.json"), "utf8"),
      );
      expect(outside).toMatchObject({
        format: OUTSIDE_SURFACE_FORMAT,
        root: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      const endpointDigest = digest(JSON.stringify([base.hostname, base.port]));
      await withDatabase(database, async (db) => {
        await db.query("BEGIN READ ONLY; SET LOCAL row_security = off");
        await lockSchemas(db);
        const { rows: spaces } = await db.query<{
          schema: string;
          oid: string;
          members: string | null;
        }>(
          `SELECT n.nspname AS schema, n.oid::text, (
            SELECT jsonb_agg(jsonb_build_array(c.relname, c.oid::text) ORDER BY c.relname COLLATE "C")::text
            FROM pg_catalog.pg_class c WHERE c.relnamespace=n.oid AND c.relkind IN ('r','p')
          ) AS members FROM pg_catalog.pg_namespace n WHERE n.nspname = ANY($1)`,
          [placementSchemas],
        );
        const table = qualified(placementRecord.schema, placementRecord.name);
        const {
          rows: [ids],
        } = await db.query(
          `SELECT datname AS "databaseName", oid::text AS "databaseOid",
            $1::regclass::oid::text AS "anchorOid", 'public._prisma_migrations'::regclass::oid::text AS "ledgerOid"
            FROM pg_catalog.pg_database WHERE datname=current_database()`,
          [table],
        );
        const { rows } = await db.query(`SELECT payload FROM ONLY ${table}`);
        expect(spaces.map((s) => s.schema).sort()).toEqual(
          placementSchemas.toSorted(),
        );
        expect(rows).toEqual([
          {
            payload: expect.objectContaining({
              origin: "move",
              runId,
              outside: {
                format: OUTSIDE_SURFACE_FORMAT,
                root: outside.root,
              },
              receipts: {
                shared: "pending",
                mainnet: "pending",
                preprod: "pending",
              },
              bindings: {
                ...ids,
                endpointDigest,
                namespaces: Object.fromEntries(
                  spaces.map((s) => [s.schema, s.oid]),
                ),
                membership: Object.fromEntries(
                  spaces.map((s) => [
                    s.schema,
                    s.members === null ? "" : digest(s.members),
                  ]),
                ),
              },
            }),
          },
        ]);
        await expectDeltaFunctions(db, rows[0].payload.delta);
        expectDeltaIndexes(
          rows[0].payload.delta,
          await withDatabase(template, legacyKeys),
        );
        expect(await readPlacement(db, { endpointDigest })).toMatchObject({
          state: "pending",
          record: { runId },
        });
        await db.query("ROLLBACK");
      });
      return runId;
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
      });
    }, 60_000);

    async function dropDatabases(names: Iterable<string>) {
      for (const database of names) {
        await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
        databases.delete(database);
      }
    }

    // Only the seeded template is shared. Release each case's clones while
    // its cleanup hook owns them, including when an assertion fails.
    afterEach(
      () => dropDatabases([...databases].filter((db) => db !== template)),
      60_000,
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
    }, 60_000);

    async function execute(
      mode: "run" | "rollback" | "dry-run",
      database: string,
      directory: string,
      runMove?: Move,
      options: {
        roles?: string[];
        probes?: () => ProbeSet;
        observeLog?: (line: string) => void;
      } = {},
    ) {
      const log = vi
        .spyOn(console, "log")
        .mockImplementation((...args) => options.observeLog?.(format(...args)));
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

    // The positive control exercises every migrated trigger after the move.
    // Cases that exercise a different firing behavior install it on their
    // own committed split database, immediately before the write probes run.
    async function beforeSmoke(setup: (db: Client) => Promise<unknown>) {
      const checks = await import("./checks.js");
      const smoke = checks.writeSmoke;
      const spy = vi
        .spyOn(checks, "writeSmoke")
        .mockImplementationOnce(async (db, ...args) => {
          await setup(db);
          return smoke(db, ...args);
        });
      onTestFinished(() => spy.mockRestore());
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

    // The full placement inventory and public-state cases measured under one second each.
    describe("public placement bindings", { timeout: 15_000 }, () => {
      it("matches the required kind and permanent storage of every placement name in public", async () => {
        await withDatabase(template, async (db) => {
          const names = [...networkTables, ...sharedObjects].sort();
          const { rows } = await db.query<{
            name: string;
            kind: string;
            permanent: boolean;
          }>(`SELECT c.relname AS name, c.relkind AS kind, c.relpersistence = 'p' AS permanent
          FROM pg_catalog.pg_class c WHERE c.relnamespace = 'public'::regnamespace
            AND c.relname <> '_prisma_migrations' AND c.relkind NOT IN ('i', 'I')
            AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d
              WHERE d.classid = 'pg_catalog.pg_class'::regclass
                AND d.objid = c.oid AND d.deptype = 'e')`);
          expect(rows.map(({ name }) => name).sort()).toEqual(names);
          const kinds = { table: "r", view: "v", sequence: "S" };
          for (const { name, kind, permanent } of rows) {
            expect({ kind, permanent }, name).toEqual({
              kind: kinds[requiredKind(name)],
              permanent: true,
            });
          }
          await db.query("BEGIN; SET LOCAL row_security = off");
          await lockSchemas(db, undefined, ["public"]);
          const relations = await inventory(
            db,
            names.map((name) => ({
              schema: "public",
              name,
              kind: requiredKind(name),
            })),
          );
          await lockRelations(db, relations, "ACCESS EXCLUSIVE");
          await db.query("ROLLBACK");
        });
      });

      // The writer's observable state before and after a refused binding.
      async function publicState(db: Client, asOf: Date) {
        expect(await userSchemas(db)).toEqual(["public"]);
        return {
          balances: await ledger(db, layouts.public, asOf),
          rows: (
            await db.query(`SELECT
          (SELECT to_jsonb(j) FROM public."Job" j WHERE id = 'fixture-job') AS job,
          (SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM public.history h) AS history,
          (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM public._prisma_migrations m) AS ledger,
          (SELECT "preprodEnabled" FROM public."user" WHERE id = 'fixture-user') AS access,
          (SELECT to_jsonb(s) FROM public.sync_metadata s WHERE key = 'network-pause:preprod') AS pause`)
          ).rows,
        };
      }

      it.each([
        ["table", "sequence", "calendar_invalidation_revision_seq"],
        ["view", "sequence", "calendar_invalidation_revision_seq"],
        ["table", "view", "task_visible_topic"],
      ])(
        "refuses a %s in place of a shared %s",
        async (replacement, kind, name) => {
          await withDatabase(template, async (db) => {
            const asOf = new Date();
            const before = await publicState(db, asOf);
            await db.query("BEGIN; SET LOCAL row_security = off");
            await db.query(`DROP ${kind} public.${quote(name)}`);
            await db.query(
              replacement === "view"
                ? `CREATE VIEW public.${quote(name)} AS SELECT 1 AS id`
                : `CREATE TABLE public.${quote(name)} (id integer)`,
            );
            await expect(
              inventory(db, [
                { schema: "public", name, kind: requiredKind(name) },
              ]),
            ).rejects.toThrow(`public.${name} is not a ${kind}.`);
            await db.query("ROLLBACK");
            expect(await publicState(db, asOf)).toEqual(before);
          });
        },
      );

      it("refuses a damaged OID even when all other fields match", async () => {
        await withDatabase(template, async (db) => {
          const asOf = new Date();
          const before = await publicState(db, asOf);
          await db.query("BEGIN; SET LOCAL row_security = off");
          await lockSchemas(db, undefined, ["public"]);
          const [bound, other] = await inventory(db, [
            { schema: "public", name: "history" },
            { schema: "public", name: "Job" },
          ]);
          await expect(
            lockRelations(
              db,
              [{ ...bound, oid: other.oid }],
              "ACCESS EXCLUSIVE",
            ),
          ).rejects.toThrow(
            "public.history is not the relation that was inventoried",
          );
          await db.query("ROLLBACK");
          expect(await publicState(db, asOf)).toEqual(before);
        });
      });

      it("requires the recorded public namespace and a transaction that holds it", async () => {
        const database = await copy(`${prefix}_namespace`);
        await withDatabase(database, async (db) => {
          const asOf = new Date();
          const before = await publicState(db, asOf);
          await db.query("SET row_security = off");
          await expect(lockSchemas(db, undefined, ["public"])).rejects.toThrow(
            "Schema public has no granted lock witness",
          );
          await db.query("BEGIN");
          const bound = await lockSchemas(db, undefined, ["public"]);
          await db.query("COMMIT");
          await withDatabase(database, (owner) =>
            owner.query(
              "ALTER SCHEMA public RENAME TO original; CREATE SCHEMA public",
            ),
          );
          await db.query("BEGIN");
          await expect(lockSchemas(db, bound, ["public"])).rejects.toThrow(
            "Schema public is not the recorded namespace",
          );
          await db.query("ROLLBACK");
          expect(await userSchemas(db)).toEqual(["original", "public"]);
          await db.query(
            "DROP SCHEMA public RESTRICT; ALTER SCHEMA original RENAME TO public",
          );
          expect(await publicState(db, asOf)).toEqual(before);
        });
      });
    });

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

    it("reports the placement reader's database error when rollback also fails", async () => {
      const database = await copy(`${prefix}_reader_error`);
      const directory = join(output, randomUUID());
      const readerCode = `Z${randomBytes(2).toString("hex").toUpperCase()}`;
      const reader = vi
        .spyOn(await import("./move.js"), "checkPendingMove")
        .mockImplementationOnce(async (db) => {
          try {
            await db.query(
              `DO $$ BEGIN RAISE SQLSTATE '${readerCode}'; END $$`,
            );
            throw new Error("Expected PostgreSQL to raise the fixture error.");
          } finally {
            await db.end();
          }
        });
      try {
        expect(await execute("run", database, directory)).toBe(1);
        expect(await readFile(join(directory, "report.md"), "utf8")).toContain(
          readerCode,
        );
      } finally {
        reader.mockRestore();
      }
    }, 15_000);

    it("accepts the recorded differences only after the record check transaction ends", async () => {
      const database = await copy(`${prefix}_incomplete_check`);
      const directory = join(output, "incomplete-check");
      const keys = await withDatabase(database, legacyKeys);
      const mover = await import("./move.js");
      const read = mover.checkPendingMove;
      const interrupted = vi
        .spyOn(mover, "checkPendingMove")
        .mockImplementationOnce(async (...args) => {
          const record = await read(...args);
          await args[0].end();
          return record;
        });
      try {
        expect(await execute("run", database, directory)).toBe(1);
        expect(
          await withDatabase(database, (db) =>
            liveKeyNames(
              db,
              keys.map((k) => k.name),
            ),
          ),
        ).toEqual([]);
        const lines = (
          await readFile(join(directory, "report.md"), "utf8")
        ).split("\n");
        for (const { name } of keys)
          expect(
            lines.some((line) => line.includes(name) && line.includes("FAIL")),
          ).toBe(true);
      } finally {
        interrupted.mockRestore();
      }
    }, 15_000);

    // The four reply cases each completed in under 3 seconds on the local clusters.
    describe("forward COMMIT reply", { timeout: 30_000 }, () => {
      let database: string;
      let directory: string;

      beforeEach(async () => {
        database = await copy(`${prefix}_reply`);
        directory = join(output, randomUUID());
      });

      async function publicState() {
        return withDatabase(database, async (db) => {
          await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
          const catalog = await readCatalog(db, ["public"]);
          const tables = [];
          for (const row of catalog) {
            if (
              ["table", "partitioned table", "materialized view"].includes(
                row.kind,
              )
            )
              tables.push([row.name, await summarizeTable(db, row)]);
          }
          await db.query("ROLLBACK");
          return { catalog: digest(JSON.stringify(catalog)), tables };
        });
      }

      function loseReply(atCommit: (db: Client) => Promise<void>): Move {
        return (db, time, ...rest) => {
          let lost = false;
          return move(
            new Proxy(db, {
              get(target, key, receiver) {
                if (key !== "query") return Reflect.get(target, key, receiver);
                return async (sql: string, values?: unknown[]) => {
                  if (lost) throw Error("Connection closed");
                  if (sql !== "COMMIT") return db.query(sql, values);
                  lost = true;
                  await atCommit(db);
                  throw Error("COMMIT reply unavailable");
                };
              },
            }),
            time,
            ...rest,
          );
        };
      }

      it("recovers the committed cursor record after losing the reply", async () => {
        const { present } = await withDatabase(database, seedCursorKeys);
        const original = await withDatabase(database, (db) =>
          cursorSnapshot(db, "public"),
        );
        const expected = expectedCursorMove(original, present);
        const lost = loseReply(async (db) => {
          await db.query("COMMIT");
        });
        expect(await execute("run", database, directory, lost)).toBe(0);
        await withDatabase(database, async (db) => {
          expect((await savedDelta(db)).keys).toEqual(expected.keys);
          expect(
            isDeepStrictEqual(
              await cursorSnapshot(db, "shared"),
              expected.rows,
            ),
          ).toBe(true);
        });
      });

      it("rolls back both catalog changes when the mover ends at its pending line", async () => {
        let xid: string | undefined;
        const terminate: Move = (db, time, mode, log, runId, endpoint, gate) =>
          move(db, time, mode, log, runId, endpoint, async (...args) => {
            await gate!(...args);
            xid = args[1];
            const {
              rows: [{ pid }],
            } = await db.query("SELECT pg_backend_pid() AS pid");
            await admin.query("SELECT pg_terminate_backend($1, 5000)", [pid]);
          });
        expect(await execute("run", database, directory, terminate)).toBe(1);
        expect(xid).toBeDefined();
        expect(
          (
            await admin.query("SELECT pg_xact_status($1::xid8) AS status", [
              xid,
            ])
          ).rows,
        ).toEqual([{ status: "aborted" }]);
        await withDatabase(database, async (db) => {
          const record = await db.query(
            "SELECT FROM pg_catalog.pg_class WHERE relname=$1",
            [placementRecord.name],
          );
          expect({
            schemas: await userSchemas(db),
            records: record.rowCount,
          }).toEqual({ schemas: ["public"], records: 0 });
        });
      });

      const forwardTransactionOutcomes = [
        "committed",
        "aborted",
        "unknown",
        "status unavailable",
      ] as const;
      it.each(forwardTransactionOutcomes)(
        "reports %s after a lost reply",
        async (outcome) => {
          const schemasBefore = await withDatabase(database, userSchemas);
          const before =
            outcome === "aborted" ? await publicState() : undefined;
          let pending = "";
          let xid = "";
          const filename = join(directory, "report.md");
          const injected = loseReply(async (db) => {
            pending = await readFile(filename, "utf8");
            xid = (
              await db.query(
                "SELECT pg_catalog.pg_current_xact_id()::text AS xid",
              )
            ).rows[0].xid;
            if (outcome !== "aborted") await db.query("COMMIT");
            if (outcome === "unknown") {
              // This fixture's superuser requires closed admission on the clone.
              await admin.query(
                `ALTER DATABASE ${quote(database)} CONNECTION LIMIT 0 ALLOW_CONNECTIONS false`,
              );
            }
            if (outcome === "status unavailable")
              await db.query(
                "ALTER FUNCTION pg_catalog.pg_xact_status(xid8) RENAME TO fixture_xact_status",
              );
            db.connection.stream.destroy();
          });
          let exit: number;
          try {
            exit = await execute("run", database, directory, injected);
          } finally {
            if (outcome === "unknown")
              await admin.query(
                `ALTER DATABASE ${quote(database)} ALLOW_CONNECTIONS true CONNECTION LIMIT -1`,
              );
          }
          expect(xid).toMatch(/^\d+$/);
          expect(
            pending.match(/COMMIT pending for transaction (\d+)/)?.[1],
          ).toBe(xid);
          expect(pending.match(/pg_xact_status\('([0-9]+)'/)?.[1]).toBe(xid);
          expect(pending).not.toContain("PASS");
          const report = await readFile(filename, "utf8");
          const schemas = await withDatabase(database, userSchemas);
          expect(exit).toBe(outcome === "committed" ? 0 : 1);
          expect(
            (
              await admin.query("SELECT pg_xact_status($1::xid8) AS status", [
                xid,
              ])
            ).rows,
          ).toEqual([
            { status: outcome === "aborted" ? "aborted" : "committed" },
          ]);
          if (outcome === "aborted") {
            expect(report).toMatch(/^# Network rehearsal — FAIL/);
            expect(report).not.toContain("COMMIT reply lost");
            expect(schemas).toEqual(schemasBefore);
            expect(await publicState()).toEqual(before);
            await withDatabase(database, async (db) => {
              expect(
                (
                  await db.query(
                    "SELECT FROM pg_catalog.pg_class WHERE relname=$1",
                    [placementRecord.name],
                  )
                ).rows,
              ).toEqual([]);
            });
            return;
          }
          expect(schemas).toEqual(
            [...schemasBefore, "shared", "mainnet", "preprod"].sort(),
          );
          await expectPending(database, directory);
          if (outcome === "unknown" || outcome === "status unavailable") {
            expect(report).toMatch(/^# Network rehearsal — FAIL/);
            const reportedXid = report.match(
              /COMMIT outcome unknown for transaction (\d+)/,
            )?.[1];
            expect(reportedXid).toBe(xid);
            expect(report).not.toContain("COMMIT reply lost");
            const status = await admin.query(
              "SELECT pg_catalog.pg_xact_status($1::xid8) AS status",
              [reportedXid],
            );
            expect(status.rows[0].status).toBe("committed");
            return;
          }
          expect(report).toMatch(/^# Network rehearsal — PASS/);
          expect(report).toMatch(
            new RegExp(`COMMIT reply lost[^\\n]*\\b${xid}\\b`),
          );
          const { runId } = JSON.parse(
            await readFile(join(directory, "baseline.json"), "utf8"),
          );
          await withDatabase(database, async (db) => {
            await db.query("BEGIN");
            expect(matchesMoveMarker(await readSplitCatalog(db), runId)).toBe(
              true,
            );
            await db.query("ROLLBACK");
          });
        },
      );

      it("waits for the live forward backend before reading its outcome", async () => {
        const schemasBefore = await withDatabase(database, userSchemas);
        let moverPid: number | undefined;
        let release: (() => void) | undefined;
        let commit: (() => Promise<unknown>) | undefined;
        const injected = loseReply(async (db) => {
          moverPid = (await db.query("SELECT pg_backend_pid() AS pid")).rows[0]
            .pid;
          const stream = db.connection.stream;
          const destroy = stream.destroy.bind(stream);
          stream.destroy = () => stream;
          release = () => {
            stream.destroy = destroy;
            destroy();
          };
          commit = async () => {
            await db.query("COMMIT");
            // The evidence session must see a schema created after the move committed.
            await db.query("CREATE SCHEMA after_forward_commit");
          };
        });
        let settled = false;
        const running = execute("run", database, directory, injected).finally(
          () => {
            settled = true;
          },
        );
        try {
          const stamps = new Set<string>();
          const start = performance.now();
          while (
            !settled &&
            stamps.size < 2 &&
            performance.now() - start < 10_000
          ) {
            if (moverPid) {
              const { rows } = await admin.query<{ stamp: string }>(
                `SELECT state_change::text AS stamp FROM pg_catalog.pg_stat_activity
                 WHERE datname = $1 AND pid <> $2 AND application_name = 'network-rehearsal'
                   AND state = 'idle'`,
                [database, moverPid],
              );
              for (const { stamp } of rows) stamps.add(stamp);
            }
            await setTimeout(10);
          }
          expect(stamps.size).toBeGreaterThanOrEqual(2);
          expect(settled).toBe(false);
          await commit!();
          release!();
          expect(await running).toBe(1);
          const report = await readFile(join(directory, "report.md"), "utf8");
          expect(report).toContain("COMMIT reply lost");
          // The schema created after COMMIT is the one the run must fail on.
          expect(await withDatabase(database, userSchemas)).toEqual(
            [
              ...schemasBefore,
              "after_forward_commit",
              "shared",
              "mainnet",
              "preprod",
            ].sort(),
          );
        } finally {
          release?.();
          await running;
        }
      });

      // Every setting the session's startup packet set, read from the server.
      const sessionSettings = async (db: Client) =>
        (
          await db.query(
            "SELECT name, setting FROM pg_catalog.pg_settings WHERE source = 'client' ORDER BY name",
          )
        ).rows;

      it("opens the forward settings after a lost reply and names a later failure as committed", async () => {
        const schemasBefore = await withDatabase(database, userSchemas);
        let first: unknown;
        let reopened: unknown;
        let xid = "";
        let lost = false;
        let opened = 0;
        const lose = loseReply(async (db) => {
          xid = (
            await db.query(
              "SELECT pg_catalog.pg_current_xact_id()::text AS xid",
            )
          ).rows[0].xid;
          await db.query("COMMIT");
          lost = true;
          db.connection.stream.destroy();
        });
        const injected: Move = async (db, ...rest) => {
          first = await sessionSettings(db);
          return lose(db, ...rest);
        };
        const connect = Client.prototype.connect;
        const spy = vi
          .spyOn(Client.prototype, "connect")
          .mockImplementation(async function (this: Client): Promise<Client> {
            const client = await connect.call<Client, [], Promise<Client>>(
              this,
            );
            const name = Reflect.get(
              this,
              "connectionParameters",
            )?.application_name;
            // After the lost reply: the outcome read's session, then the evidence session.
            if (!lost || name !== "network-rehearsal" || ++opened < 2)
              return client;
            reopened = await sessionSettings(this);
            throw Error("connection refused after the committed outcome");
          });
        let exit: number;
        try {
          exit = await execute("run", database, directory, injected);
        } finally {
          spy.mockRestore();
        }
        expect(exit).toBe(1);
        const status = await admin.query(
          "SELECT pg_catalog.pg_xact_status($1::xid8) AS status",
          [xid],
        );
        expect(status.rows[0].status).toBe("committed");
        expect(await withDatabase(database, userSchemas)).toEqual(
          [...schemasBefore, "shared", "mainnet", "preprod"].sort(),
        );
        expect(first).toContainEqual({
          name: "idle_session_timeout",
          setting: "0",
        });
        expect(reopened).toEqual(first);
        const report = await readFile(join(directory, "report.md"), "utf8");
        expect(report).toMatch(/^# Network rehearsal — FAIL/);
        // The failing step says the move committed.
        expect(report).toMatch(/^\| [^|\n]*committed[^|\n]* \| FAIL \|/m);
      });

      it("fails with nothing moved when PostgreSQL answers COMMIT with a rollback", async () => {
        const schemasBefore = await withDatabase(database, userSchemas);
        const before = await publicState();
        let xid = "";
        const injected: Move = (db, time, ...rest) =>
          move(
            new Proxy(db, {
              get(target, key, receiver) {
                if (key !== "query") return Reflect.get(target, key, receiver);
                return async (sql: string, values?: unknown[]) => {
                  if (sql === "COMMIT") {
                    xid = (
                      await db.query(
                        "SELECT pg_catalog.pg_current_xact_id()::text AS xid",
                      )
                    ).rows[0].xid;
                    // A failed statement leaves the transaction aborted; COMMIT then rolls back.
                    await db.query("SELECT 1 / 0").catch(() => {});
                  }
                  return db.query(sql, values);
                };
              },
            }),
            time,
            ...rest,
          );
        expect(await execute("run", database, directory, injected)).toBe(1);
        const status = await admin.query(
          "SELECT pg_catalog.pg_xact_status($1::xid8) AS status",
          [xid],
        );
        expect(status.rows[0].status).toBe("aborted");
        const report = await readFile(join(directory, "report.md"), "utf8");
        expect(report).toMatch(/^# Network rehearsal — FAIL/);
        expect(await withDatabase(database, userSchemas)).toEqual(
          schemasBefore,
        );
        expect(await publicState()).toEqual(before);
      });
    });

    it("uses the rehearsal session settings on the forward and return paths", async () => {
      const database = await copy(`${prefix}_settings`);
      const directory = join(output, "settings");
      const scoped = `ALTER ROLE CURRENT_USER IN DATABASE ${quote(database)}`;
      const defaults = {
        idle_session_timeout: "10s",
        idle_in_transaction_session_timeout: "11s",
        transaction_timeout: "12s",
        statement_timeout: "13s",
        lock_timeout: "14s",
        default_transaction_isolation: "serializable",
      };
      for (const [setting, value] of Object.entries(defaults))
        await admin.query(`${scoped} SET ${setting} = '${value}'`);
      const observed: Record<string, unknown>[] = [];
      const readSettings: Move = async (db, time, ...rest) => {
        const { rows } = await db.query<{ name: string; value: string }>(
          "SELECT name, current_setting(name) AS value FROM unnest($1::text[]) name",
          [Object.keys(defaults)],
        );
        observed.push({
          ...Object.fromEntries(rows.map((row) => [row.name, row.value])),
          keepAlive: Reflect.get(db.connection, "_keepAlive"),
          keepAliveInitialDelayMillis: Reflect.get(
            db.connection,
            "_keepAliveInitialDelayMillis",
          ),
        });
        return move(db, time, ...rest);
      };
      try {
        expect(
          await execute("dry-run", database, directory, readSettings),
        ).toBe(0);
        expect(await execute("run", database, directory, readSettings)).toBe(0);
        expect(
          await execute("rollback", database, directory, readSettings),
        ).toBe(0);
        const forward = {
          idle_session_timeout: "0",
          idle_in_transaction_session_timeout: "1min",
          transaction_timeout: "0",
          statement_timeout: "5min",
          lock_timeout: "5s",
          default_transaction_isolation: "read committed",
          keepAlive: true,
          keepAliveInitialDelayMillis: 10_000,
        };
        expect(observed).toEqual([
          forward,
          forward,
          {
            ...forward,
            idle_session_timeout: "6min",
            transaction_timeout: "15min",
          },
        ]);
      } finally {
        await admin.query(`${scoped} RESET ALL`);
      }
    }, 15_000);

    it.each(["Rollback", "Lock sampler"] as const)(
      "retains the first transaction error during %s cleanup",
      async (cleanup) => {
        const database = await copy(`${prefix}_cleanup`);
        const directory = join(output, cleanup);
        expect(await execute("run", database, directory)).toBe(0);
        const target = "Restore public objects";
        let cleanupObserved = false;
        const runMove: Move = async (db, time, ...rest) => {
          const {
            rows: [{ pid }],
          } = await db.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
          return move(
            db,
            (name, run) =>
              time(name, async () => {
                if (name === target) {
                  if (cleanup === "Lock sampler") {
                    const { rows } = await admin.query(
                      `SELECT pg_terminate_backend(pid, 5000) AS ended FROM pg_stat_activity
                   WHERE datname = $1 AND application_name = 'network-rehearsal-lock-sampler'`,
                      [database],
                    );
                    cleanupObserved = rows.length === 1 && rows[0].ended;
                  }
                  await db.query("SELECT 1 / 0");
                }
                if (name === "Rollback" && cleanup === "Rollback") {
                  const {
                    rows: [backend],
                  } = await admin.query(
                    "SELECT pg_terminate_backend($1, 5000) AS ended",
                    [pid],
                  );
                  cleanupObserved = backend.ended;
                }
                return run();
              }),
            ...rest,
          );
        };
        expect(await execute("rollback", database, directory, runMove)).toBe(1);
        expect(cleanupObserved).toBe(true);
        const report = await readFile(
          join(directory, "rollback-report.md"),
          "utf8",
        );
        expect(report).toContain(`${target}: operation failed [22012]`);
        if (cleanup === "Lock sampler")
          expect(report).toContain("Lock sampler stopped | FAIL");
        expect(await withDatabase(database, userSchemas)).toEqual([
          "mainnet",
          "preprod",
          "public",
          "shared",
        ]);
      },
      15_000,
    );

    it("makes the pending record and the split visible together at commit", async () => {
      const database = await copy(`${prefix}_visibility`);
      const directory = join(output, "visibility");
      await withDatabase(database, async (observer) => {
        await observer.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
        const visible = async () =>
          (
            await observer.query<{ record: boolean; mainnet: boolean }>(
              `SELECT EXISTS (SELECT FROM pg_catalog.pg_class WHERE relname=$1) AS record,
              EXISTS (SELECT FROM pg_catalog.pg_namespace WHERE nspname='mainnet') AS mainnet`,
              [placementRecord.name],
            )
          ).rows[0];
        const keys = await legacyKeys(observer);
        const names = keys.map((row) => row.name);
        let beforeKeys;
        let insideDelta;
        let beforeCommit;
        let inside;
        const inspect: Move = (
          db,
          time,
          mode,
          log,
          runId,
          endpointDigest,
          gate,
        ) =>
          move(db, time, mode, log, runId, endpointDigest, async (...args) => {
            await gate!(...args);
            const state = await readPlacement(db, { endpointDigest });
            inside = state.state === "pending" && state.record.runId === runId;
            insideDelta = await savedDelta(db);
            await expectDeltaFunctions(db, insideDelta);
            expectDeltaIndexes(insideDelta, keys);
            beforeKeys = await liveKeyNames(observer, names);
            beforeCommit = await visible();
          });
        const exit = await execute("run", database, directory, inspect);
        expect(beforeKeys).toEqual(
          names.map((name) => ({ name, schema: "public" })),
        );
        expect(await liveKeyNames(observer, names)).toEqual([]);
        expect(await savedDelta(observer)).toEqual(insideDelta);
        expect({
          inside,
          beforeCommit,
          afterCommit: await visible(),
          exit,
        }).toEqual({
          inside: true,
          beforeCommit: { record: false, mainnet: false },
          afterCommit: { record: true, mainnet: true },
          exit: 0,
        });
        await observer.query("ROLLBACK");
      });
    }, 30_000);

    // These cases run a full move and use this file's usual timeout because hosted runners are several times slower than a local machine.
    const outcomeTimeout = 15_000;

    async function originalLayout(db: Client) {
      return {
        schemas: await userSchemas(db),
        record: (
          await db.query(
            "SELECT relname FROM pg_catalog.pg_class WHERE relname=$1",
            [placementRecord.name],
          )
        ).rows,
        keys: await legacyKeys(db),
        definitions: await publicDefinitions(db),
      };
    }

    async function expectRefused(
      database: string,
      mode: "run" | "dry-run",
      diagnostic: string,
      runMove?: Move,
    ) {
      const directory = join(output, randomUUID());
      await withDatabase(database, async (observer) => {
        const before = await originalLayout(observer);
        expect(before.schemas).toEqual(["public"]);
        expect(before.record).toEqual([]);
        const result = execute(mode, database, directory, runMove);
        if (mode === "dry-run") {
          await expect(result).rejects.toThrow(diagnostic);
        } else {
          expect(await result).toBe(1);
          expect(await userSchemas(observer)).toEqual(["public"]);
          expect(
            await readFile(join(directory, "report.md"), "utf8"),
          ).toContain(diagnostic);
        }
        expect(await originalLayout(observer)).toEqual(before);
      });
    }

    describe("Network cursor keys", { timeout: 15_000 }, () => {
      async function fixture() {
        const database = await copy(`${prefix}_cursor`);
        const seeded = await withDatabase(database, seedCursorKeys);
        const original = await withDatabase(database, (db) =>
          cursorSnapshot(db, "public"),
        );
        return {
          database,
          directory: join(output, randomUUID()),
          original,
          ...seeded,
        };
      }

      it("preserves every other byte of each cursor across the move and way back", async () => {
        const { database, directory, original, present, markers } =
          await fixture();
        const expected = expectedCursorMove(original, present);
        const outputContainsMarker = (line: string) =>
          markers.some((marker) => line.includes(marker));
        let exposed = false;
        const observeLog = (line: string) => {
          exposed ||= outputContainsMarker(line);
        };
        const options = { observeLog };
        expect(
          await execute("run", database, directory, undefined, options),
        ).toBe(0);
        await withDatabase(database, async (db) => {
          expect(
            isDeepStrictEqual(
              await cursorSnapshot(db, "shared"),
              expected.rows,
            ),
          ).toBe(true);
          expect((await savedDelta(db)).keys).toEqual(expected.keys);
        });
        expect(await readFile(join(directory, "report.md"), "utf8")).toContain(
          'Rows and checksum "shared"."sync_metadata" | PASS',
        );
        expect(
          await execute("rollback", database, directory, undefined, options),
        ).toBe(0);
        const restored = await withDatabase(database, (db) =>
          cursorSnapshot(db, "public"),
        );
        expect(isDeepStrictEqual(restored, original)).toBe(true);
        expect(
          await readFile(join(directory, "rollback-report.md"), "utf8"),
        ).toContain("## Drift: 0 differences");
        for (const file of await readdir(directory))
          observeLog(await readFile(join(directory, file), "utf8"));
        expect(exposed).toBe(false);
      });

      it("accepts the recorded checksum change of the renamed cursors", async () => {
        const { database, directory } = await fixture();
        const exit = await execute("run", database, directory);
        const report = await readFile(join(directory, "report.md"), "utf8");
        expect(
          report.includes('Rows and checksum "shared"."sync_metadata" | PASS'),
        ).toBe(true);
        expect(exit).toBe(0);
      });

      it("publishes the renamed cursors and placement record at the same commit", async () => {
        const { database, directory, original, present } = await fixture();
        const expected = expectedCursorMove(original, present);
        await withDatabase(database, async (observer) => {
          await observer.query(
            "BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY",
          );
          const visible = async () =>
            (
              await observer.query<{
                record: boolean;
                old: boolean;
                locked: boolean;
              }>(
                `SELECT to_regclass($1) IS NOT NULL AS record,
              EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE c.relname='sync_metadata' AND n.nspname='public') AS old,
              EXISTS (SELECT FROM pg_locks l JOIN pg_class c ON c.oid=l.relation
                WHERE c.relname='sync_metadata' AND l.granted AND l.mode='AccessExclusiveLock'
                AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS locked`,
                [qualified(placementRecord.schema, placementRecord.name)],
              )
            ).rows[0];
          let snapshotAtGate: string | undefined;
          const inspect: Move = (db, time, mode, log, id, endpoint, gate) =>
            move(db, time, mode, log, id, endpoint, async (...args) => {
              await gate!(...args);
              expect(
                isDeepStrictEqual(
                  await cursorSnapshot(db, "shared"),
                  expected.rows,
                ),
              ).toBe(true);
              expect((await savedDelta(db)).keys).toEqual(expected.keys);
              expect(await visible()).toEqual({
                record: false,
                old: true,
                locked: true,
              });
              snapshotAtGate = (
                await observer.query<{ snapshot: string }>(
                  "SELECT pg_catalog.pg_current_snapshot()::text AS snapshot",
                )
              ).rows[0].snapshot;
            });
          expect(await execute("run", database, directory, inspect)).toBe(0);
          expect(snapshotAtGate).toBeDefined();
          // The table lock prevents reading the rows at the gate. Check their committed versions against that snapshot.
          const visibleAtGate = await observer.query(
            `SELECT key FROM shared.sync_metadata
            WHERE key=ANY($1::text[]) AND pg_catalog.pg_visible_in_snapshot(xmin::text::xid8, $2::pg_snapshot)`,
            [expected.keys.map(({ to }) => to), snapshotAtGate],
          );
          expect(visibleAtGate.rows).toEqual([]);
          expect(await visible()).toEqual({
            record: true,
            old: false,
            locked: false,
          });
          expect(
            isDeepStrictEqual(
              await cursorSnapshot(observer, "shared"),
              expected.rows,
            ),
          ).toBe(true);
          expect((await savedDelta(observer)).keys).toEqual(expected.keys);
          await observer.query("ROLLBACK");
        });
      });

      it("rolls back the cursor renames and placement record in a dry run", async () => {
        const { database, directory, original, present } = await fixture();
        const expected = expectedCursorMove(original, present);
        let inspected = false;
        const inspect: Move = (db, time, ...args) =>
          move(
            db,
            (name, run) =>
              time(name, async () => {
                if (name === "Rollback") {
                  expect(
                    isDeepStrictEqual(
                      await cursorSnapshot(db, "shared"),
                      expected.rows,
                    ),
                  ).toBe(true);
                  expect((await savedDelta(db)).keys).toEqual(expected.keys);
                  inspected = true;
                }
                return run();
              }),
            ...args,
          );
        await withDatabase(database, async (observer) => {
          const layout = await originalLayout(observer);
          expect(await execute("dry-run", database, directory, inspect)).toBe(
            0,
          );
          expect(inspected).toBe(true);
          expect(await userSchemas(observer)).toEqual(["public"]);
          expect(await originalLayout(observer)).toEqual(layout);
          expect(
            isDeepStrictEqual(
              await cursorSnapshot(observer, "public"),
              original,
            ),
          ).toBe(true);
        });
      });

      const { causes } = interruptionCauses(() => admin, withDatabase);
      it.each(Object.entries(causes))(
        "rolls back a forward cursor rename interrupted by %s",
        async (_name, fault) => {
          const { database, directory, original } = await fixture();
          const stage = "Rename Network cursor keys";
          let interrupted = false;
          const inject: Move = (db, time, ...args) =>
            move(
              db,
              (name, run) =>
                time(name, async () => {
                  if (name === stage) {
                    interrupted = true;
                    await fault(db, stage);
                  }
                  return run();
                }),
              ...args,
            );
          await withDatabase(database, async (observer) => {
            const layout = await originalLayout(observer);
            expect(await execute("run", database, directory, inject)).toBe(1);
            expect(interrupted).toBe(true);
            expect(await userSchemas(observer)).toEqual(["public"]);
            expect(await originalLayout(observer)).toEqual(layout);
            expect(
              isDeepStrictEqual(
                await cursorSnapshot(observer, "public"),
                original,
              ),
            ).toBe(true);
          });
        },
      );

      describe.each(["run", "dry-run"] as const)("%s", (mode) => {
        it.each(["equal cursor", "without unique index", "unknown key"])(
          "refuses an existing Mainnet cursor with %s",
          async (kind) => {
            const { database, present } = await fixture();
            const target =
              kind === "unknown key"
                ? "mainnet:anything"
                : `mainnet:${present[0]}`;
            await withDatabase(database, async (db) => {
              if (kind === "without unique index")
                await db.query("DROP INDEX public.sync_metadata_key_key");
              await db.query(
                `INSERT INTO public.sync_metadata (id, key, "cursorId", "lastSyncedAt", "updatedAt")
                SELECT gen_random_uuid(), $1, "cursorId", "lastSyncedAt", "updatedAt"
                FROM public.sync_metadata WHERE key=$2`,
                [target, present[0]],
              );
              const before = await cursorSnapshot(db, "public");
              await expectRefused(database, mode, target);
              expect(
                isDeepStrictEqual(await cursorSnapshot(db, "public"), before),
              ).toBe(true);
            });
          },
        );
      });
    });

    const outcomeStage = "Check outcome before commit";
    function atStage(stage: string, statement: string): Move {
      return (db, time, ...rest) =>
        move(
          db,
          (name, run) =>
            time(name, async () => {
              if (name === stage) await db.query(statement);
              return run();
            }),
          ...rest,
        );
    }

    it.each(["run", "dry-run"] as const)(
      "compares the moved routine body with the assets in %s",
      async (mode) => {
        const database = await copy(`${prefix}_asset_body`);
        await expectRefused(
          database,
          mode,
          "mainnet.history_job_amount(pg_catalog.text)",
          atStage(
            "Read final split catalog",
            "CREATE OR REPLACE FUNCTION mainnet.history_job_amount(job_id text) RETURNS bigint LANGUAGE sql STABLE AS 'SELECT 1::bigint'",
          ),
        );
      },
      outcomeTimeout,
    );

    it.each(["run", "dry-run"] as const)(
      "refuses an enabled event trigger before schema creation in %s",
      async (mode) => {
        const database = await copy(`${prefix}_start`);
        await withDatabase(database, async (db) => {
          await db.query(`CREATE SEQUENCE information_schema.fixture_progress_count;
          CREATE FUNCTION information_schema.fixture_progress() RETURNS integer LANGUAGE sql AS
            'SELECT is_called::integer FROM information_schema.fixture_progress_count';
          CREATE FUNCTION information_schema.fixture_count_schema() RETURNS event_trigger LANGUAGE plpgsql AS
            $$ BEGIN PERFORM nextval('information_schema.fixture_progress_count'); END $$;
          CREATE EVENT TRIGGER fixture_count_schema ON ddl_command_end WHEN TAG IN ('CREATE SCHEMA')
            EXECUTE FUNCTION information_schema.fixture_count_schema();`);
          await expectRefused(
            database,
            mode,
            'Enabled event trigger "fixture_count_schema"',
          );
          expect(
            (
              await db.query(
                "SELECT information_schema.fixture_progress() AS advanced",
              )
            ).rows,
          ).toEqual([{ advanced: 0 }]);
        });
      },
      outcomeTimeout,
    );

    describe.each(["run", "dry-run"] as const)(
      "final outcome in %s",
      (mode) => {
        const table = qualified(placementRecord.schema, placementRecord.name);
        it.each([
          [
            "requires the mover's search path",
            "SET LOCAL search_path TO preprod, shared, public, pg_temp",
            "Unexpected search path",
          ],
          [
            "requires row security to be disabled",
            `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
            "Placement record row security",
          ],
          [
            "requires forced row security to be disabled",
            `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
            "Placement record forced row security",
          ],
          [
            "requires the record to have zero policies",
            `CREATE POLICY fixture_policy ON ${table} USING (true)`,
            "Placement record policies",
          ],
          [
            "compares trigger dependencies by schema-qualified identity",
            `CREATE OR REPLACE TRIGGER calendar_contact_invalidation AFTER INSERT OR UPDATE OR DELETE ON shared.contact
               FOR EACH ROW EXECUTE FUNCTION shared.invalidate_calendar_for_contact_change();
             ALTER TRIGGER calendar_contact_invalidation ON shared.contact DEPENDS ON EXTENSION pg_trgm`,
            "Split outcome differs for triggers: shared.contact.calendar_contact_invalidation",
          ],
          [
            "requires a live payload column",
            `ALTER TABLE ${table} DROP COLUMN payload`,
            "Placement record payload",
          ],
          [
            "requires a jsonb payload",
            `ALTER TABLE ${table} ALTER COLUMN payload TYPE pg_catalog.json USING payload::pg_catalog.json`,
            "Placement record payload",
          ],
          [
            "requires a non-generated payload",
            `ALTER TABLE ${table} RENAME COLUMN payload TO stored_payload;
             ALTER TABLE ${table} ADD COLUMN payload pg_catalog.jsonb GENERATED ALWAYS AS (stored_payload) STORED`,
            "Placement record payload",
          ],
          [
            "requires the heap access method",
            `CREATE ACCESS METHOD fixture_heap TYPE TABLE HANDLER pg_catalog.heap_tableam_handler;
             ALTER TABLE ${table} SET ACCESS METHOD fixture_heap`,
            "Placement record access method",
          ],
          [
            "requires an ordinary record table",
            `ALTER TABLE ${table} RENAME TO fixture_record;
           CREATE VIEW ${table} AS SELECT * FROM public.fixture_record`,
            "Placement record relation kind",
          ],
        ])(
          "%s",
          async (_rule, statement, diagnostic) => {
            const database = await copy(`${prefix}_final`);
            await expectRefused(
              database,
              mode,
              diagnostic,
              atStage(outcomeStage, statement),
            );
          },
          outcomeTimeout,
        );
      },
    );

    const helper = "shared.history_task_amount(pg_catalog.text)";
    it.each(["run", "dry-run"] as const)(
      "accepts routine grants in byte order in %s",
      async (mode) => {
        const database = await copy(`${prefix}_acl`);
        const assets = await copy(
          `${prefix}_acl_assets`,
          decodeURIComponent(base.pathname.slice(1)),
        );
        await buildAssetSplit(url(assets));
        const {
          rows: [asset],
        } = await withDatabase(assets, (db) =>
          db.query<{ ddl: string }>(
            "SELECT pg_catalog.pg_get_functiondef($1::pg_catalog.regprocedure) AS ddl",
            [helper],
          ),
        );

        const grantees = ["Z", "a"].map(
          (letter) => `${prefix}_${mode}_${letter}`,
        );
        for (const role of grantees) {
          await admin.query(`CREATE ROLE ${quote(role)}`);
          roles.add(role);
        }
        const grant = (schema: string) =>
          `GRANT EXECUTE ON FUNCTION ${schema}.history_task_amount(pg_catalog.text) TO ${grantees.map(quote).join(", ")}`;
        const control = `${prefix}_acl_c`;
        await admin.query(
          `CREATE DATABASE ${quote(control)} TEMPLATE template0 LOCALE_PROVIDER libc LOCALE 'C' ENCODING 'UTF8'`,
        );
        databases.add(control);
        const byteOrdered = await withDatabase(control, async (db) => {
          await db.query(
            `CREATE SCHEMA shared; SET check_function_bodies TO off; ${asset.ddl}; ${grant("shared")}`,
          );
          return (await readAssetOutcome(db)).routines[helper];
        });
        const { default: reference } = await import("./split-outcome.json", {
          with: { type: "json" },
        });
        vi.doMock("./split-outcome.json", () => ({
          default: {
            ...reference,
            routines: { ...reference.routines, [helper]: byteOrdered },
          },
        }));
        onTestFinished(() => vi.doUnmock("./split-outcome.json"));

        const directory = join(output, randomUUID());
        await withDatabase(database, (db) => db.query(grant("public")));
        expect(await execute(mode, database, directory)).toBe(0);
        if (mode === "run") await expectPending(database, directory);
        else
          expect(await withDatabase(database, userSchemas)).toEqual(["public"]);
      },
      30_000,
    );

    const contactTrigger = "shared.contact.calendar_contact_invalidation";
    it.each([
      [
        "changed routine body",
        "CREATE OR REPLACE FUNCTION shared.history_task_amount(task_id text) RETURNS bigint LANGUAGE sql STABLE AS 'SELECT 2::bigint'",
        helper,
      ],
      [
        "missing routine",
        "DROP FUNCTION shared.history_task_amount(text)",
        helper,
      ],
      [
        "shared routine",
        "CREATE FUNCTION shared.fixture_value() RETURNS int LANGUAGE sql AS 'SELECT 1'",
        "shared.fixture_value()",
      ],
      [
        "public routine",
        "CREATE FUNCTION public.fixture_value() RETURNS int LANGUAGE sql AS 'SELECT 1'",
        "public.fixture_value()",
      ],
      [
        "routine overload",
        "CREATE FUNCTION mainnet.history_job_amount(i integer) RETURNS bigint LANGUAGE sql AS 'SELECT 1::bigint'",
        "mainnet.history_job_amount(pg_catalog.int4)",
      ],
      [
        "routine property",
        "ALTER FUNCTION shared.history_task_amount(text) SECURITY DEFINER",
        helper,
      ],
      [
        "routine grant",
        `CREATE ROLE ${quote(prefix)}; GRANT EXECUTE ON FUNCTION shared.history_task_amount(text) TO ${quote(prefix)}`,
        helper,
      ],
      [
        "routine owner",
        `CREATE ROLE ${quote(prefix)}; ALTER FUNCTION shared.history_task_amount(text) OWNER TO ${quote(prefix)}`,
        helper,
      ],
      [
        "disabled trigger",
        "ALTER TABLE shared.contact DISABLE TRIGGER calendar_contact_invalidation",
        contactTrigger,
      ],
      [
        "trigger binding",
        `CREATE FUNCTION information_schema.fixture_contact() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END';
        CREATE OR REPLACE TRIGGER calendar_contact_invalidation AFTER INSERT OR DELETE OR UPDATE ON shared.contact
        FOR EACH ROW EXECUTE FUNCTION information_schema.fixture_contact()`,
        contactTrigger,
      ],
      [
        "record trigger",
        `CREATE TRIGGER fixture_record BEFORE UPDATE ON public.sokosumi_network_placement
        FOR EACH ROW EXECUTE FUNCTION pg_catalog.suppress_redundant_updates_trigger()`,
        "public.sokosumi_network_placement.fixture_record",
      ],
      [
        "legacy index",
        'CREATE UNIQUE INDEX "history_kind_entityId_key" ON shared.history(kind, "entityId")',
        'Unexpected legacy index "history_kind_entityId_key"',
      ],
      [
        "record contents",
        `UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(payload,'{delta,functions,0,previous}','"fixture"')`,
        "Placement record differs",
      ],
      [
        "move marker",
        "COMMENT ON SCHEMA mainnet IS 'fixture'",
        "Move marker differs",
      ],
      [
        "holdable cursor",
        "DECLARE fixture_cursor CURSOR WITH HOLD FOR SELECT 1",
        'Open holdable cursor "fixture_cursor"',
      ],
    ])(
      "refuses a different split outcome for %s",
      async (_kind, statement, diagnostic) => {
        const database = await copy(`${prefix}_outcome`);
        await expectRefused(
          database,
          "run",
          diagnostic,
          atStage(outcomeStage, statement),
        );
      },
      outcomeTimeout,
    );

    it(
      "refuses a source trigger disabled before the forward",
      async () => {
        const database = await copy(`${prefix}_disabled_source`);
        // Disabled before the move, so the catalog comparison stays equal.
        // The independent asset split still requires an enabled trigger.
        await withDatabase(database, (db) =>
          db.query(
            "ALTER TABLE public.contact DISABLE TRIGGER calendar_contact_invalidation",
          ),
        );
        await expectRefused(database, "run", contactTrigger);
      },
      outcomeTimeout,
    );

    it(
      "finishes deferred work before the dry run rolls back",
      async () => {
        const database = await copy(`${prefix}_deferred`);
        await expectRefused(
          database,
          "dry-run",
          "Check outcome before commit: operation failed [23503]",
          atStage(
            outcomeStage,
            `CREATE TEMP TABLE fixture_parent (id integer PRIMARY KEY);
         CREATE TEMP TABLE fixture_child (id integer REFERENCES fixture_parent DEFERRABLE INITIALLY DEFERRED);
         INSERT INTO fixture_child VALUES (1)`,
          ),
        );
      },
      outcomeTimeout,
    );

    // From the root with NETWORK_REHEARSAL_TEST_DATABASE_URL pointing to a fresh migrated test database:
    // NETWORK_REHEARSAL_WRITE_OUTCOME=1 HEAVY_RUN_PRIORITY=high ~/.local/bin/heavy-run pnpm --filter @sokosumi/database exec vitest run scripts/network-rehearsal/runner.postgres.test.ts -t "matches the split outcome reference" --maxWorkers=2
    it(
      "matches the split outcome reference built from the assets",
      async () => {
        const database = await copy(
          `${prefix}_asset_outcome`,
          decodeURIComponent(base.pathname.slice(1)),
        );
        await buildAssetSplit(url(database));
        const actual = await withDatabase(database, async (db) => {
          await db.query("BEGIN READ ONLY");
          await readSplitCatalog(db);
          const outcome = await readAssetOutcome(db);
          await db.query("ROLLBACK");
          return outcome;
        });
        const file = new URL("./split-outcome.json", import.meta.url);
        const contents = JSON.stringify(actual, null, 2) + "\n";
        if (process.env.NETWORK_REHEARSAL_WRITE_OUTCOME === "1")
          await writeFile(file, contents);
        expect(contents).toBe(await readFile(file, "utf8"));
      },
      outcomeTimeout,
    );

    describe("event trigger before applying trigger bodies", () => {
      let database: string;
      let directory: string;

      beforeEach(async () => {
        database = await copy(`${prefix}_event_trigger`);
        directory = join(output, randomUUID());
        await withDatabase(database, (db) =>
          db.query(`
            CREATE FUNCTION information_schema.fixture_progress() RETURNS integer
              LANGUAGE sql AS 'SELECT 0';
            CREATE FUNCTION information_schema.fixture_mark_progress() RETURNS event_trigger
              LANGUAGE plpgsql AS $$
              BEGIN
                IF information_schema.fixture_progress() = 0 THEN
                  CREATE OR REPLACE FUNCTION information_schema.fixture_progress() RETURNS integer
                    LANGUAGE sql AS 'SELECT 1';
                END IF;
              END $$;
            CREATE EVENT TRIGGER fixture_mark_progress ON ddl_command_end
              WHEN TAG IN ('CREATE FUNCTION')
              EXECUTE FUNCTION information_schema.fixture_mark_progress();
          `),
        );
      });

      it.each(["run", "dry-run"] as const)(
        "refuses an enabled event trigger on %s and preserves the original catalog",
        async (mode) => {
          await withDatabase(database, async (observer) => {
            const baseline = await publicDefinitions(observer);
            const outside = await splitFunctions(
              observer,
              "information_schema",
            );
            const keys = await legacyKeys(observer);
            const result = execute(mode, database, directory);
            const refusal =
              /Check event triggers: Enabled event trigger "fixture_mark_progress"/;
            if (mode === "dry-run") {
              await expect(result).rejects.toThrow(refusal);
            } else {
              const exit = await result;
              expect(exit).toBe(1);
              expect(
                await readFile(join(directory, "report.md"), "utf8"),
              ).toMatch(refusal);
            }
            expect(await userSchemas(observer)).toEqual(["public"]);
            expect(
              (
                await observer.query("SELECT FROM pg_class WHERE relname=$1", [
                  placementRecord.name,
                ])
              ).rows,
            ).toEqual([]);
            expect(await legacyKeys(observer)).toEqual(keys);
            expect(await publicDefinitions(observer)).toEqual(baseline);
            expect(
              await splitFunctions(observer, "information_schema"),
            ).toEqual(outside);
          });
        },
        30_000,
      );

      it("passes the round trip with a disabled event trigger", async () => {
        await withDatabase(database, async (db) => {
          await db.query("ALTER EVENT TRIGGER fixture_mark_progress DISABLE");
          const before = await publicDefinitions(db);
          expect(await execute("run", database, directory)).toBe(0);
          expect(await execute("rollback", database, directory)).toBe(0);
          expect(await userSchemas(db)).toEqual(["public"]);
          expect(await publicDefinitions(db)).toEqual(before);
        });
      }, 30_000);
    });

    describe("event-trigger catalog lock", () => {
      it.each(["create", "enable"] as const)(
        "holds the catalog against %s until the forward commits the asset definitions",
        async (operation) => {
          const database = await copy(`${prefix}_event_lock`);
          const reference = await copy(
            `${prefix}_asset_split`,
            decodeURIComponent(base.pathname.slice(1)),
          );
          await buildAssetSplit(url(reference));
          await withDatabase(database, async (other) => {
            await other.query(`
              CREATE FUNCTION information_schema.fixture_noop() RETURNS event_trigger
                LANGUAGE plpgsql AS 'BEGIN RETURN; END';
            `);
            const create = `CREATE EVENT TRIGGER fixture_noop ON ddl_command_end
              EXECUTE FUNCTION information_schema.fixture_noop()`;
            if (operation === "enable") {
              await other.query(create);
              await other.query("ALTER EVENT TRIGGER fixture_noop DISABLE");
            }
            let outcome: string | undefined;
            const inspect: Move = (db, time, ...rest) =>
              move(
                db,
                (stage, run) =>
                  time(stage, async () => {
                    if (stage === "Drop legacy unique indexes") {
                      await other.query(
                        "BEGIN; SET LOCAL lock_timeout='300ms'",
                      );
                      try {
                        await other.query(
                          operation === "create"
                            ? create
                            : "ALTER EVENT TRIGGER fixture_noop ENABLE",
                        );
                        outcome = "applied";
                      } catch (error) {
                        outcome = (error as { code: string }).code;
                      } finally {
                        await other.query("ROLLBACK");
                      }
                    }
                    return run();
                  }),
                ...rest,
              );
            expect(
              await execute("run", database, join(output, operation), inspect),
            ).toBe(0);
            expect(outcome).toBe("55P03");
            await withDatabase(reference, async (assetDb) => {
              for (const schema of ["shared", "mainnet", "preprod"]) {
                const expected = await splitFunctions(assetDb, schema);
                const actual = await splitFunctions(other, schema);
                const definitions = (rows: typeof actual) =>
                  Object.fromEntries(
                    rows.map((fn) => [fn.signature, fn.definition]),
                  );
                expect(definitions(actual)).toEqual(definitions(expected));
              }
            });
          });
        },
        30_000,
      );

      it.each([
        ["run", "create"],
        ["run", "enable"],
        ["dry-run", "create"],
        ["dry-run", "enable"],
      ] as const)(
        "%s refuses a late %s of an event trigger and preserves the public catalog",
        async (mode, operation) => {
          const database = await copy(`${prefix}_late_event`);
          const directory = join(output, randomUUID());
          await withDatabase(database, async (other) => {
            const baseline = await publicDefinitions(other);
            const keys = await legacyKeys(other);
            await other.query(`
              CREATE FUNCTION information_schema.fixture_observe_view() RETURNS event_trigger
                LANGUAGE plpgsql AS 'BEGIN RETURN; END'
            `);
            const create = `CREATE EVENT TRIGGER fixture_observe_view ON ddl_command_end
              WHEN TAG IN ('CREATE VIEW') EXECUTE FUNCTION information_schema.fixture_observe_view()`;
            if (operation === "enable") {
              await other.query(create);
              await other.query(
                "ALTER EVENT TRIGGER fixture_observe_view DISABLE",
              );
            }
            await other.query("BEGIN");
            await other.query(
              operation === "create"
                ? create
                : "ALTER EVENT TRIGGER fixture_observe_view ENABLE",
            );
            const publish: Move = (db, time, ...rest) =>
              move(
                db,
                (stage, run) =>
                  time(stage, async () => {
                    const result = await run();
                    if (stage === "Apply trigger bodies")
                      await other.query("COMMIT");
                    return result;
                  }),
                ...rest,
              );
            const result = execute(mode, database, directory, publish);
            const refusal = 'Enabled event trigger "fixture_observe_view"';
            if (mode === "dry-run") {
              await expect(result).rejects.toThrow(refusal);
            } else {
              expect(await result).toBe(1);
              expect(
                await readFile(join(directory, "report.md"), "utf8"),
              ).toContain(refusal);
            }
            expect(await userSchemas(other)).toEqual(["public"]);
            expect(
              (
                await other.query("SELECT FROM pg_class WHERE relname=$1", [
                  placementRecord.name,
                ])
              ).rows,
            ).toEqual([]);
            expect(await legacyKeys(other)).toEqual(keys);
            expect(await publicDefinitions(other)).toEqual(baseline);
          });
        },
        30_000,
      );

      it("rolls back the forward when the catalog is already locked", async () => {
        const database = await copy(`${prefix}_event_busy`);
        const directory = join(output, "event-busy");
        await withDatabase(database, async (other) => {
          const keys = await legacyKeys(other);
          await other.query("BEGIN");
          try {
            await other.query(
              "LOCK TABLE pg_catalog.pg_event_trigger IN ROW EXCLUSIVE MODE",
            );
            expect(await execute("run", database, directory)).toBe(1);
          } finally {
            await other.query("ROLLBACK");
          }
          expect(
            await readFile(join(directory, "report.md"), "utf8"),
          ).toContain("Check event triggers: operation failed [55P03]");
          expect(await userSchemas(other)).toEqual(["public"]);
          expect(
            (
              await other.query("SELECT FROM pg_class WHERE relname=$1", [
                placementRecord.name,
              ])
            ).rows,
          ).toEqual([]);
          expect(await legacyKeys(other)).toEqual(keys);
        });
      }, 30_000);
    });

    it("reports a recorded index absent from the baseline", async () => {
      const database = await copy(`${prefix}_late_index`);
      const directory = join(output, "late-index");
      await withDatabase(database, async (observer) => {
        const [key] = await legacyKeys(observer);
        const name = qualified("public", key.name);
        const {
          rows: [index],
        } = await observer.query<{ definition: string }>(
          "SELECT pg_get_indexdef($1::regclass) AS definition",
          [name],
        );
        await observer.query(`DROP INDEX ${name}`);
        const restore: Move = async (...args) => {
          await observer.query(index.definition);
          return move(...args);
        };
        const exit = await execute("run", database, directory, restore);
        expect(
          (await savedDelta(observer)).indexes.map((index) => index.name),
        ).toContain(key.name);
        expect(await liveKeyNames(observer, [key.name])).toEqual([]);
        expect(exit).toBe(1);
        const report = await readFile(join(directory, "report.md"), "utf8");
        expect(
          report
            .split("\n")
            .some((line) => line.includes(key.name) && line.includes("FAIL")),
        ).toBe(true);
      });
    }, 30_000);

    it("records the committed index replacement under the relocation locks", async () => {
      const database = await copy(`${prefix}_capture`);
      const directory = join(output, "capture");
      const keys = await withDatabase(database, legacyKeys);
      const legacy = keys.find((k) => k.table === "history")!;
      let replacement;
      const inspect: Move = (db, time, ...rest) =>
        move(
          db,
          (stage, run) =>
            time(stage, async () => {
              if (stage === "Compare TASK History amounts on today's layout")
                await withDatabase(database, async (other) => {
                  await other.query(
                    "BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL search_path TO public",
                  );
                  await other.query(
                    `DROP INDEX ${qualified("public", legacy.name)}`,
                  );
                  await other.query(
                    `CREATE UNIQUE INDEX ${quote(legacy.name)} ON public.history ("entityId", kind)`,
                  );
                  replacement = (
                    await other.query(
                      "SELECT pg_get_indexdef($1::regclass,0,true) AS definition",
                      [qualified("public", legacy.name)],
                    )
                  ).rows[0].definition;
                  await other.query("COMMIT");
                });
              return run();
            }),
          ...rest,
        );
      expect(await execute("run", database, directory, inspect)).toBe(1);
      expect(typeof replacement).toBe("string");
      const delta = await withDatabase(database, savedDelta);
      expect(
        delta.indexes.find((i) => i.name === legacy.name)?.definition,
      ).toEqual(replacement);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(
        report
          .split("\n")
          .some((line) => line.includes(legacy.name) && line.includes("FAIL")),
      ).toBe(true);
    }, 30_000);

    it.each(["untagged Job", "uncovered function", "dry run"])(
      "preserves the original definitions after %s",
      async (kind) => {
        const database = await copy(`${prefix}_preserved`);
        await withDatabase(database, async (db) => {
          if (kind === "untagged Job")
            await db.query(
              "UPDATE public.history SET network=NULL WHERE kind='JOB'",
            );
          const baseline = await publicDefinitions(db);
          const run = move(
            db,
            async (stage, act) => {
              if (
                stage === "Check trigger body coverage" &&
                kind === "uncovered function"
              )
                await db.query(
                  "CREATE FUNCTION shared.fixture_uncovered() RETURNS int LANGUAGE sql AS 'SELECT 1'",
                );
              return act();
            },
            kind === "dry run" ? "dry-run" : "move",
            () => {},
            randomUUID(),
            digest(database),
          );
          if (kind === "dry run") await run;
          else
            await expect(run).rejects.toThrow(
              kind === "untagged Job"
                ? /History JOB Network tags/
                : /fixture_uncovered/,
            );
          expect(await userSchemas(db)).toEqual(["public"]);
          expect(
            (
              await db.query("SELECT FROM pg_class WHERE relname=$1", [
                placementRecord.name,
              ])
            ).rows,
          ).toEqual([]);
          expect(
            (
              await db.query(
                "SELECT FROM pg_proc WHERE proname='fixture_uncovered'",
              )
            ).rows,
          ).toEqual([]);
          expect(await publicDefinitions(db)).toEqual(baseline);
        });
      },
      30_000,
    );

    it("passes the seeded move, exercises the writes, and reverses to the original catalog", async () => {
      const database = await copy(`${prefix}_clean`);
      const directory = join(output, "clean");
      const baseline = await withDatabase(database, publicDefinitions);
      const keys = await withDatabase(database, legacyKeys);
      expect(await execute("dry-run", database, directory)).toBe(0);
      const exit = await execute("run", database, directory);
      const firstRun = await expectPending(database, directory);
      await withDatabase(database, async (db) => {
        expect(
          await liveKeyNames(
            db,
            keys.map((k) => k.name),
          ),
        ).toEqual([]);
        expectDeltaIndexes(await savedDelta(db), keys);
        await db.query("BEGIN");
        try {
          const id = uuidv7();
          for (const network of ["mainnet", "preprod"]) {
            if (network === "preprod") {
              await db.query(
                `INSERT INTO preprod."AgentPricing"(id,"updatedAt","pricingType") SELECT id,now(),'FREE' FROM mainnet."AgentPricing"`,
              );
              // The two Network schemas have distinct enum types.
              await db.query(`INSERT INTO preprod."Agent"(id,"updatedAt","blockchainIdentifier",name,"lastUptimeCheck","uptimeCount","uptimeCheckCount","pricingId","isShown")
                SELECT id,"updatedAt","blockchainIdentifier",name,"lastUptimeCheck","uptimeCount","uptimeCheckCount","pricingId","isShown" FROM mainnet."Agent"`);
            }
            await db.query(
              `INSERT INTO ${qualified(network, "Job")}(id,"updatedAt","agentId","agentJobId","jobType","workspaceId")
              SELECT $1,now(),"agentId",$1,'FREE',"workspaceId" FROM mainnet."Job" WHERE id='fixture-job'`,
              [id],
            );
            const tags = await db.query(
              "SELECT network FROM shared.history WHERE kind='JOB' AND \"entityId\"=$1 ORDER BY network",
              [id],
            );
            expect(tags.rows.map((r) => r.network)).toEqual(
              network === "mainnet" ? ["mainnet"] : ["mainnet", "preprod"],
            );
          }
        } finally {
          await db.query("ROLLBACK");
        }
      });
      expect(exit).toBe(0);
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
      expect(report).not.toContain("ticket 54 undecided");
      for (const gate of [
        "Each Network's task_event_charge CHECK accepts only its own tag | PASS",
        "Each Network's soko_bot_delegation_job CHECK accepts only its own tag | PASS",
        "Preprod is empty | PASS",
        "Orphans on catalogued keys | PASS",
        "Preprod-tagged Soko Bot delegations | PASS",
        "Preprod-tagged Soko Bot schedules | PASS",
        "Retired link columns absent | PASS",
        "Crossing keys match the Ticket 54 manifest | PASS",
        "Native constraint present (manifest asserted before commit)",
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
      const rollbackReport = await readFile(
        join(directory, "rollback-report.md"),
        "utf8",
      );
      expect(rollbackReport).toContain("## Way back: PASS");
      expect(rollbackReport).toContain("## Drift: 0 differences");
      expect(
        await readFile(join(directory, "catalog.rollback.json"), "utf8"),
      ).toEqual(await readFile(join(directory, "catalog.before.json"), "utf8"));
      expect(await withDatabase(database, publicDefinitions)).toEqual(baseline);
      expect(await withDatabase(database, userSchemas)).toEqual(["public"]);
      const next = join(output, "second-forward");
      expect(await execute("run", database, next)).toBe(0);
      expect(await expectPending(database, next)).not.toBe(firstRun);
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
        const corruptMove: Move = (db, time, ...rest) =>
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
            ...rest,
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
      const directory = join(output, "preprod-schedule-commit");
      let injected = false;
      const corruptMove: Move = (db, time, ...rest) =>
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
          ...rest,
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
      const legacy = await withDatabase(database, async (db) => {
        await db.query("BEGIN");
        const catalog = await readCatalog(db, ["public"]);
        await db.query("ROLLBACK");
        return catalog.filter(
          (row) => row.kind === "function" && row.definition,
        );
      });
      await beforeSmoke(async (db) => {
        await db.query("BEGIN; SET LOCAL check_function_bodies = off");
        for (const row of legacy) {
          const schema = destination(row);
          for (const target of schema === "mainnet"
            ? [schema, "preprod"]
            : [schema]) {
            await db.query(
              `SET LOCAL search_path TO ${quote(target)}, shared, public`,
            );
            await db.query(row.definition!);
          }
        }
        await db.query("COMMIT");
      });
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
      await beforeSmoke((db) =>
        db.query(`
        CREATE OR REPLACE FUNCTION mainnet.sync_history_from_job_input() RETURNS trigger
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
      expect(await execute("run", database, join(output, "inventory"))).toBe(0);
      expect(probeKeys(writeProbes())).toEqual(await triggerKeys(database));
    }, 15_000);

    const triggerInventoryCases = [
      [
        "a trigger without a probe",
        "shared.task.t_extra",
        (
          schema: string,
        ) => `CREATE TRIGGER t_extra BEFORE INSERT ON ${schema}.task
           FOR EACH ROW WHEN (false) EXECUTE FUNCTION ${schema}.task_assign_number()`,
        /No probe for "shared"\."task"\."t_extra"/,
      ],
      [
        "a probe without its trigger",
        "shared.contact.calendar_contact_invalidation",
        (schema: string) =>
          `DROP TRIGGER calendar_contact_invalidation ON ${schema}.contact`,
        /Probe for a trigger that does not exist: "shared"\."contact"\."calendar_contact_invalidation"/,
      ],
    ] as const;

    it.each(triggerInventoryCases)(
      "refuses %s before the move commits",
      async (_kind, key, fault) => {
        const database = await copy(`${prefix}_trigger_set`);
        await withDatabase(database, (db) => db.query(fault("public")));
        await expectRefused(
          database,
          "run",
          `Split outcome differs for triggers: ${key}`,
        );
      },
      outcomeTimeout,
    );

    it.each(triggerInventoryCases)(
      "reports %s in the committed split",
      async (_kind, _key, fault, failure) => {
        const database = await copy(`${prefix}_trigger_smoke`);
        expect(await execute("run", database, join(output, randomUUID()))).toBe(
          0,
        );
        await withDatabase(database, async (db) => {
          await db.query(fault("shared"));
          await db.query("BEGIN READ ONLY");
          const keys = (await readSplitCatalog(db))
            .filter((row) => row.kind === "trigger")
            .map(
              (row) => qualified(row.schema, row.table) + "." + quote(row.name),
            );
          await db.query("ROLLBACK");
          const { evidence } = await writeSmoke(
            db,
            await applicationRoles(db, []),
          );
          expect(triggerFiringChecks(keys, evidence)).toContainEqual(
            expect.objectContaining({
              pass: false,
              detail: expect.stringMatching(failure),
            }),
          );
        });
      },
      outcomeTimeout,
    );

    it("fails a trigger whose WHEN clause the probe values do not meet", async () => {
      const database = await copy(`${prefix}_when`);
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
      await beforeSmoke((db) =>
        db.query(
          "ALTER TABLE shared.contact DISABLE TRIGGER calendar_contact_invalidation",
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
      // The first call writes the row again, which fires the trigger a second time.
      await beforeSmoke((db) =>
        db.query(`CREATE OR REPLACE FUNCTION shared.invalidate_calendar_for_contact_change()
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
      // Zero firings on the login path; on the schema path every write also
      // updates a side row, which fires the trigger a second time: 0 + 6 = 6.
      await beforeSmoke((db) =>
        db.query(`
          INSERT INTO shared.contact(id, "workspaceId", name, "updatedAt")
            VALUES ('00000000-0000-4000-8000-000000000042',
              '00000000-0000-4000-8000-000000000040', 'Side', now());
          CREATE OR REPLACE FUNCTION shared.invalidate_calendar_for_contact_change()
            RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
              IF pg_trigger_depth() = 1 THEN
                UPDATE shared.contact SET "updatedAt" = "updatedAt"
                  WHERE id = '00000000-0000-4000-8000-000000000042';
              END IF;
              RETURN NULL; END $$;
          DROP TRIGGER calendar_contact_invalidation ON shared.contact;
          CREATE TRIGGER calendar_contact_invalidation
            AFTER INSERT OR DELETE OR UPDATE ON shared.contact FOR EACH ROW
            WHEN (current_setting('search_path') = '"shared"')
            EXECUTE FUNCTION shared.invalidate_calendar_for_contact_change()`),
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
      // The refusing function passes the write through for this smoke.
      await beforeSmoke((db) =>
        db.query(`CREATE OR REPLACE FUNCTION shared.reject_soko_bot_admin_action_mutation()
        RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`),
      );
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
        const injected: Move = async (db, time, ...rest) => {
          const result = await move(db, time, ...rest);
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
        const sequenceState = () =>
          withDatabase(
            database,
            async (observer) =>
              (
                await observer.query(`SELECT last_value::text, is_called, seqcache::text FROM shared.calendar_invalidation_revision_seq,
            pg_catalog.pg_sequence WHERE seqrelid = 'shared.calendar_invalidation_revision_seq'::regclass`)
              ).rows,
          );
        const before = await tables();
        await db.query(
          "ALTER SEQUENCE shared.calendar_invalidation_revision_seq CACHE 7",
        );
        const position = await sequenceState();
        expect(position).toHaveLength(1);
        expect(position[0].seqcache).toBe("7");
        const { checks } = await writeSmoke(db, await applicationRoles(db, []));
        expect(checks.every(({ pass }) => pass)).toBe(true);
        expect(await sequenceState()).toEqual(position);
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
        await withDatabase(database, async (db) => {
          await db.query("BEGIN READ ONLY; SET LOCAL row_security = off");
          await lockSchemas(db);
          const endpointDigest = digest(
            JSON.stringify([base.hostname, base.port]),
          );
          const state = await readPlacement(db, { endpointDigest });
          if (kind === "foreign") {
            expect(state).toEqual({
              state: "invalid",
              check: "binding databaseOid",
            });
          } else {
            expect(state.state).toBe("pending");
          }
          await db.query("ROLLBACK");
        });
        expect(await execute("rollback", database, directory)).toBe(1);
        expect(
          await readFile(join(directory, "rollback-report.md"), "utf8"),
        ).toContain("## Way back: FAIL");
        expect(await withDatabase(database, userSchemas)).toEqual([
          "mainnet",
          "preprod",
          "public",
          "shared",
        ]);
      },
      15_000,
    );
    describe("Ticket 54 crossing-key assertions", { timeout: 15_000 }, () => {
      // Multi-database cases copy 3-4 fixtures and run 7-10 refusal passes, which exceeds 15s on slower hosted runners.
      const multiPassTimeout = 30_000;

      async function publicSnapshot(database: string) {
        return withDatabase(database, async (db) => {
          const layout = await originalLayout(db);
          const { rows } = await db.query<{ name: string }>(`
            SELECT tablename AS name FROM pg_catalog.pg_tables
            WHERE schemaname = 'public' ORDER BY tablename COLLATE "C"
          `);
          const summaries: Record<string, unknown> = {};
          for (const { name } of rows) {
            summaries[name] = await summarizeTable(db, {
              schema: "public",
              name,
            });
          }
          return { layout, summaries };
        });
      }

      async function expectDirectMoveRefused(
        database: string,
        mode: "move" | "dry-run",
        diagnostic: string | RegExp,
        stageHook?: { stage: string; sql: string },
      ) {
        const before = await publicSnapshot(database);
        await withDatabase(database, async (db) => {
          const measure = recordTiming([]);
          const timed: typeof measure = stageHook
            ? (name, run) =>
                measure(name, async () => {
                  if (name === stageHook.stage) await db.query(stageHook.sql);
                  return run();
                })
            : measure;
          await expect(
            move(db, timed, mode, () => {}, randomUUID(), digest(database)),
          ).rejects.toThrow(diagnostic);
        });
        expect(await publicSnapshot(database)).toEqual(before);
      }

      async function expectPreMoveRefused(
        database: string,
        diagnostic: string | RegExp,
        gateName: string,
      ) {
        const before = await publicSnapshot(database);
        const directory = join(output, randomUUID());
        expect(await execute("run", database, directory)).toBe(1);
        const report = await readFile(join(directory, "report.md"), "utf8");
        expect(report).toContain(`${gateName} | FAIL`);
        if (typeof diagnostic === "string")
          expect(report).toContain(diagnostic);
        else expect(report).toMatch(diagnostic);
        expect(report).toContain(
          "Pre-move gates failed. The move did not run.",
        );
        expect(await publicSnapshot(database)).toEqual(before);
      }

      it.each([
        ["taskEvent", "transactionId"],
        ["soko_bot_delegation", "jobId"],
      ] as const)(
        "refuses retired column %s.%s before and inside the move",
        async (table, column) => {
          const database = await copy(`${prefix}_retired_${table}`);
          await withDatabase(database, (db) =>
            db.query(
              `ALTER TABLE public.${quote(table)} ADD COLUMN ${quote(column)} text`,
            ),
          );
          await expectPreMoveRefused(
            database,
            `public.${table}.${column}`,
            "Retired link columns absent",
          );
          for (const mode of ["move", "dry-run"] as const) {
            await expectDirectMoveRefused(
              database,
              mode,
              `shared.${table}.${column}`,
            );
          }
        },
      );

      it("refuses a Preprod-tagged Soko Bot delegation before and inside the move", async () => {
        const insertDelegation = (schema: string) =>
          `INSERT INTO ${qualified(schema, "soko_bot_delegation")}
            (id, "updatedAt", "turnId", "toolCallId", kind, action, network)
           VALUES ('00000000-0000-4000-8000-000000000060', now(),
             '00000000-0000-4000-8000-000000000051', 'fixture-delegation', 'JOB', 'hire', 'preprod')`;

        const preMoveDb = await copy(`${prefix}_preprod_delegation_pre`);
        await withDatabase(preMoveDb, (db) =>
          db.query(insertDelegation("public")),
        );
        await expectPreMoveRefused(
          preMoveDb,
          "preprod_soko_bot_delegations = 1",
          "Preprod-tagged Soko Bot delegations",
        );

        const inMoveDb = await copy(`${prefix}_preprod_delegation_in`);
        for (const mode of ["move", "dry-run"] as const) {
          await expectDirectMoveRefused(
            inMoveDb,
            mode,
            "Preprod-tagged Soko Bot delegations: Expected zero. preprod_soko_bot_delegations = 1",
            {
              stage: "Assert placement and gates before commit",
              sql: insertDelegation("shared"),
            },
          );
        }
      });

      const seedChargedFixtureTask = `
        INSERT INTO public."Transaction"(id, amount, "userId", "updatedAt")
          VALUES ('fixture-task-debit', -25, 'fixture-user', now()),
                 ('fixture-task-credit', 10, 'fixture-user', now());
        INSERT INTO public."taskEvent"(id, "updatedAt", "taskId", network)
          VALUES ('fixture-task-event-debit', now(), 'fixture-task', 'mainnet'),
                 ('fixture-task-event-credit', now(), 'fixture-task', 'mainnet');
        INSERT INTO public.task_event_charge("taskEventId", network, "transactionId")
          VALUES ('fixture-task-event-debit', 'mainnet', 'fixture-task-debit'),
                 ('fixture-task-event-credit', 'mainnet', 'fixture-task-credit');
        INSERT INTO public."taskEvent"(id, "updatedAt", "taskId", cents)
          VALUES ('fixture-task-event-unlinked', now(), 'fixture-task', 100);
        INSERT INTO public.task(id, "updatedAt", name, "workspaceId")
          VALUES ('fixture-task-uncharged', now(), 'Uncharged', '00000000-0000-4000-8000-000000000040');
      `;

      it("passes TASK History amounts on both layouts, records timings, and leaves the way back untouched", async () => {
        const database = await copy(`${prefix}_task_history_clean`);
        await withDatabase(database, (db) => db.query(seedChargedFixtureTask));
        expect(
          await execute("dry-run", database, join(output, randomUUID())),
        ).toBe(0);
        const directory = join(output, randomUUID());
        expect(await execute("run", database, directory)).toBe(0);
        const report = await readFile(join(directory, "report.md"), "utf8");
        expect(report).toContain(
          "TASK History amounts (public) | PASS | Expected zero. task_history_rows_differing = 0",
        );
        expect(report).toContain(
          "TASK History amounts (mainnet) | PASS | Expected zero. task_history_rows_differing = 0",
        );
        const timingsSection = report
          .split("## Phase timings")[1]
          ?.split("\n## ")[0];
        expect(timingsSection).toContain(
          "Compare TASK History amounts on today's layout",
        );
        expect(timingsSection).toContain(
          "Compare TASK History amounts on Mainnet's schema",
        );
        expect(report).toContain(
          "Ticket 18 baseline registration and three-schema Prisma drift (network-deploy, after the move).",
        );
        expect(report).not.toContain("Ticket 33");

        const amounts = await withDatabase(database, async (db) => {
          const { rows } = await db.query<{
            entityId: string;
            amount: string | null;
          }>(
            `SELECT "entityId", amount::text FROM shared.history
             WHERE kind = 'TASK' AND "entityId" IN ('fixture-task', 'fixture-task-uncharged')
             ORDER BY "entityId"`,
          );
          return rows;
        });
        expect(amounts).toEqual([
          { entityId: "fixture-task", amount: "25" },
          { entityId: "fixture-task-uncharged", amount: "0" },
        ]);
        expect(BigInt(amounts[0].amount ?? "0")).toBeGreaterThan(0n);

        expect(await execute("rollback", database, directory)).toBe(0);
        const rollbackReport = await readFile(
          join(directory, "rollback-report.md"),
          "utf8",
        );
        expect(rollbackReport).not.toContain("TASK History amounts");
        expect(rollbackReport).not.toContain("Compare TASK History amounts");
      });

      it.each([
        [
          "differing stored amount",
          true,
          `UPDATE public.history SET amount = amount + 1 WHERE kind = 'TASK' AND "entityId" = 'fixture-task'`,
        ],
        [
          "NULL stored amount",
          false,
          `UPDATE public.history SET amount = NULL WHERE kind = 'TASK' AND "entityId" = 'fixture-task'`,
        ],
        [
          "TASK row without a link and a nonzero amount",
          false,
          `UPDATE public.history SET amount = 5 WHERE kind = 'TASK' AND "entityId" = 'fixture-task'`,
        ],
      ] as const)(
        "refuses a %s before the move and in dry-run with state unchanged",
        async (label, seedCharge, corruptSql) => {
          const slug = label.replaceAll(/\W+/g, "_").toLowerCase();
          const database = await copy(`${prefix}_task_history_pre_${slug}`);
          await withDatabase(database, async (db) => {
            if (seedCharge) await db.query(seedChargedFixtureTask);
            await db.query(corruptSql);
          });
          await expectPreMoveRefused(
            database,
            /task_history_rows_differing = [1-9]/,
            "TASK History amounts (public)",
          );
          const beforeDryRun = await publicSnapshot(database);
          await expect(
            execute("dry-run", database, join(output, randomUUID())),
          ).rejects.toThrow(
            /TASK History amounts \(public\): Expected zero\. task_history_rows_differing = [1-9]/,
          );
          expect(await publicSnapshot(database)).toEqual(beforeDryRun);
          for (const mode of ["move", "dry-run"] as const) {
            await expectDirectMoveRefused(
              database,
              mode,
              /TASK History amounts \(public\): Expected zero\. task_history_rows_differing = [1-9]/,
            );
          }
        },
      );

      it.each([
        [
          "differing stored amount",
          true,
          `UPDATE shared.history SET amount = amount + 1 WHERE kind = 'TASK' AND "entityId" = 'fixture-task'`,
        ],
        [
          "NULL stored amount",
          false,
          `UPDATE shared.history SET amount = NULL WHERE kind = 'TASK' AND "entityId" = 'fixture-task'`,
        ],
        [
          "TASK row without a link and a nonzero amount",
          false,
          `UPDATE shared.history SET amount = 5 WHERE kind = 'TASK' AND "entityId" = 'fixture-task'`,
        ],
      ] as const)(
        "refuses a %s on Mainnet's schema before commit with state unchanged",
        async (label, seedCharge, corruptSql) => {
          const slug = label.replaceAll(/\W+/g, "_").toLowerCase();
          const database = await copy(`${prefix}_task_history_in_${slug}`);
          if (seedCharge) {
            await withDatabase(database, (db) =>
              db.query(seedChargedFixtureTask),
            );
          }
          for (const mode of ["move", "dry-run"] as const) {
            await expectDirectMoveRefused(
              database,
              mode,
              /TASK History amounts \(mainnet\): Expected zero\. task_history_rows_differing = [1-9]/,
              {
                stage: "Compare TASK History amounts on Mainnet's schema",
                sql: corruptSql,
              },
            );
          }
        },
      );

      it(
        "refuses a missing crossing foreign key before and inside the move",
        async () => {
          const droppedBefore = await copy(`${prefix}_missing_fk_pre`);
          await withDatabase(droppedBefore, (db) =>
            db.query(
              'ALTER TABLE public."jobShare" DROP CONSTRAINT "jobShare_jobId_fkey"',
            ),
          );
          await expectPreMoveRefused(
            droppedBefore,
            "Missing crossing foreign key shared.jobShare(jobId) -> mainnet.Job.",
            "Crossing keys match the Ticket 54 manifest",
          );
          for (const mode of ["move", "dry-run"] as const) {
            await expectDirectMoveRefused(
              droppedBefore,
              mode,
              "Missing crossing foreign key shared.jobShare(jobId) -> mainnet.Job.",
            );
          }

          for (const schema of ["mainnet", "preprod"] as const) {
            const database = await copy(`${prefix}_missing_fk_${schema}`);
            for (const mode of ["run", "dry-run"] as const) {
              const before = await publicSnapshot(database);
              await expectRefused(
                database,
                mode,
                `Missing crossing foreign key ${schema}.Job(taskId) -> shared.task.`,
                atStage(
                  "Read final split catalog",
                  `ALTER TABLE ${schema}."Job" DROP CONSTRAINT "Job_taskId_fkey"`,
                ),
              );
              expect(await publicSnapshot(database)).toEqual(before);
            }
          }
        },
        multiPassTimeout,
      );

      it.each(["run", "dry-run"] as const)(
        "refuses an unexpected shared -> preprod foreign key in %s",
        async (mode) => {
          const database = await copy(`${prefix}_shared_preprod_${mode}`);
          const before = await publicSnapshot(database);
          await expectRefused(
            database,
            mode,
            "Unexpected crossing foreign key shared.competitor_check(transactionId) -> preprod.Transaction.",
            atStage(
              "Read final split catalog",
              'ALTER TABLE shared.competitor_check ADD CONSTRAINT fixture_preprod_fk FOREIGN KEY ("transactionId") REFERENCES preprod."Transaction"(id)',
            ),
          );
          expect(await publicSnapshot(database)).toEqual(before);
        },
      );

      it.each([
        [
          "child",
          `ALTER TABLE public.coworker_usage DROP CONSTRAINT "coworker_usage_coworkerId_fkey";
           ALTER TABLE public.soko_bot_usage ADD COLUMN "coworkerId" text;
           ALTER TABLE public.soko_bot_usage ADD CONSTRAINT "coworker_usage_coworkerId_fkey"
             FOREIGN KEY ("coworkerId") REFERENCES public.coworker(id)
             ON DELETE CASCADE ON UPDATE CASCADE`,
          "Unexpected crossing foreign key mainnet.soko_bot_usage(coworkerId) -> shared.coworker.",
        ],
        [
          "sourceColumns",
          `DELETE FROM public.coworker_usage;
           ALTER TABLE public.coworker_usage DROP CONSTRAINT "coworker_usage_userId_fkey";
           ALTER TABLE public.coworker_usage ADD CONSTRAINT "coworker_usage_userId_fkey"
             FOREIGN KEY ("referenceId") REFERENCES public."user"(id)
             ON DELETE CASCADE ON UPDATE CASCADE`,
          "Unexpected crossing foreign key mainnet.coworker_usage(referenceId) -> shared.user.",
        ],
        [
          "parent",
          `DELETE FROM public.coworker_usage;
           ALTER TABLE public.coworker_usage DROP CONSTRAINT "coworker_usage_userId_fkey";
           ALTER TABLE public.coworker_usage ADD CONSTRAINT "coworker_usage_userId_fkey"
             FOREIGN KEY ("userId") REFERENCES public."organization"(id)
             ON DELETE CASCADE ON UPDATE CASCADE`,
          "Unexpected crossing foreign key mainnet.coworker_usage(userId) -> shared.organization.",
        ],
        [
          "targetColumns",
          `DELETE FROM public.coworker_usage;
           ALTER TABLE public.coworker_usage DROP CONSTRAINT "coworker_usage_userId_fkey";
           ALTER TABLE public.coworker_usage ADD CONSTRAINT "coworker_usage_userId_fkey"
             FOREIGN KEY ("userId") REFERENCES public."user"(email)
             ON DELETE CASCADE ON UPDATE CASCADE`,
          "Crossing foreign key mainnet.coworker_usage(userId) -> shared.user targetColumns differs",
        ],
        [
          "onDelete",
          `ALTER TABLE public."jobShare" DROP CONSTRAINT "jobShare_jobId_fkey";
           ALTER TABLE public."jobShare" ADD CONSTRAINT "jobShare_jobId_fkey"
             FOREIGN KEY ("jobId") REFERENCES public."Job"(id)
             ON DELETE RESTRICT ON UPDATE CASCADE`,
          "Crossing foreign key shared.jobShare(jobId) -> mainnet.Job onDelete differs",
        ],
        [
          "onUpdate",
          `ALTER TABLE public."jobShare" DROP CONSTRAINT "jobShare_jobId_fkey";
           ALTER TABLE public."jobShare" ADD CONSTRAINT "jobShare_jobId_fkey"
             FOREIGN KEY ("jobId") REFERENCES public."Job"(id)
             ON DELETE CASCADE ON UPDATE RESTRICT`,
          "Crossing foreign key shared.jobShare(jobId) -> mainnet.Job onUpdate differs",
        ],
      ] as const)(
        "refuses a crossing foreign key with an altered %s",
        async (field, sql, diagnostic) => {
          const database = await copy(`${prefix}_altered_${field}`);
          await withDatabase(database, (db) => db.query(sql));
          await expectPreMoveRefused(
            database,
            diagnostic,
            "Crossing keys match the Ticket 54 manifest",
          );
          for (const mode of ["move", "dry-run"] as const) {
            await expectDirectMoveRefused(database, mode, diagnostic);
          }
        },
      );

      it(
        "refuses a NOT VALID or PG 18 NOT ENFORCED crossing foreign key",
        async () => {
          const versionNum = await withDatabase(template, async (db) => {
            const { rows } = await db.query<{ server_version_num: string }>(
              "SHOW server_version_num",
            );
            return Number(rows[0].server_version_num);
          });
          const modifiers =
            versionNum >= 180000
              ? (["NOT VALID", "NOT ENFORCED"] as const)
              : (["NOT VALID"] as const);
          for (const modifier of modifiers) {
            const suffix = modifier.toLowerCase().replaceAll(" ", "_");
            const preDb = await copy(`${prefix}_fk_${suffix}_pre`);
            await withDatabase(preDb, (db) =>
              db.query(`
                ALTER TABLE public."jobShare" DROP CONSTRAINT "jobShare_jobId_fkey";
                ALTER TABLE public."jobShare" ADD CONSTRAINT "jobShare_jobId_fkey"
                  FOREIGN KEY ("jobId") REFERENCES public."Job"(id)
                  ON DELETE CASCADE ON UPDATE CASCADE ${modifier}
              `),
            );
            await expectPreMoveRefused(
              preDb,
              "invalid_keys = 1",
              "Native foreign key validation",
            );
            for (const mode of ["move", "dry-run"] as const) {
              await expectDirectMoveRefused(
                preDb,
                mode,
                "Native foreign key validation: Expected zero. invalid_keys = 1",
              );
            }

            const lateDb = await copy(`${prefix}_fk_${suffix}_late`);
            for (const mode of ["run", "dry-run"] as const) {
              const before = await publicSnapshot(lateDb);
              await expectRefused(
                lateDb,
                mode,
                "Crossing foreign key shared.jobShare(jobId) -> mainnet.Job is not validated.",
                atStage(
                  "Read final split catalog",
                  `ALTER TABLE shared."jobShare" DROP CONSTRAINT "jobShare_jobId_fkey";
                   ALTER TABLE shared."jobShare" ADD CONSTRAINT "jobShare_jobId_fkey"
                     FOREIGN KEY ("jobId") REFERENCES mainnet."Job"(id)
                     ON DELETE CASCADE ON UPDATE CASCADE ${modifier}`,
                ),
              );
              expect(await publicSnapshot(lateDb)).toEqual(before);
            }
          }
        },
        multiPassTimeout,
      );
    });

    describe("lock evidence", { timeout: 15_000 }, () => {
      it("writes all lock observations to locks.json, ranks AccessExclusiveLock first in the report, and keeps dry-run fileless", async () => {
        const database = await copy(`${prefix}_lock_evidence`);
        const dryRunDir = join(output, randomUUID());
        expect(await execute("dry-run", database, dryRunDir)).toBe(0);
        await expect(readdir(dryRunDir)).rejects.toMatchObject({
          code: "ENOENT",
        });

        const directory = join(output, randomUUID());
        const runMove: Move = (db, time, ...rest) =>
          move(
            db,
            (name, run) =>
              time(name, async () => {
                if (name === "Create schemas" || name === "Commit")
                  await samplerPolled(admin, database);
                return run();
              }),
            ...rest,
          );
        expect(await execute("run", database, directory, runMove)).toBe(0);

        const report = await readFile(join(directory, "report.md"), "utf8");
        const lockSection = report
          .split("## Longest observed locks")[1]
          ?.split("\n## ")[0];
        expect(lockSection).toContain("`locks.json`");
        const tableRows = lockTableRows(report);
        expect(tableRows).toHaveLength(10);

        const rawLocks = await readFile(join(directory, "locks.json"), "utf8");
        expect(rawLocks).not.toContain(base.password);
        expect(rawLocks).not.toContain("fixture@example.invalid");
        const locks = JSON.parse(rawLocks) as RecordedLockObservation[];
        expect(Array.isArray(locks)).toBe(true);
        expect(locks.length).toBeGreaterThan(tableRows.length);
        for (const row of locks) {
          expect(Object.keys(row).toSorted()).toEqual([
            "first",
            "granted",
            "key",
            "last",
            "mode",
            "relation",
            "samples",
            "wait_event",
          ]);
          expect(typeof row.key).toBe("string");
          expect(typeof row.relation).toBe("string");
          expect(typeof row.mode).toBe("string");
          expect(typeof row.granted).toBe("boolean");
          expect(
            row.wait_event === null || typeof row.wait_event === "string",
          ).toBe(true);
          expect(typeof row.first).toBe("number");
          expect(typeof row.last).toBe("number");
          expect(typeof row.samples).toBe("number");
        }

        const accessExclusive = locks.filter(
          (row) => row.mode === "AccessExclusiveLock",
        );
        expect(accessExclusive.length).toBeGreaterThan(0);
        const longestExclusive = Math.max(
          ...accessExclusive.map((row) => row.last - row.first),
        );
        const longerShare = locks.filter(
          (row) =>
            row.mode === "AccessShareLock" &&
            row.last - row.first > longestExclusive,
        );
        expect(longerShare.length).toBeGreaterThan(tableRows.length);
        expect(
          tableRows.some(([, mode]) => mode === "AccessExclusiveLock"),
        ).toBe(true);
        expect(tableRows).toEqual(
          locks
            .toSorted(
              (a, b) =>
                Number(b.mode === "AccessExclusiveLock") -
                  Number(a.mode === "AccessExclusiveLock") ||
                b.last - b.first - (a.last - a.first),
            )
            .slice(0, 10)
            .map((row) => [
              row.relation,
              row.mode,
              row.granted ? "held" : `waiting (${row.wait_event ?? "sampled"})`,
              (row.last - row.first).toFixed(1),
              String(row.samples),
            ]),
        );
      });

      it("writes locks.json even when the run fails before commit", async () => {
        const database = await copy(`${prefix}_lock_evidence_fail`);
        const directory = join(output, randomUUID());
        const runMove: Move = (db, time, ...rest) =>
          move(
            db,
            (name, run) =>
              time(name, async () => {
                if (name === "Create schemas") {
                  await samplerPolled(admin, database);
                  await db.query("SELECT 1 / 0");
                }
                return run();
              }),
            ...rest,
          );
        expect(await execute("run", database, directory, runMove)).toBe(1);
        const report = await readFile(join(directory, "report.md"), "utf8");
        expect(report).toContain("`locks.json`");
        const locks = JSON.parse(
          await readFile(join(directory, "locks.json"), "utf8"),
        ) as RecordedLockObservation[];
        expect(locks.length).toBeGreaterThan(0);
      });
    });
  },
);
