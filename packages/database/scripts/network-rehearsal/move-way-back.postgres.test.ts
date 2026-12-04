import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import { layouts, ledger } from "./checks.js";
import { crossingKeys, move } from "./move.js";
import { guardedUrl, type Move, rehearse } from "./runner.js";

// The claim: after a committed move the way back restores the layout and
// every Mainnet row whenever the mover's objects keep their recorded identity,
// whatever else changed; otherwise it refuses, names the object and changes
// nothing. Every case runs the mover as a database owner that is not a
// superuser, through the runner. Waits are observed in pg_locks, never slept.
const databaseUrl = process.env.NETWORK_REHEARSAL_TEST_DATABASE_URL;
const split = ["mainnet", "preprod", "public", "shared"];

// Slowest case in a full run of the file with two workers: 1.8 s on PostgreSQL
// 17, 1.9 s on 18 (a move and its reversal on a fully migrated database).
// Three times that is 6 s; the limit is the 15 s runner.postgres.test.ts gives
// its equal cases, because CI's runner is slower than the machine measured on.
describe.skipIf(!databaseUrl)(
  "the way back after a committed move",
  { timeout: 15_000 },
  () => {
    const prefix = `wayback_${randomBytes(5).toString("hex")}`;
    const template = `${prefix}_seed`;
    const owner = `${prefix}_owner`;
    const friend = `${prefix}_friend`;
    const databases = new Set<string>();
    const sessions = new Set<Client>();
    let base: URL;
    let admin: Client;
    let output: string;
    let expectedCrossingKeys: (readonly [string, string[], string])[];

    function url(database: string, user?: string) {
      const result = new URL(base);
      result.pathname = `/${database}`;
      if (user) result.username = user;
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
      await admin.query(`CREATE ROLE ${quote(friend)}`);
      await admin.query(
        `CREATE ROLE ${quote(owner)} LOGIN IN ROLE ${quote(friend)}`,
      );
      // The forward run's write probes count trigger calls, which a role
      // that is not a superuser may do only with this grant.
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
        SELECT nextval('calendar_invalidation_revision_seq');
        SELECT nextval('table_change_sequence_seq');
        RESET search_path;
      `);
          // Trigger functions keep the write's effect, so the forward run's
          // write probes pass (as in runner.postgres.test.ts).
          const { rows } = await db.query<{ fn: string }>(
            `SELECT DISTINCT t.tgfoid::regprocedure::text AS fn
           FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
           WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
             AND t.tgname <> 'soko_bot_admin_action_append_only'`,
          );
          for (const { fn } of rows) {
            await db.query(`CREATE OR REPLACE FUNCTION ${fn} RETURNS trigger LANGUAGE plpgsql
            AS $$ BEGIN IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$`);
          }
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
        },
        true,
      );
      // Copies and re-owns a fully migrated database: seconds here, and CI
      // allows a hook ten.
    }, 60_000);

    afterEach(async () => {
      for (const db of sessions) await close(db);
      for (const database of databases) {
        if (database === template) continue;
        await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
        databases.delete(database);
      }
    });

    afterAll(async () => {
      try {
        for (const database of databases)
          await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
        await admin.query(
          `REVOKE SET ON PARAMETER track_functions FROM ${quote(owner)}`,
        );
        await admin.query(`DROP ROLE IF EXISTS ${quote(owner)}`);
        await admin.query(`DROP ROLE IF EXISTS ${quote(friend)}`);
      } finally {
        await admin?.end();
        if (output) await rm(output, { force: true, recursive: true });
      }
    });

    async function execute(
      mode: "run" | "rollback",
      database: string,
      runMove?: Move,
    ) {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        return await rehearse(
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
      } finally {
        log.mockRestore();
      }
    }

    const report = (database: string, name = "rollback-report.md") =>
      readFile(join(output, database, name), "utf8");

    /** The product's mover with a hook before each named stage. */
    function hooked(acts: Record<string, () => Promise<unknown>>) {
      const calls = { moves: 0, stages: [] as string[] };
      const runMove: Move = (db, time, ...rest) => {
        calls.moves++;
        return move(
          db,
          async (name, run) => {
            calls.stages.push(name);
            await acts[name]?.();
            return time(name, run);
          },
          ...rest,
        );
      };
      return { runMove, calls };
    }
    const before = (stage: string, act: () => Promise<unknown>) =>
      hooked({ [stage]: act });

    /**
     * The untouched-data record: per table of the application its rows (count
     * and an md5 of all of them), OID and file node; each sequence's state;
     * the balances. Keyed by name, so it reads the same on both layouts.
     */
    async function record(database: string) {
      return within(database, async (db) => {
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
             AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_class'::regclass
               AND d.objid = c.oid AND d.deptype = 'e')
           ORDER BY 1`,
        );
        const { rows: sequences } = await db.query(
          `SELECT sequencename AS name, last_value::text AS value FROM pg_catalog.pg_sequences
           WHERE schemaname IN ('public', 'shared', 'mainnet') ORDER BY 1`,
        );
        return {
          tables,
          sequences,
          balances: await ledger(db, layout, new Date("2100-01-01")),
        };
      });
    }

    /** Which object sits in which schema: a refusal leaves it as it was. */
    const layout = (database: string) =>
      within(database, async (db) => {
        const { rows } = await db.query(
          `SELECT md5(string_agg(d.classid || ' ' || d.objid || ' ' || n.nspname, ',' ORDER BY 1)) AS objects,
             (SELECT md5(string_agg(description, ',' ORDER BY objoid)) FROM pg_catalog.pg_description
               WHERE classoid = 'pg_namespace'::regclass) AS comments
           FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_namespace n ON n.oid = d.refobjid
           WHERE d.refclassid = 'pg_namespace'::regclass AND n.nspname !~ '^pg_'
             AND n.nspname <> 'information_schema'`,
        );
        return rows;
      });

    /** A copy of the seeded database, owned by the mover's role. */
    async function copy(name: string) {
      const database = `${prefix}_${name}`;
      await admin.query(
        `CREATE DATABASE ${quote(database)} OWNER ${quote(owner)} TEMPLATE ${quote(template)}`,
      );
      databases.add(database);
      return database;
    }

    async function moved(name: string) {
      const database = await copy(name);
      const source = await record(database);
      const exit = await execute("run", database);
      // The failed checks say why, should the forward run not pass.
      expect(
        (await report(database, "report.md")).match(/^.*\| FAIL \|.*$/gm),
      ).toBeNull();
      expect(exit).toBe(0);
      return { database, source };
    }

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
        () => {
          state = "failed";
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

    it("returns an untouched move to the source layout, rows and catalog", async () => {
      const { database, source } = await moved("clean");
      expect(await record(database)).toEqual(source);
      expect(await execute("rollback", database)).toBe(0);
      expect(await within(database, userSchemas)).toEqual(["public"]);
      expect(await record(database)).toEqual(source);
      const text = await report(database);
      expect(text).toContain("## Way back: PASS");
      expect(text).toContain("## Drift: 0 differences");
      expect(
        await readFile(join(output, database, "catalog.rollback.json"), "utf8"),
      ).toEqual(
        await readFile(join(output, database, "catalog.before.json"), "utf8"),
      );
    });

    // The mover's objects keep their identity; something about them, or
    // something else, changed after COMMIT. The way back runs and the check
    // lists the change. `differs` are the parts of the data record the other
    // session itself changed.
    type Part = "tables" | "sequences" | "balances";
    const carried: [
      name: string,
      sql: string,
      listed: RegExp,
      options?: { wayBack?: "FAIL"; differs?: Part[]; superuser?: true },
    ][] = [
      [
        "index",
        'CREATE INDEX zz_idx ON mainnet."Job"(id)',
        /index public\.Job\.zz_idx \| FAIL/,
      ],
      [
        "constraint",
        'ALTER TABLE mainnet."Job" ADD CONSTRAINT zz_check CHECK (id IS NOT NULL)',
        /constraint public\.Job\.zz_check \| FAIL/,
      ],
      [
        "trigger",
        'CREATE TRIGGER zz_trigger BEFORE UPDATE ON mainnet."Job" FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()',
        /trigger public\.Job\.zz_trigger \| FAIL/,
      ],
      [
        "table_comment",
        "COMMENT ON TABLE shared.\"user\" IS 'zz'",
        /table public\.user \| FAIL/,
      ],
      [
        "table_acl",
        'GRANT SELECT ON shared."user" TO PUBLIC',
        /table public\.user \| FAIL/,
      ],
      [
        "table_owner",
        `ALTER TABLE shared."user" OWNER TO ${quote(friend)}`,
        /table public\.user \| FAIL/,
        { superuser: true },
      ],
      [
        "row_security",
        'ALTER TABLE mainnet."Job" ENABLE ROW LEVEL SECURITY',
        /table public\.Job \| FAIL/,
      ],
      [
        "rule",
        'CREATE RULE zz_rule AS ON DELETE TO mainnet."Job" DO ALSO NOTIFY zz',
        /rule public\.Job\.zz_rule \| FAIL/,
      ],
      [
        "unlogged",
        "ALTER TABLE shared.verification SET UNLOGGED",
        /table public\.verification \| FAIL/,
        { differs: ["tables"] },
      ],
      [
        "column",
        'ALTER TABLE mainnet."Job" ADD COLUMN zz integer',
        /Rows before COMMIT "public"\."Job" \| FAIL/,
        { wayBack: "FAIL", differs: ["tables"] },
      ],
      [
        "rows",
        'UPDATE mainnet."Transaction" SET amount = amount + 1',
        /Rows before COMMIT "public"\."Transaction" \| FAIL/,
        { wayBack: "FAIL", differs: ["tables", "balances"] },
      ],
      [
        "view",
        `DO $$ BEGIN EXECUTE format('CREATE OR REPLACE VIEW shared.task_visible_topic AS SELECT v.*, 1 AS zz FROM (%s) v',
          rtrim(pg_get_viewdef('shared.task_visible_topic'::regclass), ';')); END $$;
         COMMENT ON VIEW shared.task_visible_topic IS 'zz'`,
        /view public\.task_visible_topic \| FAIL/,
      ],
      [
        "sequence",
        `ALTER SEQUENCE shared.calendar_invalidation_revision_seq INCREMENT 5;
         COMMENT ON SEQUENCE shared.calendar_invalidation_revision_seq IS 'zz';
         SELECT setval('shared.calendar_invalidation_revision_seq', 4242)`,
        /Sequence state "public"\."calendar_invalidation_revision_seq" \| FAIL/,
        { differs: ["sequences"] },
      ],
      [
        // The record cannot tell that a sequence lost its table, so it is
        // moved back by itself.
        "sequence_unowned",
        "ALTER SEQUENCE shared.table_change_sequence_seq OWNED BY NONE",
        /sequence public\.table_change_sequence_seq \| FAIL/,
      ],
      [
        "enum",
        `ALTER TYPE mainnet."JobType" ADD VALUE 'zz';
         COMMENT ON TYPE mainnet."JobType" IS 'zz'`,
        /enum public\.JobType \| FAIL/,
      ],
      [
        // The label goes back as it is now, and a row that holds it prints
        // differently: the check cannot call those rows equal.
        "enum_label",
        "ALTER TYPE mainnet.\"JobType\" RENAME VALUE 'FREE' TO 'zz_free'",
        /Rows before COMMIT "public"\."Job" \| FAIL/,
        { wayBack: "FAIL", differs: ["tables"] },
      ],
      [
        "function",
        `SET check_function_bodies = off;
         DO $$ BEGIN EXECUTE regexp_replace(pg_get_functiondef('mainnet.history_job_amount(text)'::regprocedure),
           'AS \\$function\\$.*$', 'AS $function$ zz $function$'); END $$;
         COMMENT ON FUNCTION mainnet.history_job_amount(text) IS 'zz'`,
        /function public\.history_job_amount\(text\) \| FAIL/,
      ],
      [
        "extension_comment",
        "COMMENT ON EXTENSION unaccent IS 'zz'",
        /extension public\.unaccent \| FAIL/,
        { superuser: true },
      ],
      [
        "extension_dropped",
        "DROP EXTENSION unaccent",
        /extension public\.unaccent \| FAIL/,
        { superuser: true },
      ],
      [
        // Fixture a's change after COMMIT: the moved indexes and columns name
        // the members, the record does not.
        "extension_members",
        `ALTER OPERATOR CLASS public.gin_trgm_ops USING gin RENAME TO zz_ops;
         ALTER TYPE public.vector RENAME TO zz_vector`,
        /index public\.contact_search\.contact_search_document_trgm_idx \| FAIL/,
        { superuser: true },
      ],
      [
        // Attached as a partition, a moved table still goes back by itself.
        "partition",
        `CREATE TABLE public.zz_parent (LIKE mainnet.task_event_charge) PARTITION BY LIST ("taskEventId");
         ALTER TABLE public.zz_parent ATTACH PARTITION mainnet.task_event_charge DEFAULT`,
        /partitioned table public\.zz_parent \| FAIL/,
      ],
      [
        // The verdict is about the rows of the locked table itself: a child
        // another session hung under it is a new table in public.
        "inheritance_child",
        `CREATE TABLE public.zz_child () INHERITS (mainnet."Job");
         INSERT INTO public.zz_child SELECT * FROM ONLY mainnet."Job"`,
        /table public\.zz_child \| FAIL/,
        { differs: ["tables"] },
      ],
      [
        "public_acl",
        "GRANT CREATE ON SCHEMA public TO PUBLIC; ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO PUBLIC",
        /schema public \| FAIL/,
      ],
      [
        // Read after COMMIT, so it is drift: nothing there fails the way back.
        "schema",
        "CREATE SCHEMA zz",
        /Schemas are the baseline's \| FAIL \| Expected public\. Found public, zz\./,
      ],
    ];
    it.each(carried)(
      "carries %s back and lists it",
      async (name, sql, listed, options = {}) => {
        const { database, source } = await moved(name);
        await within(database, (db) => db.query(sql), options.superuser);
        const expected = await record(database);
        expect(await execute("rollback", database)).toBe(1);
        const text = await report(database);
        expect(text).toContain(`## Way back: ${options.wayBack ?? "PASS"}`);
        expect(text).toMatch(listed);
        expect(
          (await within(database, userSchemas)).filter((name) =>
            split.includes(name),
          ),
        ).toEqual(["public"]);
        // Nothing but the other session's own change differs from the
        // read before the move, and the reversal itself changed no value.
        const after = await record(database);
        expect(after).toEqual(expected);
        for (const part of ["tables", "sequences", "balances"] as const)
          if (!options.differs?.includes(part))
            expect(after[part]).toEqual(source[part]);
      },
    );

    it("drops an index and a comment on an empty Preprod table with it", async () => {
      const { database, source } = await moved("preprod_index");
      await within(database, (db) =>
        db.query(
          `CREATE INDEX zz_idx ON preprod."Job"(id); COMMENT ON TABLE preprod."Job" IS 'zz'`,
        ),
      );
      expect(await execute("rollback", database)).toBe(0);
      expect(await within(database, userSchemas)).toEqual(["public"]);
      expect(await record(database)).toEqual(source);
    });

    it("returns after an extension's members were renamed during the move (fixture a)", async () => {
      const database = await copy("members");
      const source = await record(database);
      const { runMove } = before(
        "Assert placement and gates before commit",
        () =>
          within(
            database,
            (db) =>
              db.query(`ALTER OPERATOR CLASS public.gin_trgm_ops USING gin RENAME TO zz_ops;
                ALTER TYPE public.vector RENAME TO zz_vector`),
            true,
          ),
      );
      // The move commits; its own check sees the moved definitions differ.
      expect(await execute("run", database, runMove)).toBe(1);
      expect(await report(database, "report.md")).toMatch(
        /index shared\.contact_search\.contact_search_document_trgm_idx \| FAIL/,
      );
      expect(await within(database, userSchemas)).toEqual(split);
      expect(await execute("rollback", database)).toBe(1);
      const text = await report(database);
      expect(text).toContain("## Way back: PASS");
      expect(text).toMatch(
        /index public\.contact_search\.contact_search_document_trgm_idx \| FAIL/,
      );
      expect(text).toMatch(/column public\.contact_search\.embedding \| FAIL/);
      expect(await within(database, userSchemas)).toEqual(["public"]);
      // Rows print the renamed type: only OIDs, file nodes and counts compare.
      const after = await record(database);
      const fixed = ({ name, oid, file, rows }: Record<string, string>) => [
        name,
        oid,
        file,
        rows.split(":")[0],
      ];
      expect(after.tables.map(fixed)).toEqual(source.tables.map(fixed));
      expect(after.balances).toEqual(source.balances);
    });

    // After the identity check, where no lock of the reversal stops it.
    it.each([
      [
        "a table is created in public (fixture d)",
        "CREATE TABLE public.zz (id integer)",
        /table public\.zz \| FAIL \| Unexpected catalog object/,
      ],
      [
        "a label is added to a moved enum",
        "ALTER TYPE mainnet.\"JobType\" ADD VALUE 'zz'",
        /enum public\.JobType \| FAIL/,
      ],
    ])("returns while %s during the reversal", async (name, sql, listed) => {
      const { database, source } = await moved(`during_${name.length}`);
      const { runMove } = before("Remove empty Preprod", () =>
        within(database, (db) => db.query(sql)),
      );
      expect(await execute("rollback", database, runMove)).toBe(1);
      const text = await report(database);
      expect(text).toContain("## Way back: PASS");
      expect(text).toMatch(listed);
      expect(await within(database, userSchemas)).toEqual(["public"]);
      const after = await record(database);
      expect(after.tables.filter(({ name }) => name !== "zz")).toEqual(
        source.tables,
      );
      expect(after.balances).toEqual(source.balances);
    });

    // Something the mover moved or created is not what it recorded, or cannot
    // go back. The reversal refuses, names it and changes nothing.
    const refused: [name: string, sql: string, named: RegExp][] = [
      [
        "table_renamed",
        'ALTER TABLE mainnet."Job" RENAME TO "Job_zz"',
        /recorded mainnet\."Job" is now table mainnet\."Job_zz"/,
      ],
      [
        "table_elsewhere",
        'CREATE SCHEMA zz; ALTER TABLE mainnet."jobEvent" SET SCHEMA zz',
        /recorded mainnet\."jobEvent" is missing/,
      ],
      [
        "table_replaced",
        `BEGIN; CREATE TABLE mainnet.zz_new (LIKE mainnet.task_event_charge INCLUDING ALL);
         DROP TABLE mainnet.task_event_charge CASCADE;
         ALTER TABLE mainnet.zz_new RENAME TO task_event_charge; COMMIT`,
        /recorded mainnet\.task_event_charge is missing.*table mainnet\.task_event_charge is not in the move record/,
      ],
      [
        "view_renamed",
        "ALTER VIEW shared.task_visible_topic RENAME TO zz_view",
        /recorded shared\.task_visible_topic is now view shared\.zz_view/,
      ],
      [
        "sequence_renamed",
        "ALTER SEQUENCE shared.calendar_invalidation_revision_seq RENAME TO zz_seq",
        /recorded shared\.calendar_invalidation_revision_seq is now sequence shared\.zz_seq/,
      ],
      [
        "enum_renamed",
        'ALTER TYPE mainnet."JobType" RENAME TO zz_type',
        /recorded mainnet\."JobType" is now type mainnet\.zz_type/,
      ],
      [
        "function_renamed",
        "ALTER FUNCTION mainnet.history_job_amount(text) RENAME TO zz_function",
        /recorded mainnet\.history_job_amount is now function mainnet\.zz_function\(text\)/,
      ],
      [
        "function_dropped",
        "DROP FUNCTION mainnet.history_job_amount(text) CASCADE",
        /recorded mainnet\.history_job_amount is missing/,
      ],
      [
        "function_elsewhere",
        "ALTER FUNCTION mainnet.history_job_amount(text) SET SCHEMA public",
        /recorded mainnet\.history_job_amount is missing/,
      ],
      [
        "preprod_row",
        'INSERT INTO preprod."AgentPricing"(id, "updatedAt", "pricingType") VALUES (\'zz\', now(), \'FREE\')',
        /Rollback requires empty preprod\."AgentPricing"/,
      ],
      [
        "preprod_renamed",
        'ALTER TABLE preprod."Job" RENAME TO "Job_zz"',
        /recorded preprod\."Job" is now table preprod\."Job_zz"/,
      ],
      [
        "mainnet_table",
        "CREATE TABLE mainnet.zz (id integer)",
        /table mainnet\.zz is not in the move record/,
      ],
      [
        "preprod_table",
        "CREATE TABLE preprod.zz (id integer)",
        /table preprod\.zz is not in the move record/,
      ],
      [
        "shared_function",
        "CREATE FUNCTION shared.zz() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
        /function shared\.zz\(\) is not in the move record/,
      ],
      [
        "table_other_split_schema",
        'ALTER TABLE mainnet."jobEvent" SET SCHEMA shared',
        /recorded mainnet\."jobEvent" is now table shared\."jobEvent"/,
      ],
      [
        "marker",
        "COMMENT ON SCHEMA mainnet IS 'zz'",
        /Move marker differs from this run/,
      ],
      [
        // Still this run's marker by its form, with one name edited.
        "marker_edited",
        `DO $$ BEGIN EXECUTE format('COMMENT ON SCHEMA mainnet IS %L',
           replace(obj_description('mainnet'::regnamespace), 'jobEvent', 'jobEvenz')); END $$`,
        /Move marker differs from this run/,
      ],
      [
        "public_name_taken",
        'CREATE TABLE public."Job" (id integer)',
        /Move table mainnet\."Job" back: operation failed/,
      ],
      [
        "preprod_dependent",
        'CREATE VIEW public.zz AS SELECT id FROM preprod."Job"',
        /Drop table preprod\."Job": operation failed/,
      ],
    ];
    it.each(refused)(
      "refuses the reversal and changes nothing: %s",
      async (name, sql, named) => {
        const { database } = await moved(name);
        await within(database, (db) => db.query(sql));
        const data = await record(database);
        const objects = await layout(database);
        expect(await execute("rollback", database)).toBe(1);
        const text = await report(database);
        expect(text).toContain("## Way back: FAIL");
        expect(text).toMatch(named);
        expect(await layout(database)).toEqual(objects);
        expect(await record(database)).toEqual(data);
      },
    );

    it("refuses a reversal asked for with another run's baseline", async () => {
      const { database } = await moved("other_run");
      const baseline = join(output, database, "baseline.json");
      const other = JSON.parse(await readFile(baseline, "utf8"));
      await writeFile(
        baseline,
        JSON.stringify({ ...other, runId: randomUUID() }),
      );
      const objects = await layout(database);
      expect(await execute("rollback", database)).toBe(1);
      expect(await report(database)).toContain(
        "Move marker differs from this run",
      );
      expect(await layout(database)).toEqual(objects);
    });

    it("rolls everything back when a moved function is renamed after the identity check", async () => {
      const { database } = await moved("late_rename");
      const data = await record(database);
      const objects = await layout(database);
      const { runMove } = before("Remove empty Preprod", () =>
        within(database, (db) =>
          db.query(
            "ALTER FUNCTION mainnet.history_job_amount(text) RENAME TO zz_function",
          ),
        ),
      );
      expect(await execute("rollback", database, runMove)).toBe(1);
      expect(await report(database)).toMatch(
        /Move function mainnet\.history_job_amount\(text\) back: operation failed/,
      );
      expect(await within(database, userSchemas)).toEqual(split);
      expect(await record(database)).toEqual(data);
      // Only the other session's rename differs.
      await within(database, (db) =>
        db.query(
          "ALTER FUNCTION mainnet.zz_function(text) RENAME TO history_job_amount",
        ),
      );
      expect(await layout(database)).toEqual(objects);
    });

    // The reversal's data locks. A statement of another session that started
    // after them waits for the reversal's COMMIT, so the rows the reversal
    // read are the rows it commits. The session may stay connected: nothing
    // after COMMIT decides the way back.
    const waiting: [name: string, sql: string][] = [
      ["moved_table", "UPDATE mainnet.\"Job\" SET name = 'zz'"],
      [
        "preprod_table",
        'INSERT INTO preprod."AgentPricing"(id, "updatedAt", "pricingType") VALUES (\'zz\', now(), \'FREE\')',
      ],
      // Not a read: a read of the view waits for its tables' locks anyway.
      ["view", "COMMENT ON VIEW shared.task_visible_topic IS 'zz'"],
      [
        "sequence",
        "SELECT nextval('shared.calendar_invalidation_revision_seq')",
      ],
      ["owned_sequence", "SELECT nextval('shared.table_change_sequence_seq')"],
      ["ledger", "UPDATE public._prisma_migrations SET logs = 'zz'"],
    ];
    it.each(waiting)(
      "makes a statement on a locked %s wait for the reversal",
      async (name, sql) => {
        const { database, source } = await moved(`wait_${name}`);
        const other = await session(database);
        let statement: Awaited<ReturnType<typeof queued>> | undefined;
        const { runMove, calls } = before(
          "Check recorded identity",
          async () => {
            statement = await queued(other, sql);
          },
        );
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

    it.each(["shared", "mainnet", "preprod"])(
      "makes a rename of schema %s wait for the reversal",
      async (schema) => {
        const { database, source } = await moved(`rename_${schema}`);
        const other = await session(database);
        let statement: Awaited<ReturnType<typeof queued>> | undefined;
        const { runMove } = before("Check recorded identity", async () => {
          statement = await queued(
            other,
            `ALTER SCHEMA ${schema} RENAME TO zz`,
          );
        });
        await execute("rollback", database, runMove);
        expect(statement?.waited).toBe(true);
        await statement?.done;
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
        // Without a lock this write lands after the rows were read.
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

    // The property: every run of the way back ends in exactly one of
    // (A) committed, with a true row verdict for every recorded table, or
    // (B) rolled back, nothing changed, with the object that caused it named.
    // Before every stage of the reversal (the stages are read from a run of
    // it, not listed here) another session creates relations in the three
    // schemas, or removes read access on a moved or a Preprod table. The
    // outcome is read from the database and the report's verdict rows.
    const injections: [
      name: string,
      statements: [sql: string, named: string][],
    ][] = [
      [
        "relations",
        ["shared", "mainnet", "preprod"].map((schema) => [
          `CREATE TABLE ${schema}.zz_late (id integer)`,
          `${schema}.zz_late`,
        ]),
      ],
      ...(["mainnet", "preprod"] as const).flatMap(
        (schema): typeof injections => {
          const table = `${schema}.${schema === "mainnet" ? '"Job"' : '"AgentPricing"'}`;
          return [
            [
              `revoke_${schema}`,
              [[`REVOKE SELECT ON ${table} FROM ${quote(owner)}`, table]],
            ],
            [
              `force_${schema}`,
              [
                [
                  `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY`,
                  table,
                ],
                [
                  `CREATE POLICY zz ON ${table} FOR SELECT USING (false)`,
                  table,
                ],
              ],
            ],
          ];
        },
      ),
    ];
    // Slowest injection in a full run of the file with two workers: 18 s on
    // PostgreSQL 17, 15.5 s on 18 (one move and one reversal per stage, at a
    // machine load of 15). The limit is five times that.
    it.each(injections)(
      "ends every reversal in one of two outcomes: %s before each stage",
      async (injection, statements) => {
        const clean = await moved(`${injection}_stages`);
        const discovery = hooked({});
        await execute("rollback", clean.database, discovery.runMove);
        expect(discovery.calls.stages.length).toBeGreaterThan(3);
        const violations: string[] = [];
        for (const [index, stage] of discovery.calls.stages.entries()) {
          const cell = `${injection} before ${stage}`;
          const { database, source } = await moved(`${injection}_${index}`);
          const objects = await layout(database);
          const {
            rows: [targets],
          } = await within(database, (db) =>
            db.query<{ moved: string; preprod: string }>(
              `SELECT 'mainnet."Job"'::regclass::oid::text AS moved,
                 'preprod."AgentPricing"'::regclass::oid::text AS preprod`,
            ),
          );
          // One session per statement: a statement that waits must not hold
          // back the next one.
          const ran: Awaited<ReturnType<typeof queued>>[] = [];
          const { runMove } = before(stage, async () => {
            for (const [sql] of statements)
              ran.push(await queued(await session(database), sql));
          });
          const exit = await execute("rollback", database, runMove);
          for (const { done } of ran) await done;
          for (const db of sessions) await close(db);
          const text = await report(database);
          const wayBack = text.slice(
            text.indexOf("## Way back"),
            text.indexOf("## Drift"),
          );
          // The injection is undone, so that the owner can read the result.
          await within(
            database,
            async (db) => {
              for (const oid of Object.values(targets)) {
                const {
                  rows: [live],
                } = await db.query<{ name: string }>(
                  "SELECT oid::regclass::text AS name FROM pg_catalog.pg_class WHERE oid = $1",
                  [oid],
                );
                if (live)
                  await db.query(`GRANT SELECT ON ${live.name} TO ${quote(owner)};
                    ALTER TABLE ${live.name} DISABLE ROW LEVEL SECURITY, NO FORCE ROW LEVEL SECURITY;
                    DROP POLICY IF EXISTS zz ON ${live.name}`);
              }
              await db.query(
                "DROP TABLE IF EXISTS shared.zz_late, mainnet.zz_late, preprod.zz_late",
              );
            },
            true,
          );
          const schemas = await within(database, userSchemas);
          const after = await record(database);
          if (JSON.stringify(schemas) === JSON.stringify(["public"])) {
            const verdicts = source.tables
              .filter(({ name }) => name !== "_prisma_migrations")
              .map((table) => {
                const live = after.tables.find(
                  ({ name }) => name === table.name,
                );
                const equal = JSON.stringify(live) === JSON.stringify(table);
                const said = new RegExp(
                  `"public"\\."${table.name}" \\| (PASS|FAIL)`,
                ).exec(wayBack)?.[1];
                if (said !== (equal ? "PASS" : "FAIL"))
                  violations.push(
                    `${cell}: committed; ${table.name} is ${equal ? "equal" : "different"}, the verdict says ${said}`,
                  );
                return equal;
              });
            if (
              wayBack.startsWith("## Way back: PASS") !==
              verdicts.every(Boolean)
            )
              violations.push(
                `${cell}: committed; the heading is not the verdicts'`,
              );
          } else if (JSON.stringify(schemas) === JSON.stringify(split)) {
            if (
              exit !== 1 ||
              !wayBack.startsWith("## Way back: FAIL") ||
              JSON.stringify(await layout(database)) !==
                JSON.stringify(objects) ||
              JSON.stringify(after) !== JSON.stringify(source)
            )
              violations.push(`${cell}: rolled back, but something changed`);
            const landed = statements.filter((_, at) => !ran[at]?.waited);
            if (
              !landed.length ||
              landed.some(([, named]) => !wayBack.includes(named))
            )
              violations.push(
                `${cell}: rolled back without naming ${landed.map(([, named]) => named).join(", ") || "an object"}`,
              );
          } else violations.push(`${cell}: schemas ${schemas.join(", ")}`);
        }
        expect(violations).toEqual([]);
      },
      90_000,
    );
  },
);
