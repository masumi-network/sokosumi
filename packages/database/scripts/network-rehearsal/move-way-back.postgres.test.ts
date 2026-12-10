import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createPrismaClient } from "../../src/client.js";
import { createSqlTables, PUBLIC_LAYOUT } from "../../src/sql-tables.js";
import {
  cursorSnapshot,
  expectedCursorMove,
  seedCursorKeys,
} from "./__tests__/__fixtures__/cursor-keys.js";
import {
  interruptionCauses,
  lockTableRows,
  pidOf,
  type RecordedLockObservation,
  samplerPolled,
  until,
} from "./__tests__/__fixtures__/interruptions.js";
import {
  publicDefinitions,
  savedDelta,
  splitFunctions,
} from "./__tests__/__fixtures__/trigger-delta.js";
import {
  digest,
  qualified,
  quote,
  RehearsalError,
  userSchemas,
} from "./catalog.js";
import { layouts, ledger } from "./checks.js";
import { crossingKeyManifest } from "./crossing-keys.js";
import { rehearsalDestination } from "./destination.js";
import { networkCursorKeys } from "./keys.js";
import { move, recordTiming } from "./move.js";
import { lockSchemas, placementSchemas } from "./placement.js";
import { placementRecord, readPlacement } from "./record.js";
import { guardedUrl, type Move, rehearse, reportError } from "./runner.js";

// A committed reversal verifies the recorded tables after COMMIT against the baseline.
// An aborted reversal preserves the split catalog, rows and balances.
const databaseUrl = process.env.NETWORK_REHEARSAL_TEST_DATABASE_URL;
const split = ["mainnet", "preprod", "public", "shared"];

// Single reversals use 15 seconds. Cells with a deliberate wait use 30 seconds.
describe.skipIf(!databaseUrl)(
  "the way back after a committed move",
  { timeout: 15_000 },
  () => {
    const prefix = `wayback_${randomBytes(5).toString("hex")}`;
    const template = `${prefix}_seed`;
    const owner = `${prefix}_owner`;
    const platform = `${prefix}_platform`;
    const grantee = `${prefix}_grantee`;
    const middle = `${prefix}_middle`;
    // CI's PostgreSQL asks for a password; a role without one cannot log in.
    const ownerPassword = randomBytes(24).toString("hex");
    const databases = new Set<string>();
    const sessions = new Set<Client>();
    let base: URL;
    let admin: Client;
    let output: string;
    const expectedCrossingKeys = crossingKeyManifest.map(
      (key) => [key.child, key.sourceColumns, key.parent] as const,
    );

    function url(database: string, user?: string) {
      const result = new URL(base);
      result.pathname = `/${database}`;
      if (user) {
        result.username = user;
        result.password = ownerPassword;
      }
      return result.href;
    }

    /** A session the case's cleanup ends: as the owner, or as the superuser. */
    async function session(database: string, superuser = false) {
      const db = new Client(url(database, superuser ? undefined : owner));
      db.on("error", () => {});
      await db.connect();
      sessions.add(db);
      return db;
    }

    /** Ends a session and waits until the server has ended its backend. */
    async function close(db: Client) {
      sessions.delete(db);
      const {
        rows: [{ pid }],
      } = await db.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await db.end();
      while (
        (
          await admin.query(
            "SELECT FROM pg_catalog.pg_stat_activity WHERE pid = $1",
            [pid],
          )
        ).rowCount
      );
    }

    async function within<T>(
      database: string,
      run: (db: Client) => Promise<T>,
      superuser = false,
    ) {
      const db = await session(database, superuser);
      try {
        return await run(db);
      } finally {
        await close(db);
      }
    }

    beforeAll(async () => {
      const port = new URL(databaseUrl!).port || "5432";
      base = new URL(
        guardedUrl(databaseUrl, [`localhost:${port}`, `127.0.0.1:${port}`]),
      );
      output = await mkdtemp(join(tmpdir(), "network-way-back-"));
      admin = new Client(url("postgres"));
      await admin.connect();
      await admin.query(
        `CREATE ROLE ${quote(owner)} LOGIN PASSWORD '${ownerPassword}'`,
      );
      await admin.query(`CREATE ROLE ${quote(platform)} NOLOGIN`);
      await admin.query(`CREATE ROLE ${quote(grantee)} NOLOGIN`);
      await admin.query(`CREATE ROLE ${quote(middle)} NOLOGIN`);
      // The forward run counts trigger calls.
      await admin.query(
        `GRANT SET ON PARAMETER track_functions TO ${quote(owner)}`,
      );
      await admin.query(
        `CREATE DATABASE ${quote(template)} TEMPLATE ${quote(decodeURIComponent(base.pathname.slice(1)))}`,
      );
      databases.add(template);
      await admin.query(
        `ALTER DATABASE ${quote(template)} OWNER TO ${quote(owner)}`,
      );
      await within(
        template,
        async (db) => {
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
        INSERT INTO "Job"(id, "updatedAt", "agentId", "agentJobId", "jobType", "workspaceId")
          VALUES ('fixture-job', now(), 'fixture-agent', 'fixture-job', 'FREE',
            '00000000-0000-4000-8000-000000000040');
        UPDATE history SET network = 'mainnet' WHERE kind = 'JOB' AND "entityId" = 'fixture-job';
        DO $$ DECLARE s text; BEGIN
          FOR s IN SELECT pg_catalog.quote_ident(sequencename) FROM pg_catalog.pg_sequences WHERE schemaname = 'public' LOOP
            PERFORM pg_catalog.nextval(s);
          END LOOP;
        END $$;
        RESET search_path;
      `);
          await db.query(
            `GRANT MAINTAIN ON pg_catalog.pg_event_trigger TO ${quote(owner)}`,
          );
          // The forward write probes exercise the migrated functions after the
          // move installs their bodies for the split schemas.
          // Everything the migrations created belongs to the owner, as on a
          // hosted database. Extensions stay the superuser's.
          await db.query(
            `DO $$ DECLARE object record; BEGIN
             FOR object IN SELECT i.type, i.identity FROM pg_catalog.pg_depend d
               CROSS JOIN LATERAL pg_catalog.pg_identify_object(d.classid, d.objid, 0) i
               WHERE d.refclassid = 'pg_namespace'::regclass AND d.refobjid = 'public'::regnamespace
                 AND d.classid <> 'pg_extension'::regclass AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend o WHERE o.classid = d.classid
                   AND o.objid = d.objid AND o.deptype IN ('e', 'a', 'i'))
             LOOP EXECUTE pg_catalog.format('ALTER %s %s OWNER TO %I',
               upper(object.type), object.identity, ${"$1"}); END LOOP; END $$`.replace(
              "$1",
              `'${owner}'`,
            ),
          );
        },
        true,
      );
    }, 60_000);

    async function drop(database: string) {
      for (const db of sessions) await close(db);
      await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
      databases.delete(database);
    }

    afterEach(async () => {
      for (const db of sessions) await close(db);
      for (const database of databases) {
        if (database === template) continue;
        await drop(database);
      }
    }, 60_000);

    afterAll(async () => {
      if (!admin) return;
      try {
        for (const database of databases)
          await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
        await admin.query(
          `REVOKE SET ON PARAMETER track_functions FROM ${quote(owner)}`,
        );
        await admin.query(
          `DROP ROLE IF EXISTS ${quote(owner)}, ${quote(platform)}, ${quote(grantee)}, ${quote(middle)}`,
        );
      } finally {
        await admin?.end();
        if (output) await rm(output, { force: true, recursive: true });
      }
    }, 60_000);

    async function execute(
      mode: "run" | "rollback" | "dry-run",
      database: string,
      runMove?: Move,
    ) {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        const exit = await rehearse(
          [
            mode,
            "--allow-host",
            base.host,
            "--output-dir",
            join(output, database),
          ],
          url(database, owner),
          { expectedCrossingKeys, historyGate: async () => [], runMove },
        );
        if (mode === "rollback") {
          const text = log.mock.calls.map(([line]) => String(line));
          expect(text.some((line) => line.startsWith("PASS — "))).toBe(
            exit === 0,
          );
          // The attempt file also decides the independent way-back heading.
          const heading = text.find((line) => line.includes("Way back: "));
          const filename = text.at(-1)?.split(" — ").at(-1);
          expect(heading?.includes("Way back: PASS")).toBe(
            (await readFile(filename!, "utf8")).includes("## Way back: PASS"),
          );
        }
        return exit;
      } catch (error) {
        if (mode !== "dry-run" || !(error instanceof RehearsalError))
          throw error;
        return reportError(error);
      } finally {
        log.mockRestore();
      }
    }

    const report = (database: string, name = "rollback-report.md") =>
      readFile(join(output, database, name), "utf8");

    /** The product's mover with a hook before each named stage. */
    function hooked(acts: Record<string, (db: Client) => Promise<unknown>>) {
      const calls = { moves: 0, stages: [] as string[] };
      const runMove: Move = (db, time, ...rest) => {
        calls.moves++;
        return move(
          db,
          async (name, run) => {
            calls.stages.push(name);
            return time(name, async () => {
              await acts[name]?.(db);
              return run();
            });
          },
          ...rest,
        );
      };
      return { runMove, calls };
    }
    const before = (stage: string, act: (db: Client) => Promise<unknown>) =>
      hooked({ [stage]: act });

    function withoutEventTriggerCheck(extra?: {
      onCommit?: () => Promise<void>;
    }): Move {
      return (db, time, ...rest) =>
        move(
          new Proxy(db, {
            get(target, key, receiver) {
              if (key !== "query") return Reflect.get(target, key, receiver);
              return async (sql: string, values?: unknown[]) =>
                typeof sql === "string" && sql.includes("pg_event_trigger")
                  ? { rows: [], rowCount: 0 }
                  : db.query(sql, values);
            },
          }),
          async (name, run) => {
            if (name === "Commit") await extra?.onCommit?.();
            return time(name, run);
          },
          ...rest,
        );
    }

    /**
     * The untouched-data record: per table of the application its rows (count
     * and an md5 of all of them), OID and file node; each sequence's state;
     * the balances. Keyed by name, so it reads the same on both layouts.
     */
    async function record(database: string) {
      return within(
        database,
        async (db) => {
          const layout = (await userSchemas(db)).includes("mainnet")
            ? layouts.split
            : layouts.public;
          const { rows: tables } = await db.query<Record<string, string>>(
            `SELECT c.relname AS name, c.oid::text AS oid, c.relfilenode::text AS file,
             (xpath('/row/v/text()', query_to_xml(format(
               'SELECT count(*) || '':'' || md5(coalesce(string_agg(t::text, '','' ORDER BY t::text), '''')) AS v FROM %I.%I t',
               n.nspname, c.relname), false, true, '')))[1]::text AS rows
           FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind = 'r' AND n.nspname IN ('public', 'shared', 'mainnet')
             AND (n.nspname, c.relname) <> ($1,$2)
             AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_class'::regclass
               AND d.objid = c.oid AND d.deptype = 'e')
           ORDER BY 1`,
            [placementRecord.schema, placementRecord.name],
          );
          const { rows: sequences } = await db.query<{
            name: string;
            oid: string;
            value: string | null;
          }>(
            `SELECT sequencename AS name, format('%I.%I', schemaname, sequencename)::regclass::oid::text AS oid, last_value::text AS value FROM pg_catalog.pg_sequences
           WHERE schemaname IN ('public', 'shared', 'mainnet') ORDER BY 1`,
          );
          return {
            tables,
            sequences,
            balances: await ledger(db, layout, new Date("2100-01-01")),
          };
        },
        true,
      );
    }

    /** A copy of the seeded database, owned by the mover's role. */
    async function copy(name: string) {
      const database = `${prefix}_${name}`;
      await admin.query(
        `CREATE DATABASE ${quote(database)} OWNER ${quote(owner)} TEMPLATE ${quote(template)}`,
      );
      databases.add(database);
      return database;
    }

    async function platformCopy(name: string, initialPrivileges = true) {
      const database = await copy(name);
      await within(
        database,
        async (db) => {
          await db.query(`
          CREATE SCHEMA auth;
          CREATE FUNCTION auth.fixture() RETURNS int LANGUAGE sql AS 'SELECT 1';
          CREATE SCHEMA neon_auth AUTHORIZATION ${quote(owner)};
          SET ROLE ${quote(owner)};
          CREATE TABLE neon_auth.accounts (id integer);
          INSERT INTO neon_auth.accounts VALUES (1), (2), (3);
          RESET ROLE;
          CREATE SCHEMA pgrst;
        `);
          if (initialPrivileges)
            await db.query(`
          ALTER DEFAULT PRIVILEGES FOR ROLE ${quote(platform)} IN SCHEMA public
            GRANT SELECT ON TABLES TO ${quote(grantee)};
          ALTER DEFAULT PRIVILEGES FOR ROLE ${quote(platform)} IN SCHEMA public
            GRANT SELECT ON SEQUENCES TO ${quote(grantee)};
        `);
        },
        true,
      );
      return database;
    }

    const recordRelations = (database: string) =>
      within(
        database,
        async (db) =>
          (
            await db.query(
              "SELECT oid FROM pg_catalog.pg_class WHERE relname=$1",
              [placementRecord.name],
            )
          ).rows,
        true,
      );

    async function platformState(database: string) {
      return within(
        database,
        async (db) => {
          const schemas = (await userSchemas(db)).filter(
            (name) => !placementSchemas.some((placement) => placement === name),
          );
          const { rows: objects } = await db.query(
            `SELECT n.oid AS namespace, n.nspname, item.*
           FROM pg_catalog.pg_namespace n LEFT JOIN LATERAL (
             SELECT 'relation' AS kind, oid, relname AS name FROM pg_catalog.pg_class WHERE relnamespace = n.oid
             UNION ALL
             SELECT 'function', oid, proname FROM pg_catalog.pg_proc WHERE pronamespace = n.oid
             UNION ALL
             SELECT 'type', oid, typname FROM pg_catalog.pg_type WHERE typnamespace = n.oid
           ) item ON true
           WHERE n.nspname = ANY($1) ORDER BY n.oid, item.kind, item.oid`,
            [schemas],
          );
          const { rows: accounts } = await db.query(
            "SELECT count(*), md5(array_agg(id ORDER BY id)::text) AS digest FROM neon_auth.accounts",
          );
          const { rows: privileges } = await db.query(
            `SELECT defaclrole, defaclnamespace, defaclobjtype, defaclacl::text
           FROM pg_catalog.pg_default_acl ORDER BY defaclrole, defaclnamespace, defaclobjtype`,
          );
          return { objects, accounts, privileges };
        },
        true,
      );
    }

    const changePlatformGrant = (database: string) =>
      within(
        database,
        (db) =>
          db.query(
            `ALTER DEFAULT PRIVILEGES FOR ROLE ${quote(platform)} IN SCHEMA public
         GRANT INSERT ON TABLES TO ${quote(grantee)}`,
          ),
        true,
      );

    it("preserves platform objects, rows and default privileges across the move and way back", async () => {
      const database = await platformCopy("platform_clean");
      const baseline = await platformState(database);
      expect(baseline.privileges).toHaveLength(2);
      expect(baseline.accounts[0].count).toBe("3");
      expect(await execute("run", database)).toBe(0);
      expect(await platformState(database)).toEqual(baseline);
      expect(await execute("rollback", database)).toBe(0);
      expect(await platformState(database)).toEqual(baseline);
    }, 30_000);

    it.each([true, false])(
      "detects changed platform privileges after the forward commit (existing grant: %s)",
      async (existing) => {
        const database = await platformCopy(
          `platform_forward_${existing}`,
          existing,
        );
        const baseline = await platformState(database);
        const runMove: Move = async (...args) => {
          await move(...args);
          await changePlatformGrant(database);
        };
        expect(await execute("run", database, runMove)).toBe(1);
        expect((await platformState(database)).privileges).not.toEqual(
          baseline.privileges,
        );
      },
      30_000,
    );

    it.each([true, false])(
      "commits the way back and reports changed platform privileges as drift (existing grant: %s)",
      async (existing) => {
        const database = await platformCopy(
          `platform_reverse_${existing}`,
          existing,
        );
        const baseline = await platformState(database);
        expect(await execute("run", database)).toBe(0);
        const run = before("Restore public objects", () =>
          changePlatformGrant(database),
        );
        expect(await execute("rollback", database, run.runMove)).toBe(1);
        expect(await report(database)).toContain("## Way back: PASS");
        expect((await platformState(database)).privileges).not.toEqual(
          baseline.privileges,
        );
      },
      30_000,
    );

    function defaultGrant(schema: "public" | "mainnet" | "global") {
      const scope = schema === "global" ? "" : `IN SCHEMA ${quote(schema)}`;
      const namespace = schema === "global" ? "0" : `'${schema}'::regnamespace`;
      return {
        change: `ALTER DEFAULT PRIVILEGES FOR ROLE ${quote(platform)} ${scope}
          GRANT INSERT ON TABLES TO ${quote(grantee)}`,
        witness: `SELECT FROM pg_catalog.pg_default_acl a, aclexplode(a.defaclacl) acl
          WHERE a.defaclrole = '${platform}'::regrole AND a.defaclnamespace = ${namespace}
            AND a.defaclobjtype = 'r' AND acl.grantee = '${grantee}'::regrole AND acl.privilege_type = 'INSERT'`,
      };
    }

    function publicAcl() {
      return {
        change: `GRANT CREATE ON SCHEMA public TO ${quote(grantee)}`,
        witness: `SELECT FROM pg_catalog.pg_namespace n, aclexplode(n.nspacl) acl
          WHERE n.nspname = 'public' AND acl.grantee = '${grantee}'::regrole AND acl.privilege_type = 'CREATE'`,
      };
    }

    function searchPath(database: string) {
      return {
        change: `ALTER ROLE ${quote(platform)} IN DATABASE ${quote(database)} SET search_path TO pg_catalog, public`,
        witness: `SELECT FROM pg_catalog.pg_db_role_setting WHERE setrole = '${platform}'::regrole
          AND setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND 'search_path=pg_catalog, public' = ANY(setconfig)`,
      };
    }

    const publicComment = () => ({
      change: "COMMENT ON SCHEMA public IS 'fixture comment'",
      witness:
        "SELECT FROM pg_catalog.pg_namespace WHERE nspname = 'public' AND obj_description(oid, 'pg_namespace') = 'fixture comment'",
    });

    const extensionComment = () => ({
      change: "COMMENT ON EXTENSION pg_trgm IS 'fixture comment'",
      witness:
        "SELECT FROM pg_catalog.pg_extension WHERE extname = 'pg_trgm' AND extnamespace = 'public'::regnamespace AND obj_description(oid, 'pg_extension') = 'fixture comment'",
    });

    const witnessed = (database: string, query: string) =>
      within(database, async (db) => (await db.query(query)).rowCount, true);
    const changeCatalog = (database: string, sql: string) =>
      within(database, (db) => db.query(sql), true);

    it.each([
      ["public default privileges", () => defaultGrant("public")],
      ["global default privileges", () => defaultGrant("global")],
      ["public ACL", publicAcl],
      ["public comment", publicComment],
      ["role search path", searchPath],
      ["extension comment", extensionComment],
      [
        "migration table column comment",
        () => ({
          change:
            "COMMENT ON COLUMN public._prisma_migrations.checksum IS 'fixture comment'",
          witness:
            "SELECT FROM pg_catalog.pg_attribute WHERE attrelid = 'public._prisma_migrations'::regclass AND attname = 'checksum' AND col_description(attrelid, attnum) = 'fixture comment'",
        }),
      ],
      [
        "public function",
        () => ({
          change:
            "CREATE FUNCTION public.fixture_marker() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
          witness:
            "SELECT FROM pg_catalog.pg_proc WHERE oid = to_regprocedure('public.fixture_marker()')",
        }),
      ],
    ] as const)(
      "restores recorded rows and reports drift after a change to %s",
      async (name, fixture) => {
        const database = await copy(`public_${name.replaceAll(" ", "_")}`);
        const schemas = await within(database, userSchemas);
        const baseline = await record(database);
        expect(await execute("run", database)).toBe(0);
        const { change, witness } = fixture(database);
        expect(await witnessed(database, witness)).toBe(0);
        await changeCatalog(database, change);
        expect(await witnessed(database, witness)).toBe(1);
        expect(await execute("rollback", database)).toBe(1);
        expect(await report(database)).toContain("## Way back: PASS");
        expect(await within(database, userSchemas)).toEqual(schemas);
        expect(await record(database)).toEqual(baseline);
        expect(await witnessed(database, witness)).toBe(1);
      },
      30_000,
    );

    it.each([
      [
        "moved table grant",
        () => ({
          change: `GRANT SELECT ON mainnet."Job" TO ${quote(grantee)}`,
          witness: `SELECT FROM pg_catalog.pg_class c, aclexplode(c.relacl) acl
          WHERE c.oid = to_regclass('mainnet."Job"') AND acl.grantee = '${grantee}'::regrole AND acl.privilege_type = 'SELECT'`,
        }),
      ],
      ["mainnet default privileges", () => defaultGrant("mainnet")],
      [
        "Preprod table comment",
        () => ({
          change: `COMMENT ON TABLE preprod."Job" IS 'fixture comment'`,
          witness: `SELECT FROM pg_catalog.pg_class WHERE oid = to_regclass('preprod."Job"') AND obj_description(oid, 'pg_class') = 'fixture comment'`,
        }),
      ],
      [
        "shared schema grant",
        () => ({
          change: "GRANT CREATE ON SCHEMA shared TO PUBLIC",
          witness:
            "SELECT FROM pg_catalog.pg_namespace n, aclexplode(n.nspacl) acl WHERE n.nspname = 'shared' AND acl.grantee = 0 AND acl.privilege_type = 'CREATE'",
        }),
      ],
    ] as const)(
      "preserves the split layout after a change to %s",
      async (name, fixture) => {
        const database = await copy(`split_${name.replaceAll(" ", "_")}`);
        expect(await execute("run", database)).toBe(0);
        const { change, witness } = fixture();
        expect(await witnessed(database, witness)).toBe(0);
        await changeCatalog(database, change);
        expect(await witnessed(database, witness)).toBe(1);
        const baseline = await attemptRecord(database);
        expect(await execute("rollback", database)).toBe(1);
        expect(await report(database)).not.toContain("## Way back: PASS");
        expect(await within(database, userSchemas)).toEqual(split);
        expect(await attemptRecord(database)).toEqual(baseline);
        expect(await witnessed(database, witness)).toBe(1);
      },
      30_000,
    );

    it.each([
      ["public ACL", publicAcl],
      ["public comment", publicComment],
      ["extension comment", extensionComment],
      ["role search path", searchPath],
      ...(["mainnet", "shared"] as const).map(
        (schema) =>
          [
            `${schema} view`,
            () => ({
              change: `CREATE VIEW ${schema}.fixture_marker AS SELECT 1 AS id`,
              witness: `SELECT FROM pg_catalog.pg_class WHERE oid = to_regclass('${schema}.fixture_marker') AND relkind = 'v'`,
            }),
          ] as const,
      ),
    ] as const)(
      "detects a change to %s after the forward commit",
      async (name, fixture) => {
        const database = await copy(`forward_${name.replaceAll(" ", "_")}`);
        const { change, witness } = fixture(database);
        let beforeChange: number | null | undefined;
        const runMove: Move = async (...args) => {
          await move(...args);
          beforeChange = await witnessed(database, witness);
          await changeCatalog(database, change);
        };
        expect(await execute("run", database, runMove)).toBe(1);
        expect(beforeChange).toBe(0);
        expect(await witnessed(database, witness)).toBe(1);
      },
      30_000,
    );

    it("detects a changed moved view definition after the forward commit", async () => {
      const database = await copy("changed_view");
      const definition = () =>
        within(
          database,
          async (db) =>
            (
              await db.query<{ body: string }>(
                "SELECT pg_get_viewdef('shared.task_visible_topic'::regclass) AS body",
              )
            ).rows[0].body,
        );
      let original: string | undefined;
      const runMove: Move = async (...args) => {
        await move(...args);
        original = await definition();
        await changeCatalog(
          database,
          `CREATE OR REPLACE VIEW shared.task_visible_topic AS
          SELECT NULL::text AS "taskId", NULL::text AS "topicId" WHERE false`,
        );
      };
      expect(await execute("run", database, runMove)).toBe(1);
      expect(original).toEqual(expect.any(String));
      expect(await definition()).not.toBe(original);
    }, 30_000);

    const publicRecord = (database: string) =>
      attemptRecord(database, undefined, layouts.public);

    it("dry-runs the platform layout with every catalog and row restored", async () => {
      const database = await platformCopy("dry_platform");
      const baseline = await publicRecord(database);
      const schemas = await within(database, userSchemas);
      const target = rehearsalDestination(url(database, owner), [base.host]);
      let state;
      const inspect = before("Rollback", async (db) => {
        state = (await readPlacement(db, target)).state;
      });
      expect(await execute("dry-run", database, inspect.runMove)).toBe(0);
      expect(state).toBe("pending");
      expect(await recordRelations(database)).toEqual([]);
      expect(await publicRecord(database)).toEqual(baseline);
      expect(await within(database, userSchemas)).toEqual(schemas);
    }, 30_000);

    it("commits the way back with schema drift introduced before reversal", async () => {
      const database = await platformCopy("late_schema");
      const baseline = await within(database, userSchemas);
      expect(await execute("run", database)).toBe(0);
      await within(
        database,
        (db) => db.query("CREATE SCHEMA late_platform"),
        true,
      );
      expect(await execute("rollback", database)).toBe(1);
      expect(await report(database)).toContain("## Way back: PASS");
      expect(await within(database, userSchemas)).toEqual(
        [...baseline, "late_platform"].toSorted(),
      );
    }, 30_000);

    it.each(["mainnet", "shared"])(
      "refuses an existing %s before the move",
      async (name) => {
        const database = await copy(`existing_${name}`);
        await within(database, (db) =>
          db.query(`CREATE SCHEMA ${quote(name)}`),
        );
        const baseline = await publicRecord(database);
        const run = hooked({});
        expect(await execute("run", database, run.runMove)).toBe(1);
        expect(run.calls.moves).toBe(0);
        expect(await publicRecord(database)).toEqual(baseline);
      },
      30_000,
    );

    it.each(["missing", "empty"])(
      "refuses a baseline with %s schemas before opening a database session",
      async (shape) => {
        const database = await copy(`${shape}_baseline`);
        expect(await execute("run", database)).toBe(0);
        const path = join(output, database, "baseline.json");
        const baseline = JSON.parse(await readFile(path, "utf8"));
        if (shape === "missing") delete baseline.schemas;
        else baseline.schemas = [];
        await writeFile(path, JSON.stringify(baseline));
        const connect = vi.spyOn(Client.prototype, "connect");
        try {
          const [exit, active] = await Promise.all([
            execute("rollback", database),
            admin.query(
              "SELECT FROM pg_catalog.pg_stat_activity WHERE usename = $1 AND datname = $2",
              [owner, database],
            ),
          ]);
          expect(exit).toBe(1);
          expect(active.rowCount).toBe(0);
          expect(connect).not.toHaveBeenCalled();
          expect(await report(database)).toContain("Read baseline | FAIL");
        } finally {
          connect.mockRestore();
        }
      },
      30_000,
    );

    it("detects a schema created after the forward commit", async () => {
      const database = await copy("after_schema");
      const baseline = await within(database, userSchemas);
      const runMove: Move = async (...args) => {
        await move(...args);
        await within(
          database,
          (db) => db.query("CREATE SCHEMA late_schema"),
          true,
        );
      };
      expect(await execute("run", database, runMove)).toBe(1);
      expect(await within(database, userSchemas)).toEqual(
        [
          ...new Set([...baseline, ...placementSchemas, "late_schema"]),
        ].toSorted(),
      );
    }, 30_000);

    it.each(["forward commit", "way back"])(
      "fails when a schema of the baseline is gone after the %s",
      async (phase) => {
        const database = await platformCopy(`gone_${phase.split(" ")[0]}`);
        const baseline = await within(database, userSchemas);
        const dropSchema = () =>
          within(database, (db) => db.query("DROP SCHEMA pgrst"), true);
        if (phase === "forward commit") {
          const runMove: Move = async (...args) => {
            await move(...args);
            await dropSchema();
          };
          expect(await execute("run", database, runMove)).toBe(1);
        } else {
          expect(await execute("run", database)).toBe(0);
          await dropSchema();
          expect(await execute("rollback", database)).toBe(1);
          expect(await report(database)).toContain("## Way back: PASS");
        }
        expect(await within(database, userSchemas)).not.toContain("pgrst");
        expect(baseline).toContain("pgrst");
      },
      30_000,
    );

    // Each membership is granted by the superuser and revoked after the case.
    const memberships = {
      self: { role: owner, grants: [], objects: "TABLES" },
      "without inheritance": {
        role: platform,
        grants: [[platform, owner, "INHERIT FALSE"]],
        objects: "TABLES",
      },
      indirect: {
        role: platform,
        grants: [
          [platform, middle, "INHERIT FALSE, SET FALSE"],
          [middle, owner, "INHERIT FALSE, SET FALSE"],
        ],
        objects: "TABLES",
      },
      "self on functions": {
        role: owner,
        grants: [],
        objects: "FUNCTIONS",
      },
    } satisfies Record<
      string,
      { role: string; grants: string[][]; objects: string }
    >;

    it.each(Object.keys(memberships) as (keyof typeof memberships)[])(
      "refuses default privileges of a member role (%s) before DDL",
      async (membership) => {
        const { role, grants, objects } = memberships[membership];
        const database = await copy(`acl_${membership.replaceAll(" ", "_")}`);
        const privilege = objects === "TABLES" ? "SELECT" : "EXECUTE";
        try {
          for (const [granted, member, options] of grants)
            await admin.query(
              `GRANT ${quote(granted)} TO ${quote(member)} WITH ${options}`,
            );
          await within(
            database,
            (db) =>
              db.query(
                `ALTER DEFAULT PRIVILEGES FOR ROLE ${quote(role)} IN SCHEMA public GRANT ${privilege} ON ${objects} TO ${quote(grantee)}`,
              ),
            true,
          );
          const baseline = await publicRecord(database);
          for (const mode of ["run", "dry-run"] as const) {
            const run = hooked({});
            expect(await execute(mode, database, run.runMove)).toBe(1);
            expect(run.calls.stages).toContain(
              "Validate source and resolve placement",
            );
            expect(run.calls.stages).not.toContain("Create schemas");
            expect(await publicRecord(database)).toEqual(baseline);
            expect(await within(database, userSchemas)).toEqual(["public"]);
          }
        } finally {
          for (const [granted, member] of grants.toReversed())
            await admin.query(`REVOKE ${quote(granted)} FROM ${quote(member)}`);
        }
      },
      30_000,
    );

    async function moved(name: string) {
      const database = await copy(name);
      const source = await record(database);
      const exit = await execute("run", database);
      expect(
        (await report(database, "report.md")).match(/^.*\| FAIL \|.*$/gm),
      ).toBeNull();
      expect(exit).toBe(0);
      return { database, source };
    }

    it("rolls back the forward when the owner cannot lock the event-trigger catalog", async () => {
      const database = await copy("without_catalog_maintain");
      await within(
        database,
        (db) =>
          db.query(
            `REVOKE MAINTAIN ON pg_catalog.pg_event_trigger FROM ${quote(owner)}`,
          ),
        true,
      );
      const baseline = await attemptRecord(database, undefined, layouts.public);
      expect(await execute("run", database)).toBe(1);
      expect(await report(database, "report.md")).toContain(
        "Check event triggers: operation failed [42501]",
      );
      expect(await within(database, userSchemas)).toEqual(["public"]);
      expect(await recordRelations(database)).toEqual([]);
      expect(await attemptRecord(database, undefined, layouts.public)).toEqual(
        baseline,
      );
    });

    it.each([
      "partial delta",
      "changed function",
      "recreated index",
      "duplicate jobs",
    ])(
      "preserves the committed split when it finds %s",
      async (kind) => {
        const { database } = await moved(kind.replaceAll(" ", "_"));
        const table = qualified(placementRecord.schema, placementRecord.name);
        await within(database, async (db) => {
          const delta = await savedDelta(db);
          if (kind === "partial delta") {
            const index = delta.functions.findIndex(
              (fn) => fn.schema === "shared",
            );
            expect(index).toBeGreaterThanOrEqual(0);
            await db.query(
              `UPDATE ${table} SET payload=payload #- ARRAY['delta','functions',$1]`,
              [String(index)],
            );
          } else if (kind === "changed function") {
            await db.query(`CREATE OR REPLACE FUNCTION shared.reject_soko_bot_admin_action_mutation()
              RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END $$`);
          } else if (kind === "recreated index") {
            const i = delta.indexes.find((i) => i.table === "history")!;
            await db.query(
              `CREATE INDEX ${quote(i.name)} ON shared.history(network)`,
            );
          } else {
            const result = await db.query(
              `INSERT INTO shared.history (id,kind,"entityId",network,title,status,"sortAt")
              SELECT $1,kind,"entityId",'preprod',title,status,"sortAt" FROM shared.history
              WHERE kind='JOB' AND network='mainnet' AND "entityId"='fixture-job'`,
              [uuidv7()],
            );
            expect(result.rowCount).toBe(1);
          }
        });
        const beforeAttempt = await attemptRecord(database);
        const observed = hooked({});
        expect(await execute("rollback", database, observed.runMove)).toBe(1);
        expect(await within(database, userSchemas)).toEqual(split);
        expect(await attemptRecord(database)).toEqual(beforeAttempt);
        expect(await report(database)).toContain("## Way back: FAIL");
        if (kind === "changed function" || kind === "recreated index") {
          expect(observed.calls.stages).toContain("Check move marker");
          expect(observed.calls.stages).not.toContain(
            "Remove placement record",
          );
        }
      },
      30_000,
    );

    it("restores every recorded definition before reading the row gate", async () => {
      const database = await copy("restore_catalog");
      const baseline = await within(database, publicDefinitions, true);
      expect(await execute("run", database)).toBe(0);
      const delta = await within(database, savedDelta, true);
      const settings = async (db: Client) =>
        (
          await db.query(
            "SELECT current_setting('search_path'), current_setting('quote_all_identifiers') AS quoting, current_setting('check_function_bodies') AS checking",
          )
        ).rows[0];
      let priorSettings: unknown;
      let restoredSplit = false;
      let restoredPublic = false;
      const inspect = hooked({
        "Restore function bodies and indexes": async (db) => {
          priorSettings = await settings(db);
        },
        "Assert Ticket 54 reversal gates": async (db) => {
          expect(await settings(db)).toEqual(priorSettings);
          await db.query("SAVEPOINT verify_restored");
          await db.query(
            `SET LOCAL search_path TO ${delta.path.map(quote).join(", ")}`,
          );
          for (const schema of ["shared", "mainnet"]) {
            const live = await splitFunctions(db, schema);
            const recorded = delta.functions.filter(
              (fn) => fn.schema === schema,
            );
            expect(live.map((fn) => fn.signature).sort()).toEqual(
              recorded.map((fn) => fn.signature).sort(),
            );
            for (const fn of recorded) {
              const definition = live.find(
                (row) => row.signature === fn.signature,
              )?.definition;
              expect(definition).toEqual(
                fn.previous?.replace(
                  "CREATE OR REPLACE FUNCTION ",
                  `CREATE OR REPLACE FUNCTION ${schema}.`,
                ),
              );
            }
          }
          await db.query(
            "ROLLBACK TO verify_restored; RELEASE verify_restored",
          );
          restoredSplit = true;
        },
        "Read recorded rows": async (db) => {
          expect(await publicDefinitions(db)).toEqual(baseline);
          restoredPublic = true;
        },
      });
      expect(await execute("rollback", database, inspect.runMove)).toBe(0);
      expect({ restoredSplit, restoredPublic }).toEqual({
        restoredSplit: true,
        restoredPublic: true,
      });
    }, 30_000);

    it("bounds the reported lock window by the elapsed reversal and its longest stage", async () => {
      const { database } = await moved("lock_window");
      let lockStart: number | undefined;
      let lockEnd: number | undefined;
      let longest = 0;
      let depth = 0;
      let nested = false;
      const observe: Move = (db, measure, ...args) =>
        move(
          db,
          async (stage, run) => {
            const start = performance.now();
            if (stage === "Lock split layout") lockStart = start;
            if (lockStart === undefined || lockEnd !== undefined)
              return measure(stage, run);
            nested ||= depth > 0;
            depth++;
            try {
              return await measure(stage, run);
            } finally {
              depth--;
              const end = performance.now();
              longest = Math.max(longest, end - start);
              if (stage === "Commit") lockEnd = end;
            }
          },
          ...args,
        );
      expect(await execute("rollback", database, observe)).toBe(0);
      expect(nested).toBe(true);
      expect(lockEnd).toBeDefined();
      const seconds = (await report(database)).match(
        /Lock window [^\n]*?: ([\d.]+) s/,
      );
      const milliseconds = Math.round(Number(seconds?.[1]) * 1000);
      expect(milliseconds).toBeGreaterThanOrEqual(Math.round(longest));
      expect(milliseconds).toBeLessThanOrEqual(
        Math.round(lockEnd! - lockStart!),
      );
    }, 30_000);

    /** Starts a statement and reports whether it waits for a lock. */
    async function queued(other: Client, sql: string) {
      const {
        rows: [{ pid }],
      } = await other.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      let state = "pending";
      const done = other.query(sql).then(
        () => {
          state = "done";
        },
        (error: unknown) => {
          state = "failed";
          return error;
        },
      );
      while (state === "pending") {
        const { rowCount } = await admin.query(
          "SELECT FROM pg_catalog.pg_locks WHERE pid = $1 AND NOT granted",
          [pid],
        );
        if (rowCount) return { waited: true, done, state: () => state };
      }
      return { waited: false, done, state: () => state };
    }

    it.each([
      "endpoint",
      "anchor",
      "ledger",
      "membership",
      "run",
      "missing",
      "view",
    ] as const)(
      "preserves the split database when the way back encounters a different %s",
      async (change) => {
        const { database } = await moved(`placement_${change}`);
        const table = qualified(placementRecord.schema, placementRecord.name);
        await within(database, async (db) => {
          if (change === "anchor")
            await db.query(`ALTER TABLE ${table} RENAME TO fixture_old;
              CREATE TABLE ${table} (LIKE public.fixture_old INCLUDING ALL);
              INSERT INTO ${table} (payload, revision) SELECT payload, revision FROM public.fixture_old;
              DROP TABLE public.fixture_old`);
          if (change === "ledger")
            await db.query(`ALTER TABLE public._prisma_migrations RENAME TO fixture_old;
              CREATE TABLE public._prisma_migrations (LIKE public.fixture_old INCLUDING ALL);
              INSERT INTO public._prisma_migrations SELECT * FROM public.fixture_old;
              DROP TABLE public.fixture_old`);
          if (change === "membership")
            await db.query("CREATE TABLE mainnet.fixture_late (id int)");
          if (change === "missing") await db.query(`DROP TABLE ${table}`);
          if (change === "view")
            await db.query(
              "CREATE VIEW public.fixture_late AS SELECT 1 AS value",
            );
        });
        const beforeAttempt = await attemptRecord(database);
        let observedState: string | undefined;
        let reachedMarker = false;
        let ddlStarted = false;
        const run: Move = (
          db,
          time,
          mode,
          log,
          runId,
          endpointDigest,
          gate,
        ) => {
          const endpoint =
            change === "endpoint" ? digest(randomUUID()) : endpointDigest;
          const id = change === "run" ? randomUUID() : runId;
          const observed = hooked({
            "Check placement record": async (session) => {
              const state = await readPlacement(session, {
                endpointDigest: endpoint,
              });
              observedState =
                state.state === "invalid"
                  ? state.check
                  : state.state === "pending" && state.record.runId !== id
                    ? "different run"
                    : state.state;
            },
            "Check move marker": async () => {
              reachedMarker = true;
            },
            "Remove placement record": async () => {
              ddlStarted = true;
            },
          });
          return observed.runMove(db, time, mode, log, id, endpoint, gate);
        };
        expect(await execute("rollback", database, run)).toBe(1);
        expect(observedState).toBe(
          {
            endpoint: "binding endpointDigest",
            anchor: "binding anchorOid",
            ledger: "binding ledgerOid",
            membership: "binding membership.mainnet",
            run: "different run",
            missing: "unrecorded-split",
            view: "pending",
          }[change],
        );
        expect(reachedMarker).toBe(change === "view");
        expect(ddlStarted).toBe(false);
        expect(await attemptRecord(database)).toEqual(beforeAttempt);
        expect(await within(database, userSchemas)).toEqual(split);
        expect(await report(database)).toContain("## Way back: FAIL");
      },
      30_000,
    );

    it("restores the same split record when the reversing backend ends at its gate", async () => {
      const { database } = await moved("record_gate");
      const beforeAttempt = await attemptRecord(database);
      let absentAtGate = false;
      const terminate: Move = (db, time, mode, log, runId, endpoint, gate) =>
        move(db, time, mode, log, runId, endpoint, async (...args) => {
          await gate!(...args);
          absentAtGate =
            (
              await db.query(
                "SELECT FROM pg_catalog.pg_class WHERE relname=$1",
                [placementRecord.name],
              )
            ).rowCount === 0;
          await causes.kill(db, "Gate");
        });
      expect(await execute("rollback", database, terminate)).toBe(1);
      expect(absentAtGate).toBe(true);
      expect(await attemptRecord(database)).toEqual(beforeAttempt);
      expect(await within(database, userSchemas)).toEqual(split);
    }, 30_000);

    it.each(["added table", "added view", "removed record"] as const)(
      "fails forward verification for %s in public after commit",
      async (change) => {
        const database = await copy(`after_${change.replace(" ", "_")}`);
        const table = qualified(placementRecord.schema, placementRecord.name);
        const alter: Move = async (...args) => {
          await move(...args);
          const sql = {
            "added table": "CREATE TABLE public.fixture_late (id int)",
            "added view": "CREATE VIEW public.fixture_late AS SELECT 1 AS id",
            "removed record": `DROP TABLE ${table}`,
          }[change];
          await within(database, (db) => db.query(sql));
        };
        expect(await execute("run", database, alter)).toBe(1);
        expect(await within(database, userSchemas)).toEqual(split);
        expect(await recordRelations(database)).toHaveLength(
          change === "removed record" ? 0 : 1,
        );
        if (change !== "removed record")
          expect(
            await within(
              database,
              async (db) =>
                (
                  await db.query(
                    "SELECT relkind FROM pg_catalog.pg_class WHERE oid='public.fixture_late'::regclass",
                  )
                ).rows,
            ),
          ).toEqual([{ relkind: change === "added table" ? "r" : "v" }]);
      },
      30_000,
    );

    it.each(["public", "auth"])(
      "refuses an occupied record name in %s before moving",
      async (schema) => {
        const database = await platformCopy(`occupied_${schema}`);
        await within(
          database,
          (db) =>
            db.query(
              `CREATE TABLE ${qualified(schema, placementRecord.name)} (id int); ALTER TABLE ${qualified(schema, placementRecord.name)} OWNER TO ${quote(owner)}`,
            ),
          true,
        );
        const original = await publicRecord(database);
        for (const mode of ["dry-run", "run"] as const) {
          const observed = hooked({});
          expect(await execute(mode, database, observed.runMove)).toBe(1);
          expect(observed.calls.stages).toContain("Read placement state");
          expect(observed.calls.stages).not.toContain(
            "Validate source and resolve placement",
          );
          expect(await publicRecord(database)).toEqual(original);
        }
      },
      30_000,
    );

    it("holds the public namespace from source validation through commit", async () => {
      const database = await copy("public_lock");
      const other = await session(database, true);
      const namespace = (
        await other.query("SELECT 'public'::regnamespace::oid::text AS oid")
      ).rows[0].oid;
      await other.query("BEGIN; SET LOCAL lock_timeout='10s'");
      let rename: Awaited<ReturnType<typeof queued>> | undefined;
      try {
        const inspect = before("Create schemas", async () => {
          rename = await queued(
            other,
            "ALTER SCHEMA public RENAME TO fixture_renamed; ROLLBACK",
          );
        });
        expect(await execute("run", database, inspect.runMove)).toBe(0);
        expect(rename?.waited).toBe(true);
        await rename!.done;
        expect(rename!.state()).toBe("done");
        const table = qualified(placementRecord.schema, placementRecord.name);
        expect(
          (
            await other.query(
              `SELECT payload->'bindings'->'namespaces'->>'public' AS oid FROM ${table}`,
            )
          ).rows,
        ).toEqual([{ oid: namespace }]);
      } finally {
        await other.query("ROLLBACK");
        await close(other);
      }
    }, 30_000);

    it("holds the placement record against writes from verification through the way-back commit", async () => {
      const { database, source } = await moved("record_lock");
      const table = qualified(placementRecord.schema, placementRecord.name);
      await within(database, async (other) => {
        await other.query("SET lock_timeout = '10s'");
        let write: Awaited<ReturnType<typeof queued>> | undefined;
        const hold = before("Check move marker", async () => {
          write = await queued(
            other,
            `UPDATE ${table} SET revision = revision + 1`,
          );
        });
        expect(await execute("rollback", database, hold.runMove)).toBe(0);
        expect(write?.waited).toBe(true);
        // PostgreSQL resolves the waiting UPDATE after the drop commits.
        await expect(write?.done).resolves.toMatchObject({ code: "42P01" });
      });
      expect(await recordRelations(database)).toEqual([]);
      expect(await within(database, userSchemas)).toEqual(["public"]);
      expect(await record(database)).toEqual(source);
    }, 30_000);

    it("returns an untouched move to the source layout, rows and catalog", async () => {
      const { database, source } = await moved("clean");
      expect(await record(database)).toEqual(source);
      expect(await execute("rollback", database)).toBe(0);
      expect(await recordRelations(database)).toEqual([]);
      expect(await within(database, userSchemas)).toEqual(["public"]);
      expect(await record(database)).toEqual(source);
      const text = await report(database);
      expect(text).toContain("## Way back: PASS");
      expect(text).toContain("## Drift: 0 differences");
      const elapsed = text.match(
        /Rows read under ACCESS EXCLUSIVE in [\d.]+ s\./,
      );
      expect(elapsed).toBeTruthy();
      process.stdout.write(`${elapsed![0]}\n`);
      expect(
        await readFile(join(output, database, "catalog.rollback.json"), "utf8"),
      ).toEqual(
        await readFile(join(output, database, "catalog.before.json"), "utf8"),
      );
    });

    const waitingKinds = [
      "moved_table",
      "preprod_table",
      "view",
      "sequence",
      "owned_sequence",
      "ledger",
    ] as const;
    async function waitingSql(
      database: string,
      kind: (typeof waitingKinds)[number],
    ) {
      if (kind === "moved_table")
        return "UPDATE mainnet.\"Job\" SET name = 'zz'";
      if (kind === "preprod_table")
        return 'INSERT INTO preprod."AgentPricing"(id, "updatedAt", "pricingType") VALUES (\'zz\', now(), \'FREE\')';
      if (kind === "ledger")
        return "UPDATE public._prisma_migrations SET logs = 'zz'";
      return within(
        database,
        async (db) => {
          if (kind === "view") {
            const { rows } = await db.query<{ ref: string }>(
              `SELECT format('%I.%I', schemaname, viewname) AS ref FROM pg_catalog.pg_views
               WHERE schemaname IN ('shared', 'mainnet') ORDER BY 1 LIMIT 1`,
            );
            return `COMMENT ON VIEW ${rows[0].ref} IS 'zz'`;
          }
          const owned = kind === "owned_sequence" ? "" : "NOT ";
          const { rows } = await db.query<{ ref: string }>(
            `SELECT format('%I.%I', n.nspname, c.relname) AS ref
             FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relkind = 'S' AND n.nspname IN ('shared', 'mainnet')
               AND ${owned}EXISTS (SELECT FROM pg_catalog.pg_depend d
                 WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid
                   AND d.refclassid = 'pg_catalog.pg_class'::regclass AND d.deptype IN ('a', 'i'))
             ORDER BY 1 LIMIT 1`,
          );
          return `SELECT nextval('${rows[0].ref}')`;
        },
        true,
      );
    }
    it.each(waitingKinds)(
      "makes a statement on a locked %s wait for the reversal",
      async (name) => {
        const { database, source } = await moved(`wait_${name}`);
        const sql = await waitingSql(database, name);
        const other = await session(database);
        let statement: Awaited<ReturnType<typeof queued>> | undefined;
        const { runMove, calls } = before("Check move marker", async () => {
          statement = await queued(other, sql);
        });
        await execute("rollback", database, runMove);
        expect(statement?.waited).toBe(true);
        await statement?.done;
        expect(calls.moves).toBe(1);
        expect(await within(database, userSchemas)).toEqual(["public"]);
        expect(await report(database)).toContain("## Way back: PASS");
        const after = await record(database);
        expect(after.balances).toEqual(source.balances);
        // A queued write to the application's tables never landed.
        const application = (rows: typeof after.tables) =>
          rows.filter(({ name }) => name !== "_prisma_migrations");
        expect(application(after.tables)).toEqual(application(source.tables));
      },
    );

    it.each(placementSchemas)(
      "makes a rename of schema %s wait for the reversal",
      async (schema) => {
        const { database, source } = await moved(`rename_${schema}`);
        const other = await session(database);
        let statement: Awaited<ReturnType<typeof queued>> | undefined;
        const { runMove } = before("Lock split layout", async () => {
          statement = await queued(
            other,
            `ALTER SCHEMA ${schema} RENAME TO zz`,
          );
        });
        await execute("rollback", database, runMove);
        expect(statement?.waited).toBe(true);
        await statement?.done;
        if (schema === "public" && statement?.state() === "done")
          await other.query("ALTER SCHEMA zz RENAME TO public");
        expect(await within(database, userSchemas)).toEqual(["public"]);
        expect(await record(database)).toEqual(source);
      },
    );

    // A recorded table that is outside the three schemas at the first read of
    // the lock set and back at the second holds no lock. Only the second read
    // can see that: its identity is the recorded one.
    it("refuses a recorded table that came back between the two reads of the lock set", async () => {
      const { database } = await moved("between_reads");
      await within(database, (db) =>
        db.query('CREATE SCHEMA zz; ALTER TABLE mainnet."Job" SET SCHEMA zz'),
      );
      const holder = await session(database);
      const other = await session(database);
      let returned: Promise<unknown> | undefined;
      const { runMove } = hooked({
        "Lock split layout": async () => {
          await holder.query(
            'BEGIN; LOCK TABLE mainnet."Agent" IN ACCESS SHARE MODE',
          );
          // Once the reversal waits inside its lock loop, after its first read.
          returned = (async () => {
            while (
              !(
                await admin.query(
                  `SELECT FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_stat_activity a USING (pid)
                   WHERE NOT l.granted AND a.datname = $1`,
                  [database],
                )
              ).rowCount
            );
            await other.query('ALTER TABLE zz."Job" SET SCHEMA mainnet');
            await holder.query("COMMIT");
          })();
        },
        // The row comparison covers the original value.
        "Remove empty Preprod": () =>
          queued(other, "UPDATE mainnet.\"Job\" SET name = 'zz'"),
      });
      expect(await execute("rollback", database, runMove)).toBe(1);
      await returned;
      expect(await within(database, userSchemas)).toEqual([...split, "zz"]);
      expect(await report(database)).toMatch(
        /Reverse move \| FAIL \| .*mainnet\."Job"/,
      );
      expect(
        (
          await within(database, (db) =>
            db.query(`SELECT FROM mainnet."Job" WHERE name = 'zz'`),
          )
        ).rowCount,
      ).toBe(0);
    });

    it.each([
      [
        "advisory",
        "SELECT pg_advisory_lock(40, 45)",
        "Rehearsal advisory lock (40, 45)",
      ],
      [
        "relation",
        'BEGIN; LOCK TABLE mainnet."Job" IN ACCESS SHARE MODE',
        'mainnet."Job" cannot be locked',
      ],
    ])(
      "names the held %s lock",
      async (name, hold, label) => {
        const { database, source } = await moved("held_" + name);
        const objects = await attemptRecord(database);
        const holder = await session(database);
        await holder.query(hold);
        const result = execute("rollback", database);
        try {
          await until(async () =>
            Boolean(
              (
                await admin.query(
                  `SELECT FROM pg_stat_activity a JOIN pg_locks l USING (pid)
           WHERE a.datname = $1 AND a.application_name = 'network-rehearsal' AND NOT l.granted`,
                  [database],
                )
              ).rowCount,
            ),
          );
          const exit = await result;
          const section = await assertOutcome(
            database,
            source,
            objects,
            exit,
            await report(database),
          );
          expect(section).toContain(label);
        } finally {
          await close(holder);
          await result;
        }
      },
      30_000,
    );

    it("sets the rehearsal session limits and isolation at connection startup", async () => {
      const { database } = await moved("startup");
      const scoped = `ALTER ROLE ${quote(owner)} IN DATABASE ${quote(database)}`;
      for (const setting of [
        "idle_session_timeout",
        "idle_in_transaction_session_timeout",
        "transaction_timeout",
      ])
        await admin.query(`${scoped} SET ${setting} = '10ms'`);
      await admin.query(
        `${scoped} SET default_transaction_isolation = 'serializable'`,
      );
      try {
        async function idle(db: Client) {
          const pid = await pidOf(db);
          await until(
            async () =>
              !(
                await admin.query(
                  `SELECT FROM pg_stat_activity WHERE pid = $1 AND (clock_timestamp() - state_change < interval '50ms'
             OR clock_timestamp() - xact_start < interval '50ms')`,
                  [pid],
                )
              ).rowCount,
          );
        }
        const { runMove } = hooked({ Begin: idle, "Read recorded rows": idle });
        expect(await execute("rollback", database, runMove)).toBe(0);
        expect(await report(database)).toContain("## Way back: PASS");
      } finally {
        await admin.query(`${scoped} RESET ALL`);
      }
    }, 30_000);

    const { causes, gone, cancel } = interruptionCauses(() => admin, within);

    it.each(["run", "rollback"] as const)(
      "rejects cursor writes waiting for the %s to commit",
      async (mode) => {
        const database = await copy(`cursor_wait_${mode}`);
        const original = await within(database, async (db) => {
          await seedCursorKeys(db, networkCursorKeys);
          return cursorSnapshot(db, "public");
        });
        const forward = mode === "run";
        if (!forward) expect(await execute("run", database)).toBe(0);
        const schema = forward ? "public" : "shared";
        const destination = forward ? "shared" : "public";
        const key = forward
          ? networkCursorKeys[0]
          : `mainnet:${networkCursorKeys[0]}`;
        const table = createSqlTables(
          forward
            ? PUBLIC_LAYOUT
            : {
                shared: "shared",
                mainnet: "mainnet",
                preprod: "preprod",
                preprodOn: true,
              },
        ).sharedTable("sync_metadata").text;
        const prisma = createPrismaClient(url(database, owner), { schema });
        const prepared = await session(database);
        const simple = await session(database);
        const observer = await session(database);
        const relation = (
          await observer.query("SELECT $1::regclass::oid AS oid", [table])
        ).rows[0].oid;
        const data = { cursorId: randomUUID(), lastSyncedAt: new Date() };
        const statement = {
          name: "held_cursor_write",
          text: `WITH held AS (SELECT 1 WHERE $1::boolean), changed AS (
            INSERT INTO ${table} (id, key, "cursorId", "lastSyncedAt", "updatedAt")
            SELECT $2, $3, $4, now(), now() FROM held
            ON CONFLICT (key) DO UPDATE SET "cursorId" = EXCLUDED."cursorId",
              "lastSyncedAt" = EXCLUDED."lastSyncedAt", "updatedAt" = EXCLUDED."updatedAt")
            SELECT EXISTS (SELECT FROM held)`,
        };
        const values = [uuidv7(), key, data.cursorId];
        let outcomes: Promise<boolean[]> | undefined;
        try {
          await prepared.query({ ...statement, values: [false, ...values] });
          expect(await prisma.syncMetadata.count({ where: { key } })).toBe(1);
          const withWaiters: Move = (
            db,
            time,
            direction,
            log,
            id,
            endpoint,
            gate,
          ) =>
            move(db, time, direction, log, id, endpoint, async (...args) => {
              await gate!(...args);
              const writes = [
                prisma.syncMetadata.upsert({
                  where: { key },
                  create: { key, ...data },
                  update: data,
                }),
                prisma.syncMetadata.updateMany({ where: { key }, data }),
                prepared.query({ ...statement, values: [true, ...values] }),
                simple.query(`UPDATE ${table} SET "cursorId" = NULL`),
              ];
              outcomes = Promise.all(
                writes.map(async (write) => {
                  try {
                    await write;
                    return true;
                  } catch {
                    return false;
                  }
                }),
              );
              await until(
                async () =>
                  (
                    await observer.query(
                      "SELECT FROM pg_locks WHERE relation = $1 AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
                      [relation],
                    )
                  ).rowCount === writes.length,
              );
            });
          const exit = await execute(mode, database, withWaiters);
          expect(await outcomes).toEqual([false, false, false, false]);
          expect(exit).toBe(0);
          expect(
            (
              await observer.query("SELECT to_regclass($1) IS NULL AS gone", [
                table,
              ])
            ).rows[0].gone,
          ).toBe(true);
          const expected = forward
            ? expectedCursorMove(original, networkCursorKeys).rows
            : original;
          expect(
            JSON.stringify(await cursorSnapshot(observer, destination)) ===
              JSON.stringify(expected),
          ).toBe(true);
        } finally {
          await outcomes;
          await prisma.$disconnect();
        }
      },
      30_000,
    );

    it.each([
      "advanced",
      "missing",
      "reverse target",
      "unrecorded",
      "before digest",
    ] as const)(
      "keeps the split layout and record when a cursor is %s",
      async (kind) => {
        const database = await copy(`cursor_${kind.replaceAll(" ", "_")}`);
        const { present } = await within(database, seedCursorKeys);
        const source = await record(database);
        expect(await execute("run", database)).toBe(0);
        const from = present[0];
        const to = `mainnet:${from}`;
        const table = qualified(placementRecord.schema, placementRecord.name);
        await within(database, async (db) => {
          const keys = (await savedDelta(db)).keys;
          const index = keys.findIndex((entry) => entry.from === from);
          expect(index).toBeGreaterThanOrEqual(0);
          switch (kind) {
            case "advanced":
              await db.query(
                'UPDATE shared.sync_metadata SET "cursorId"=gen_random_uuid()::text WHERE key=$1',
                [to],
              );
              break;
            case "missing":
              await db.query("DELETE FROM shared.sync_metadata WHERE key=$1", [
                to,
              ]);
              break;
            case "reverse target":
              await db.query(
                `INSERT INTO shared.sync_metadata (id,key,"updatedAt","lastSyncedAt")
                VALUES (gen_random_uuid(),$1,now(),now())`,
                [from],
              );
              break;
            case "unrecorded":
              await db.query(
                `UPDATE ${table} SET payload=payload #- $1::text[]`,
                [["delta", "keys", String(index)]],
              );
              break;
            case "before digest":
              await db.query(
                `UPDATE ${table} SET payload=jsonb_set(payload,$1::text[],to_jsonb($2::text))`,
                [["delta", "keys", String(index), "before"], "0".repeat(32)],
              );
              break;
          }
        });
        const before = await attemptRecord(database);
        const exit = await execute("rollback", database);
        const text = await report(database);
        expect(exit).toBe(1);
        expect(await within(database, userSchemas)).toEqual(split);
        await assertOutcome(database, source, before, exit, text);
        const reason = {
          advanced: `Recorded Network cursor missing or changed: ${to}`,
          missing: `Recorded Network cursor missing or changed: ${to}`,
          "reverse target": from,
          unrecorded:
            'Gate: recorded rows differ before COMMIT in "public"."sync_metadata"',
          "before digest": `Restored Network cursor differs: ${from}`,
        };
        expect(text).toContain(reason[kind]);
      },
      30_000,
    );

    type Source = Awaited<ReturnType<typeof record>>;

    async function attemptRecord(
      database: string,
      externalChange?: string,
      layout = layouts.split,
    ) {
      return within(
        database,
        async (db) => {
          await db.query(
            externalChange
              ? "BEGIN ISOLATION LEVEL REPEATABLE READ"
              : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
          );
          try {
            if (externalChange) await db.query(externalChange);
            const schemas = await userSchemas(db);
            // The rollback oracle reads the database-local catalog independently
            // of the mover. Statistics and vacuum horizons may change between reads.
            const { rows: catalog } = await db.query(
              `SELECT c.relname, (xpath('/row/v/text()', query_to_xml(format(
                 $sql$SELECT md5(ARRAY(SELECT md5((to_jsonb(t) - %L::text[])::text) AS h
                   FROM pg_catalog.%I t ORDER BY h)::text) AS v$sql$,
                 CASE WHEN c.relname = 'pg_class'
                   THEN '{relpages,reltuples,relallvisible,relallfrozen,relfrozenxid,relminmxid}'
                   ELSE '{}' END, c.relname), false, true, '')))[1]::text AS checksum
               FROM pg_catalog.pg_class c WHERE c.relnamespace = 'pg_catalog'::regnamespace
                 AND c.relkind = 'r' AND NOT c.relisshared
                 AND c.relname NOT IN ('pg_statistic', 'pg_statistic_ext_data')
               ORDER BY c.relname`,
            );

            const { rows: relations } = await db.query(
              `SELECT n.oid AS namespace, c.oid, c.relname, c.relfilenode, c.relkind,
             CASE WHEN c.relkind IN ('r', 'm') THEN
               (xpath('/row/v/text()', query_to_xml(format(
                 'SELECT md5(ARRAY(SELECT t::text FROM ONLY %I.%I t ORDER BY t::text)::text) AS v',
                 n.nspname, c.relname), false, true, '')))[1]::text END AS rows
           FROM pg_catalog.pg_namespace n LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid
           WHERE n.nspname = ANY($1) ORDER BY n.oid, c.oid`,
              [schemas],
            );
            const { rows: sequences } = await db.query<{
              name: string;
              position: string;
              oid: string;
            }>(
              `SELECT format('%I.%I', schemaname, sequencename) AS name, format('%I.%I', schemaname, sequencename)::regclass::oid::text AS oid,
             (xpath('/row/v/text()', query_to_xml(format(
               'SELECT (last_value::numeric - CASE WHEN is_called THEN 0 ELSE %s END) AS v FROM %I.%I',
               increment_by, schemaname, sequencename), false, true, '')))[1]::text AS position
           FROM pg_catalog.pg_sequences WHERE schemaname = ANY($1) ORDER BY 1`,
              [schemas],
            );
            const balances = await ledger(db, layout, new Date("2100-01-01"));
            return {
              state: {
                catalog,
                relations,
                balances,
              },
              sequences,
            };
          } finally {
            await db.query("ROLLBACK");
          }
        },
        true,
      );
    }

    async function assertOutcome(
      database: string,
      before: Source,
      objects: Awaited<ReturnType<typeof attemptRecord>>,
      exit: number,
      text: string,
      externallyDrawn: readonly string[] = [],
    ) {
      const schemas = await within(database, userSchemas);
      const after = await record(database);
      const wayBack = text.slice(
        text.indexOf("## Way back"),
        text.indexOf("## Drift"),
      );
      expect(text).not.toContain("COMMIT pending");
      if (!schemas.includes("mainnet")) {
        expect(wayBack).toContain("Reversal committed | PASS |");
        const verdictRows = before.tables
          .filter((t) => t.name !== "_prisma_migrations")
          .map((table) => {
            const live = after.tables.find((row) => row.name === table.name);
            const matches = JSON.stringify(live) === JSON.stringify(table);
            const passed = wayBack.includes(
              `Rows and checksum "public"."${table.name}" | PASS |`,
            );
            const failed = wayBack.includes(
              `Rows and checksum "public"."${table.name}" | FAIL |`,
            );
            expect(passed || failed, table.name).toBe(true);
            if (!matches) expect(failed, table.name).toBe(true);
            return passed;
          });
        const allPass = verdictRows.every(Boolean);
        expect(wayBack.startsWith("## Way back: PASS")).toBe(allPass);
        if (allPass) {
          const moved = (rows: typeof before.tables) =>
            rows.filter((t) => t.name !== "_prisma_migrations");
          expect(moved(after.tables)).toEqual(moved(before.tables));
          if (
            schemas.length === 1 &&
            schemas[0] === "public" &&
            after.tables.length === before.tables.length
          )
            expect(after).toEqual(before);
        } else {
          expect(wayBack.startsWith("## Way back: FAIL")).toBe(true);
          expect(text).not.toContain("## Way back: PASS");
          expect(exit).not.toBe(0);
        }
      } else {
        expect(schemas).toEqual(split);
        expect(exit).not.toBe(0);
        expect(wayBack).toContain("## Way back: FAIL");
        expect(text).not.toContain("PASS");
        const current = await attemptRecord(database);
        expect(current.state).toEqual(objects.state);
        expect(current.sequences.map((s) => s.name)).toEqual(
          objects.sequences.map((s) => s.name),
        );
        for (const [i, sequence] of current.sequences.entries()) {
          const advance =
            BigInt(sequence.position) - BigInt(objects.sequences[i].position);
          expect(advance, sequence.name).toBeGreaterThanOrEqual(0n);
          if (
            before.sequences.some((s) => s.oid === sequence.oid) &&
            !externallyDrawn.includes(sequence.name)
          )
            expect(advance, sequence.name).toBe(0n);
          if (advance > 0n)
            process.stdout.write(
              `S-B sequence ${sequence.name} advanced by ${advance}\n`,
            );
        }
      }
      return wayBack;
    }

    // Keep the database name bound into the saved baseline. Each stage gets
    // the same split catalog, OIDs and rows, and its own report.
    async function matrix(
      name: string,
      run: (
        database: string,
        source: Source,
        stage: string,
        first: string,
        rollback: boolean,
      ) => Promise<void>,
    ) {
      const discovery = await moved(name + "_discovery");
      const clean = hooked({});
      expect(await execute("rollback", discovery.database, clean.runMove)).toBe(
        0,
      );
      await drop(discovery.database);
      const stages = clean.calls.stages;
      expect(stages.length).toBeGreaterThan(3);
      const first = stages[stages.indexOf("Begin") + 1];
      const { database, source } = await moved(name);
      async function cell(act: () => Promise<void>) {
        await act();
        for (const file of [
          "rollback-report.md",
          "catalog.rollback.json",
          "metrics.rollback.json",
          "locks.rollback.json",
        ])
          await rm(join(output, database, file), { force: true });
      }
      const refused = before(first, cancel);
      await cell(async () => {
        expect(await execute("rollback", database, refused.runMove)).toBe(1);
      });
      for (const stage of new Set([...stages, ...refused.calls.stages]))
        await cell(() =>
          run(database, source, stage, first, !stages.includes(stage)),
        );
    }

    function atStage(
      stage: string,
      first: string,
      rollback: boolean,
      inject: (db: Client) => Promise<unknown>,
    ) {
      return hooked({
        ...(rollback && {
          [first]: async () => {
            throw Error("rollback fixture");
          },
        }),
        [stage]: inject,
      }).runMove;
    }

    // Discovery plus one isolated reversal per stage. 120 s allows more than
    // three times the previous full-move matrix's measured 18 s.
    it.each(Object.entries(causes))(
      "preserves the recorded outcome for %s at each stage",
      async (name, inject) => {
        await matrix(name, async (database, source, stage, first, rollback) => {
          const objects = await attemptRecord(database);
          const exit = await execute(
            "rollback",
            database,
            atStage(stage, first, rollback, (db) => inject(db, stage)),
          );
          const text = await assertOutcome(
            database,
            source,
            objects,
            exit,
            await report(database),
          );
          expect(text).toContain("## Way back: FAIL");
          if (rollback) expect(text).toContain(first);
          else expect(await report(database)).toContain(`| ${stage} |`);
          process.stdout.write(`${name} | ${stage} | S-B\n`);
        });
      },
      120_000,
    );

    it.each(["at Begin", "during DDL"] as const)(
      "preserves rows and accounts for identities allocated by DDL auditing (%s)",
      async (when) => {
        const { database, source } = await moved(
          `audit_${when.replace(" ", "_")}`,
        );
        const seqName = await within(
          database,
          async (db) =>
            (
              await db.query<{ name: string }>(
                `SELECT sequencename AS name FROM pg_catalog.pg_sequences
                 WHERE schemaname = 'shared' ORDER BY 1 LIMIT 1`,
              )
            ).rows[0].name,
          true,
        );
        const splitSeq = `shared.${seqName}`;
        const publicSeq = `public.${seqName}`;
        const installTrigger = () =>
          within(
            database,
            (db) =>
              db.query(`
            CREATE FUNCTION information_schema.fixture_log_ddl() RETURNS event_trigger LANGUAGE plpgsql
              AS $$ BEGIN
                INSERT INTO public._prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count)
                  VALUES (pg_catalog.nextval(coalesce(to_regclass('${splitSeq}'), to_regclass('${publicSeq}')))::text,
                    'fixture', 'fixture_audit', now(), 0);
              END $$;
            CREATE EVENT TRIGGER fixture_log_ddl ON ddl_command_end WHEN TAG IN ('ALTER TABLE')
              EXECUTE FUNCTION information_schema.fixture_log_ddl()`),
            true,
          );
        if (when === "at Begin") await installTrigger();
        const objects = await attemptRecord(database);
        const run =
          when === "during DDL"
            ? before("Lock split layout", installTrigger).runMove
            : undefined;
        const exit = await execute("rollback", database, run);
        expect(exit).toBe(1);
        if (when === "during DDL")
          await within(
            database,
            (db) =>
              db.query(
                "DROP EVENT TRIGGER fixture_log_ddl; DROP FUNCTION information_schema.fixture_log_ddl()",
              ),
            true,
          );
        const text = await report(database);
        expect(text).toContain('Enabled event trigger "fixture_log_ddl"');
        await assertOutcome(
          database,
          source,
          objects,
          exit,
          text,
          when === "during DDL" ? [splitSeq] : [],
        );
        const current = await attemptRecord(database);
        const position = (r: typeof current) =>
          BigInt(r.sequences.find((s) => s.name === splitSeq)!.position);
        if (when === "at Begin")
          expect(position(current)).toBe(position(objects));
        else expect(position(current)).toBeGreaterThan(position(objects));
      },
      30_000,
    );

    async function installJobRowWrite(database: string) {
      await within(
        database,
        (db) =>
          db.query(`
          CREATE FUNCTION information_schema.fixture_write_job(value text) RETURNS void
          LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog SET session_replication_role = replica
          AS $$ BEGIN
            UPDATE public."Job" SET name = value WHERE id = 'fixture-job' AND name IS DISTINCT FROM value;
          END $$`),
        true,
      );
    }

    it.each(["enabled", "unvalidated"] as const)(
      "accounts for moved rows written during DDL (%s)",
      async (mode) => {
        const { database, source } = await moved(`ddl_rows_${mode}`);
        await installJobRowWrite(database);
        await within(
          database,
          (db) =>
            db.query(`
          CREATE FUNCTION information_schema.fixture_ddl_row() RETURNS event_trigger LANGUAGE plpgsql
          AS $$ BEGIN
            IF to_regclass('public."Job"') IS NOT NULL THEN
              PERFORM information_schema.fixture_write_job('DDL fixture');
            END IF;
          END $$;
          CREATE EVENT TRIGGER fixture_ddl_row ON ddl_command_end WHEN TAG IN ('ALTER TABLE')
            EXECUTE FUNCTION information_schema.fixture_ddl_row()`),
          true,
        );
        const objects = await attemptRecord(database);
        const run = mode === "enabled" ? undefined : withoutEventTriggerCheck();
        const exit = await execute("rollback", database, run);
        const text = await report(database);
        expect(exit).toBe(1);
        expect(await within(database, userSchemas)).toEqual(split);
        const wayBack = await assertOutcome(
          database,
          source,
          objects,
          exit,
          text,
        );
        expect(wayBack).toContain(
          mode === "enabled"
            ? 'Enabled event trigger "fixture_ddl_row"'
            : '"public"."Job"',
        );
      },
      30_000,
    );

    it("places unmoved audit rows under Drift", async () => {
      const { database, source } = await moved("audit_drift");
      await within(
        database,
        (db) =>
          db.query(`
        CREATE FUNCTION information_schema.fixture_audit() RETURNS event_trigger LANGUAGE plpgsql
          AS $$ BEGIN
            INSERT INTO public._prisma_migrations (id, checksum, migration_name, applied_steps_count)
              VALUES (pg_catalog.gen_random_uuid()::text, 'fixture', 'fixture_audit', 0);
          END $$;
        CREATE EVENT TRIGGER fixture_audit ON ddl_command_end WHEN TAG IN ('ALTER TABLE')
          EXECUTE FUNCTION information_schema.fixture_audit()`),
        true,
      );
      expect(
        await execute("rollback", database, withoutEventTriggerCheck()),
      ).toBe(1);
      const text = await report(database);
      const wayBack = text.slice(
        text.indexOf("## Way back"),
        text.indexOf("## Drift"),
      );
      expect(text).toContain("## Way back: PASS");
      expect(text).toContain(
        "The way back compares rows of the moved tables. All other comparisons, including unmoved tables, appear under Drift.",
      );
      expect(text).toContain(
        'Rows and checksum "public"."_prisma_migrations" | FAIL',
      );
      expect(wayBack).not.toContain("_prisma_migrations");
      const application = (rows: typeof source.tables) =>
        rows.filter(({ name }) => name !== "_prisma_migrations");
      expect(application((await record(database)).tables)).toEqual(
        application(source.tables),
      );
    }, 30_000);

    it("rolls back at the gate when a deferred constraint trigger writes a moved row", async () => {
      const { database, source } = await moved("deferred");
      const objects = await attemptRecord(database);
      const { runMove } = before("Restore public objects", (db) =>
        db.query(`
          CREATE TEMP TABLE fixture_queue (id text);
          CREATE FUNCTION pg_temp.fixture_apply() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN UPDATE public."Job" SET name = 'deferred fixture' WHERE id = NEW.id; RETURN NULL; END $$;
          CREATE CONSTRAINT TRIGGER fixture_apply AFTER INSERT ON fixture_queue
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pg_temp.fixture_apply();
          INSERT INTO fixture_queue VALUES ('fixture-job')`),
      );
      const exit = await execute("rollback", database, runMove);
      expect(await within(database, userSchemas)).toEqual(split);
      expect(
        await assertOutcome(
          database,
          source,
          objects,
          exit,
          await report(database),
        ),
      ).toContain('"public"."Job"');
    }, 30_000);

    it.each([
      "deferred trigger queued for COMMIT without trigger check",
      "concurrent DDL trigger with unreadable side table",
      "pre-existing self-disabling DDL trigger",
      "holdable cursor opened during the gate read",
      "row written after its table was read by the gate",
      "recorded table unreadable at the post-COMMIT verdict",
    ] as const)(
      "reports FAIL or preserves the split layout when a recorded table changes or is unreadable after the gate (%s)",
      async (cellName) => {
        const slug = cellName.split(" ").slice(0, 2).join("_").toLowerCase();
        const { database, source } = await moved(`late_${slug}`);
        const installCommitTrigger = (sideTable: boolean) =>
          within(
            database,
            (db) =>
              db.query(`
            CREATE OR REPLACE FUNCTION information_schema.fixture_disable_evt()
              RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $d$
              BEGIN ALTER EVENT TRIGGER fixture_commit_evt DISABLE; END $d$;
            CREATE OR REPLACE FUNCTION information_schema.fixture_commit_step()
              RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
              SET search_path = pg_catalog, public AS $s$
              BEGIN
                IF NEW.step = 1 THEN
                  SET CONSTRAINTS ALL DEFERRED;
                  INSERT INTO ${sideTable ? 'public."00_queue"' : "pg_temp.fixture_q"} VALUES (2);
                ELSE
                  UPDATE public."Job" SET name = 'commit-time write' WHERE id = 'fixture-job';
                END IF;
                RETURN NULL;
              END $s$;
            CREATE OR REPLACE FUNCTION information_schema.fixture_commit_arm()
              RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER
              SET search_path = pg_catalog, public AS $a$
              BEGIN
                ${
                  sideTable
                    ? `CREATE TABLE IF NOT EXISTS public."00_queue" (step integer PRIMARY KEY);
                       DROP TRIGGER IF EXISTS fixture_commit_step ON public."00_queue";
                       CREATE CONSTRAINT TRIGGER fixture_commit_step AFTER INSERT ON public."00_queue"
                         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
                         EXECUTE FUNCTION information_schema.fixture_commit_step();
                       INSERT INTO public."00_queue" VALUES (1);
                       PERFORM information_schema.fixture_disable_evt();`
                    : `IF to_regclass('pg_temp.fixture_q') IS NULL THEN
                         CREATE TEMP TABLE fixture_q (step integer);
                         CREATE CONSTRAINT TRIGGER fixture_commit_step AFTER INSERT ON pg_temp.fixture_q
                           DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
                           EXECUTE FUNCTION information_schema.fixture_commit_step();
                         INSERT INTO pg_temp.fixture_q VALUES (1);
                       END IF;`
                }
              END $a$;
            CREATE EVENT TRIGGER fixture_commit_evt ON ddl_command_end
              WHEN TAG IN ('${sideTable ? "DROP SCHEMA" : "ALTER TABLE"}')
              EXECUTE FUNCTION information_schema.fixture_commit_arm()`),
            true,
          );

        let pending = "";
        let run: Move | undefined;
        if (
          cellName ===
          "deferred trigger queued for COMMIT without trigger check"
        ) {
          await installCommitTrigger(false);
          run = withoutEventTriggerCheck({
            onCommit: async () => {
              pending = await report(database);
            },
          });
        } else if (
          cellName === "concurrent DDL trigger with unreadable side table"
        ) {
          run = hooked({
            "Lock split layout": () => installCommitTrigger(true),
            Commit: async () => {
              pending = await report(database);
            },
          }).runMove;
        } else if (cellName === "pre-existing self-disabling DDL trigger") {
          await installCommitTrigger(true);
        } else if (cellName === "holdable cursor opened during the gate read") {
          run = hooked({
            Gate: (db) =>
              db.query(`
              CREATE FUNCTION pg_temp.fixture_late_cursor_fn() RETURNS int LANGUAGE plpgsql VOLATILE AS $$
                BEGIN UPDATE public."Job" SET name = 'cursor commit write' WHERE id = 'fixture-job'; RETURN 1; END $$;
              DECLARE fixture_late_cursor CURSOR WITH HOLD FOR SELECT pg_temp.fixture_late_cursor_fn()`),
            Commit: async () => {
              pending = await report(database);
            },
          }).runMove;
        } else if (
          cellName === "row written after its table was read by the gate"
        ) {
          await installJobRowWrite(database);
          run = (db, time, ...rest) =>
            move(
              new Proxy(db, {
                get(target, key, receiver) {
                  if (key !== "query")
                    return Reflect.get(target, key, receiver);
                  return async (sql: string, values?: unknown[]) => {
                    const result = await db.query(sql, values);
                    if (
                      typeof sql === "string" &&
                      sql.includes('ONLY "public"."Job"')
                    )
                      await db.query(
                        `SELECT information_schema.fixture_write_job('after gate read')`,
                      );
                    return result;
                  };
                },
              }),
              async (name, step) => {
                if (name === "Commit") pending = await report(database);
                return time(name, step);
              },
              ...rest,
            );
        } else {
          run = (db, time, ...rest) =>
            move(
              db,
              async (name, step) => {
                if (name !== "Commit") return time(name, step);
                pending = await report(database);
                const result = await time(name, step);
                await within(
                  database,
                  (s) =>
                    s.query(
                      `REVOKE SELECT ON public."Job" FROM ${quote(owner)}`,
                    ),
                  true,
                );
                return result;
              },
              ...rest,
            );
        }

        const objects = await attemptRecord(database);
        const exit = await execute("rollback", database, run);
        expect(exit).toBe(1);
        const text = await report(database);
        const wayBack = await assertOutcome(
          database,
          source,
          objects,
          exit,
          text,
        );
        expect(wayBack).toContain("## Way back: FAIL");
        expect(await within(database, userSchemas)).toEqual(
          cellName === "pre-existing self-disabling DDL trigger"
            ? split
            : ["public"],
        );
        if (pending) {
          expect(pending).toMatch(/^# COMMIT pending for transaction \d+/);
          expect(pending).toContain("pg_xact_status");
          expect(pending).toContain("equal");
          expect(pending).toContain("not yet read");
          expect(pending).not.toContain("PASS");
        }
        if (!(await within(database, userSchemas)).includes("mainnet")) {
          expect(wayBack).toContain('Rows and checksum "public"."Job" | FAIL');
          if (cellName === "concurrent DDL trigger with unreadable side table")
            expect(text.slice(text.indexOf("## Drift"))).toContain(
              'Rows and checksum "public"."00_queue" | FAIL',
            );
        }
      },
      30_000,
    );

    it("requires holdable cursors to be closed before reading rows", async () => {
      const { database, source } = await moved("cursor");
      const objects = await attemptRecord(database);
      const run = before("Finish deferred work", (db) =>
        db.query(`
        CREATE FUNCTION pg_temp.fixture_cursor_write() RETURNS int LANGUAGE plpgsql VOLATILE AS $$
          BEGIN UPDATE public."Job" SET name = 'cursor fixture' WHERE id = 'fixture-job'; RETURN 1; END $$;
        DECLARE fixture_rows CURSOR WITH HOLD FOR SELECT pg_temp.fixture_cursor_write()`),
      );
      const exit = await execute("rollback", database, run.runMove);
      expect(
        await assertOutcome(
          database,
          source,
          objects,
          exit,
          await report(database),
        ),
      ).toContain('Open holdable cursor "fixture_rows"');
    }, 30_000);

    it("names the recorded enum during restoration", async () => {
      const { database, source } = await moved("rename_enum");
      const { schema, name } = await within(
        database,
        async (db) =>
          (
            await db.query<{ schema: string; name: string }>(
              `SELECT n.nspname AS schema, t.typname AS name
               FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
               WHERE t.typtype = 'e' AND n.nspname IN ('shared', 'mainnet')
               ORDER BY 1, 2 LIMIT 1`,
            )
          ).rows[0],
        true,
      );
      const change = `ALTER TYPE ${quote(schema)}.${quote(name)} RENAME TO fixture_enum`;
      const objects = await attemptRecord(database, change);
      const other = await session(database);
      const run = before("Restore public objects", () => other.query(change));
      const exit = await execute("rollback", database, run.runMove);
      expect(
        await assertOutcome(
          database,
          source,
          objects,
          exit,
          await report(database),
        ),
      ).toContain(`Restore enum ${quote(schema)}.${quote(name)}`);
    }, 30_000);

    it("refuses a direct rollback caller without a gate before it locks the split layout", async () => {
      const { database } = await moved("gate_required");
      const objects = await attemptRecord(database);
      const { runId } = JSON.parse(
        await readFile(join(output, database, "baseline.json"), "utf8"),
      );
      const stages: string[] = [];
      await within(database, async (db) => {
        await expect(
          move(
            db,
            (name, run) => {
              stages.push(name);
              return run();
            },
            "rollback",
            () => {},
            runId,
            rehearsalDestination(url(database, owner), [base.host])
              .endpointDigest,
          ),
        ).rejects.toThrow(RehearsalError);
      });
      expect(stages).toContain("Begin");
      expect(stages).not.toContain("Lock split layout");
      expect(await attemptRecord(database)).toEqual(objects);
    });

    it("compares the committed schema set with the baseline", async () => {
      const { database } = await moved("schema_drift");
      const run = before("Restore public objects", (db) =>
        db.query("CREATE SCHEMA fixture_schema"),
      );
      expect(await execute("rollback", database, run.runMove)).toBe(1);
      const text = await report(database);
      expect(text).toContain("## Way back: PASS");
      expect(text).toContain("Schemas are the baseline's | FAIL");
    });

    it("reports the server command tag and preserves each attempt", async () => {
      const { database, source } = await moved("command_tag");
      const objects = await attemptRecord(database);
      const injected = before("Commit", (db) =>
        db.query("SELECT 1 / 0").catch(() => {}),
      );
      const exit = await execute("rollback", database, injected.runMove);
      const text = await report(database);
      expect(
        await assertOutcome(database, source, objects, exit, text),
      ).toContain("Commit: transaction rolled back.");
      expect(await execute("rollback", database)).toBe(0);
      expect(await report(database, "rollback-report.2.md")).toContain(
        "## Way back: PASS",
      );
      expect(await report(database, "rollback-report.2.md")).toContain(
        "`locks.rollback.2.json`",
      );
      expect(await report(database)).toBe(text);
      expect(
        Array.isArray(
          JSON.parse(await report(database, "locks.rollback.json")),
        ),
      ).toBe(true);
      expect(
        Array.isArray(
          JSON.parse(await report(database, "locks.rollback.2.json")),
        ),
      ).toBe(true);
    }, 30_000);

    it.each(["gate enforced", "gate skipped"] as const)(
      "rolls back at the gate or fails the post-COMMIT verdict when a moved row changed (%s)",
      async (mode) => {
        const { database, source } = await moved(
          `changed_${mode.split(" ")[1]}`,
        );
        await within(database, (db) =>
          db.query(`UPDATE mainnet."Job" SET name = 'updated'`),
        );
        const objects = await attemptRecord(database);
        const changed = await record(database);
        const run: Move | undefined =
          mode === "gate enforced"
            ? undefined
            : (db, time, moveMode, log, runId, endpointDigest, gate) =>
                move(
                  db,
                  time,
                  moveMode,
                  log,
                  runId,
                  endpointDigest,
                  async (rows, xid) => {
                    await gate?.(rows, xid).catch(() => {});
                  },
                );
        const exit = await execute("rollback", database, run);
        expect(exit).toBe(1);
        const text = await report(database);
        const wayBack = await assertOutcome(
          database,
          source,
          objects,
          exit,
          text,
        );
        expect(await record(database)).toEqual(changed);
        if (mode === "gate enforced") {
          expect(await within(database, userSchemas)).toEqual(split);
          expect(wayBack).toContain('"public"."Job"');
        } else {
          expect(await within(database, userSchemas)).toEqual(["public"]);
          expect(wayBack).toContain('Rows and checksum "public"."Job" | FAIL');
        }
      },
      30_000,
    );

    it.each(["mainnet", "preprod"] as const)(
      "reports the row comparison or the unchanged layout for %s",
      async (schema) => {
        const { database, source } = await moved(`read_${schema}`);
        const target =
          schema === "mainnet" ? 'mainnet."Job"' : 'preprod."AgentPricing"';
        const change = `REVOKE SELECT ON ${target} FROM ${quote(owner)}`;
        const objects = await attemptRecord(database, change);
        const other = await session(database);
        let statement: Awaited<ReturnType<typeof queued>> | undefined;
        const injected = before("Remove empty Preprod", async () => {
          statement = await queued(other, change);
        });
        const exit = await execute("rollback", database, injected.runMove);
        expect(statement).toBeDefined();
        await statement?.done;
        const section = await assertOutcome(
          database,
          source,
          objects,
          exit,
          await report(database),
        );
        if (section.startsWith("## Way back: FAIL"))
          expect(section).toContain(
            schema === "mainnet"
              ? '"public"."Job"'
              : 'Check that "preprod"."AgentPricing" is empty',
          );
        process.stdout.write(
          `external read change | ${schema} | ${section.startsWith("## Way back: PASS") ? "S-A" : "S-B"}\n`,
        );
      },
      30_000,
    );

    it.each(placementSchemas.filter((schema) => schema !== "public"))(
      "preserves the original layout when a new relation occupies %s",
      async (schema) => {
        const { database, source } = await moved(`relation_${schema}`);
        const objects = await attemptRecord(database);
        const injected = before("Remove empty Preprod", () =>
          within(database, (db) =>
            db.query(`CREATE TABLE ${schema}.fixture_late (id integer)`),
          ),
        );
        const exit = await execute("rollback", database, injected.runMove);
        expect(await within(database, userSchemas)).toEqual(split);
        await within(database, (db) =>
          db.query(`DROP TABLE ${schema}.fixture_late`),
        );
        expect(
          await assertOutcome(
            database,
            source,
            objects,
            exit,
            await report(database),
          ),
        ).toContain(`Drop schema ${schema}: operation failed [2BP01]`);
      },
      30_000,
    );

    it("requires a row comparison for every original heap", async () => {
      const { database, source } = await moved("row_read");
      const objects = await attemptRecord(database);
      const injected = before("Read recorded rows", (db) =>
        db.query(
          'ALTER TABLE public."Job" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY',
        ),
      );
      const exit = await execute("rollback", database, injected.runMove);
      expect(
        await assertOutcome(
          database,
          source,
          objects,
          exit,
          await report(database),
        ),
      ).toContain('Read table "public"."Job"');
    });

    it.each(["stalled query", "rollback error"])(
      "releases the direct caller's session after a %s",
      async (cause) => {
        const { database } = await moved(`direct_${cause.split(" ")[0]}`);
        const db = await session(database);
        sessions.delete(db);
        const pid = await pidOf(db);
        try {
          await expect(
            move(
              db,
              async (name, run) => {
                if (name === "Check schemas") {
                  if (cause === "stalled query") {
                    await db.query("SET LOCAL statement_timeout = '9s'");
                    const query = {
                      text: "SELECT pg_sleep(60)",
                      query_timeout: 50,
                    };
                    await db.query(query);
                  }
                  throw Error("fixture");
                }
                if (cause === "rollback error" && name === "Rollback")
                  throw Error("fixture");
                return run();
              },
              "rollback",
              () => {},
              "",
              rehearsalDestination(url(database, owner), [base.host])
                .endpointDigest,
              async () => {},
            ),
          ).rejects.toThrow("Check schemas");
          expect(db.connection.stream.destroyed).toBe(true);
        } finally {
          db.connection.stream.destroy();
          await admin.query(
            "SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE pid = $1 AND datname = $2",
            [pid, database],
          );
          await db.end();
          await gone(pid);
        }
        expect(await within(database, userSchemas)).toEqual(split);
      },
      30_000,
    );

    it("keeps the pending row comparison when the transaction status is unavailable", async () => {
      const { database, source } = await moved("unresolved");
      const limit = (value: number) =>
        admin.query(
          `ALTER DATABASE ${quote(database)} CONNECTION LIMIT ${value}`,
        );
      const injected: Move = (db, time, ...rest) =>
        move(
          db,
          (name, run) =>
            time(name, async () => {
              const result = await run();
              if (name === "Commit") {
                await limit(0);
                db.connection.stream.destroy();
                throw Error("COMMIT reply unavailable");
              }
              return result;
            }),
          ...rest,
        );
      try {
        expect(await execute("rollback", database, injected)).toBe(1);
      } finally {
        await limit(-1);
      }
      expect(await within(database, userSchemas)).toEqual(["public"]);
      expect(await record(database)).toEqual(source);
      const text = await report(database);
      expect(text).toContain("## Way back: FAIL");
      expect(text).toMatch(/COMMIT outcome unknown for transaction \d+/);
      expect(text).toContain("not yet read");
      for (const { name } of source.tables.filter(
        (table) => table.name !== "_prisma_migrations",
      ))
        expect(text).toContain(
          `Rows before COMMIT "public"."${name}" | equal |`,
        );
    }, 30_000);

    it.each([true, false])(
      "reads the transaction outcome for a missing COMMIT reply (committed %s)",
      async (committed) => {
        const { database, source } = await moved(`reply_${committed}`);
        const objects = await attemptRecord(database);
        let pending = "";
        const injected: Move = (db, time, ...rest) =>
          move(
            new Proxy(db, {
              get(target, key, receiver) {
                if (key !== "query") return Reflect.get(target, key, receiver);
                return async (sql: string, values?: unknown[]) => {
                  if (sql !== "COMMIT") return db.query(sql, values);
                  pending = await report(database);
                  if (committed) await db.query(sql);
                  db.connection.stream.destroy();
                  throw Error("COMMIT reply unavailable");
                };
              },
            }),
            time,
            ...rest,
          );
        const exit = await execute("rollback", database, injected);
        expect(pending).toMatch(/^# COMMIT pending for transaction \d+/);
        expect(pending).toContain("pg_xact_status");
        expect(pending).toContain("equal");
        expect(pending).toContain("not yet read");
        expect(pending).not.toContain("PASS");
        for (const { name } of source.tables.filter(
          (t) => t.name !== "_prisma_migrations",
        ))
          expect(pending).toContain(
            `Rows before COMMIT "public"."${name}" | equal |`,
          );
        const wayBack = await assertOutcome(
          database,
          source,
          objects,
          exit,
          await report(database),
        );
        expect(wayBack).toContain(
          committed ? "COMMIT reply lost" : "Commit: operation failed",
        );
      },
      30_000,
    );

    it("waits for the reversing backend to exit before reading transaction status", async () => {
      const { database, source } = await moved("reply_wait");
      const objects = await attemptRecord(database);
      let moverPid = 0;
      let releaseStream = () => {};
      let commitPending: (() => Promise<void>) | undefined;
      let notifyCommit!: () => void;
      const enteredCommit = new Promise<void>((resolve) => {
        notifyCommit = resolve;
      });
      const injected: Move = async (db, time, ...rest) => {
        moverPid = await pidOf(db);
        const stream = db.connection.stream;
        const destroy = stream.destroy.bind(stream);
        stream.destroy = (() => stream) as typeof stream.destroy;
        releaseStream = () => {
          stream.destroy = destroy;
          destroy();
        };
        let broken = false;
        return move(
          new Proxy(db, {
            get(target, key, receiver) {
              if (key !== "query") return Reflect.get(target, key, receiver);
              return async (sql: string, values?: unknown[]) => {
                if (broken) throw Error("Connection lost");
                if (sql !== "COMMIT") return db.query(sql, values);
                broken = true;
                commitPending = async () => {
                  await db.query("COMMIT");
                  releaseStream();
                };
                notifyCommit();
                throw Error("COMMIT reply unavailable");
              };
            },
          }),
          time,
          ...rest,
        );
      };
      let settled = false;
      const running = execute("rollback", database, injected).finally(() => {
        settled = true;
      });
      try {
        await enteredCommit;
        const stamps = new Set<string>();
        await Promise.race([
          running,
          until(async () => {
            const { rows } = await admin.query<{ stamp: string }>(
              `SELECT state_change::text AS stamp FROM pg_catalog.pg_stat_activity
               WHERE datname = $1 AND pid <> $2 AND application_name = 'network-rehearsal'
                 AND state = 'idle'`,
              [database, moverPid],
            );
            for (const { stamp } of rows) stamps.add(stamp);
            return stamps.size >= 2;
          }),
        ]);
        expect(settled).toBe(false);
        await commitPending?.();
        const exit = await running;
        const wayBack = await assertOutcome(
          database,
          source,
          objects,
          exit,
          await report(database),
        );
        expect(wayBack).toContain("COMMIT reply lost");
      } finally {
        releaseStream();
        if (moverPid) await gone(moverPid);
        await running.catch(() => {});
      }
    }, 30_000);

    /** The product's mover with an act right after COMMIT returned. */
    const afterCommit =
      (act: (db: Client) => Promise<unknown>): Move =>
      (db, time, ...rest) =>
        move(
          db,
          async (name, step) => {
            const result = await time(name, step);
            if (name === "Commit") await act(db);
            return result;
          },
          ...rest,
        );

    it.each(["backend ended", "statement timeout"] as const)(
      "names every recorded table as FAIL when the read after COMMIT ends before it reads them (%s)",
      async (cause) => {
        const { database, source } = await moved(
          `verdict_${cause.split(" ")[1]}`,
        );
        const objects = await attemptRecord(database);
        const exit = await execute(
          "rollback",
          database,
          afterCommit(async (db) => {
            if (cause === "statement timeout")
              return db.query("SET statement_timeout = '1ms'");
            const pid = await pidOf(db);
            await admin.query("SELECT pg_terminate_backend($1)", [pid]);
            await gone(pid);
          }),
        );
        expect(exit).toBe(1);
        expect(await within(database, userSchemas)).toEqual(["public"]);
        const text = await report(database);
        expect(text).not.toContain("## Way back: PASS");
        const wayBack = await assertOutcome(
          database,
          source,
          objects,
          exit,
          text,
        );
        for (const { name } of source.tables.filter(
          (table) => table.name !== "_prisma_migrations",
        ))
          expect(wayBack).toContain(
            `Rows and checksum "public"."${name}" | FAIL |`,
          );
      },
      30_000,
    );

    it.each(["S-A", "S-B", "S-C"] as const)(
      "says the comparison was after COMMIT only when the read after COMMIT ran (%s)",
      async (state) => {
        const { database } = await moved(`sentence_${state.slice(-1)}`);
        const runMove =
          state === "S-B"
            ? before("Lock split layout", async () => {
                throw Error("rollback fixture");
              }).runMove
            : state === "S-C"
              ? afterCommit(() =>
                  within(
                    database,
                    (db) =>
                      db.query(
                        `UPDATE public."Job" SET name = 'after COMMIT' WHERE id = 'fixture-job'`,
                      ),
                    true,
                  ),
                )
              : undefined;
        const exit = await execute("rollback", database, runMove);
        expect(exit).toBe(state === "S-A" ? 0 : 1);
        expect(await within(database, userSchemas)).toEqual(
          state === "S-B" ? split : ["public"],
        );
        const text = await report(database);
        expect(text).toContain(
          `## Way back: ${state === "S-A" ? "PASS" : "FAIL"}`,
        );
        expect(text.includes("Compared with the baseline, after COMMIT")).toBe(
          state !== "S-B",
        );
      },
      30_000,
    );

    it.each(["REPLICA", "ALWAYS"] as const)(
      "refuses an event trigger enabled as %s before the way back changes anything",
      async (mode) => {
        const { database, source } = await moved(`evt_${mode.toLowerCase()}`);
        await within(
          database,
          (db) =>
            db.query(`
              CREATE FUNCTION information_schema.fixture_noop() RETURNS event_trigger
                LANGUAGE plpgsql AS $$ BEGIN END $$;
              CREATE EVENT TRIGGER fixture_noop ON ddl_command_end
                EXECUTE FUNCTION information_schema.fixture_noop();
              ALTER EVENT TRIGGER fixture_noop ENABLE ${mode}`),
          true,
        );
        const objects = await attemptRecord(database);
        const exit = await execute("rollback", database);
        expect(exit).toBe(1);
        expect(await within(database, userSchemas)).toEqual(split);
        const text = await report(database);
        await assertOutcome(database, source, objects, exit, text);
      },
      30_000,
    );
    it.each([
      [
        "taskEvent",
        `INSERT INTO shared."taskEvent"(id, "updatedAt", "taskId", network)
         VALUES ('fixture-preprod-event', now(), 'fixture-task', 'preprod')`,
        "Preprod-tagged Task events",
      ],
      [
        "soko_bot_delegation",
        `INSERT INTO shared.soko_bot(id, "updatedAt", "workspaceId")
         VALUES ('00000000-0000-4000-8000-000000000060', now(),
           '00000000-0000-4000-8000-000000000040');
         INSERT INTO shared.soko_bot_turn(id, "updatedAt", "sokoBotId", "workspaceId", source,
           "clientTurnId", "userMessage", "capabilityNames", "deadlineAt", network)
         VALUES ('00000000-0000-4000-8000-000000000061', now(),
           '00000000-0000-4000-8000-000000000060', '00000000-0000-4000-8000-000000000040',
           'SCHEDULE', 'fixture-preprod-turn', 'Fixture', '{}', now(), 'mainnet');
         INSERT INTO shared.soko_bot_delegation(id, "updatedAt", "turnId", "toolCallId", kind, action, network)
         VALUES ('00000000-0000-4000-8000-000000000062', now(),
           '00000000-0000-4000-8000-000000000061', 'fixture-tool-call', 'JOB', 'hire', 'preprod')`,
        "Preprod-tagged Soko Bot delegations",
      ],
      [
        "soko_bot_schedule",
        `INSERT INTO shared.soko_bot(id, "updatedAt", "workspaceId")
         VALUES ('00000000-0000-4000-8000-000000000070', now(),
           '00000000-0000-4000-8000-000000000040');
         INSERT INTO mainnet.soko_bot_schedule(id, "updatedAt", "sokoBotId", "workspaceId", name,
           timezone, "cronExpression", prompt, "nextRunAt", network)
         VALUES ('00000000-0000-4000-8000-000000000071', now(),
           '00000000-0000-4000-8000-000000000070', '00000000-0000-4000-8000-000000000040',
           'Fixture', 'UTC', '* * * * *', 'Fixture', now(), 'preprod')`,
        "Preprod-tagged Soko Bot schedules",
      ],
    ] as const)(
      "refuses reversal in reverseCrossingKeyDecision when %s carries a preprod tag",
      async (table, insertSql, diagnostic) => {
        const { database } = await moved(`preprod_${table}`);
        const { runId } = JSON.parse(
          await readFile(join(output, database, "baseline.json"), "utf8"),
        ) as { runId: string };
        const { endpointDigest } = rehearsalDestination(url(database, owner), [
          base.host,
        ]);
        await within(database, (db) => db.query(insertSql));
        const beforeAttempt = await attemptRecord(database);
        await within(database, async (db) => {
          await expect(
            move(
              db,
              recordTiming([]),
              "rollback",
              () => {},
              runId,
              endpointDigest,
              async () => {},
            ),
          ).rejects.toThrow(diagnostic);
        });
        expect(await within(database, userSchemas)).toEqual(split);
        expect(await attemptRecord(database)).toEqual(beforeAttempt);
        expect(
          await within(database, async (db) => {
            await db.query("BEGIN READ ONLY; SET LOCAL row_security = off");
            try {
              await lockSchemas(db);
              return await readPlacement(db, { endpointDigest });
            } finally {
              await db.query("ROLLBACK");
            }
          }),
        ).toMatchObject({ state: "pending", record: { runId } });
      },
    );

    it("writes all rollback lock observations to locks.rollback.json and names it in the report", async () => {
      const { database } = await moved("lock_evidence");
      const run = before("Commit", () => samplerPolled(admin, database));
      expect(await execute("rollback", database, run.runMove)).toBe(0);
      const text = await report(database);
      expect(text).toMatch(
        /Lock window \(Lock split layout to Commit\): [\d.]+ s\./,
      );
      const lockSection = text
        .split("## Longest observed locks")[1]
        ?.split("\n## ")[0];
      expect(lockSection).toContain("`locks.rollback.json`");
      const tableRows = lockTableRows(text);
      expect(tableRows).toHaveLength(10);
      expect(tableRows.some(([, mode]) => mode === "AccessExclusiveLock")).toBe(
        true,
      );
      const rawLocks = await report(database, "locks.rollback.json");
      expect(rawLocks).not.toContain(ownerPassword);
      expect(rawLocks).not.toContain(base.password);
      expect(rawLocks).not.toContain("fixture@example.invalid");
      const locks = JSON.parse(rawLocks) as RecordedLockObservation[];
      expect(Array.isArray(locks)).toBe(true);
      expect(locks.length).toBeGreaterThan(tableRows.length);
    });

    it("preserves the SQL way-back path for older pending move records lacking an outside witness", async () => {
      const database = await copy("legacy_pending_wayback");
      const source = await record(database);
      expect(await execute("run", database)).toBe(0);
      await within(database, async (db) => {
        const { rows } = await db.query<{ hasOutside: boolean }>(
          "SELECT (payload ? 'outside') AS \"hasOutside\" FROM ONLY public.sokosumi_network_placement",
        );
        expect(rows).toEqual([{ hasOutside: true }]);
        await db.query(
          "UPDATE public.sokosumi_network_placement SET payload = payload - 'outside'",
        );
      });
      expect(await execute("rollback", database)).toBe(0);
      expect(await within(database, userSchemas)).toEqual(["public"]);
      expect(await record(database)).toEqual(source);
    }, 30_000);
  },
);
