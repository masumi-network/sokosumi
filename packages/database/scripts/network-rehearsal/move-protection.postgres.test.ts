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
import placementJson from "../../prisma/network-tables.json" with {
  type: "json",
};
import {
  CATALOG_SQL,
  type CatalogBaseKind,
  type CatalogObject,
  catalogKindHolders,
  compareInventory,
  linkTables,
  objectName,
  publicCatalog,
  quote,
  RehearsalError,
  readCatalog,
  readSplitCatalog,
  userSchemas,
} from "./catalog.js";
import {
  type BoundLink,
  bindLinkRelations,
  enforced,
  layouts,
  ledger,
  linkNetworkCheckGate,
  linkParents,
  sequenceChecksum,
  summarizeTable,
  validatedKeysGate,
} from "./checks.js";
import { crossingKeys, matchesMoveMarker, move, recordTiming } from "./move.js";
import {
  catalogRowHolder,
  inventory,
  lockRelations,
  lockSchemas,
  type Namespaces,
  protect,
} from "./placement.js";
import { guardedUrl, type Move, rehearse } from "./runner.js";

const host = "localhost";
const databaseUrl = process.env.NETWORK_REHEARSAL_TEST_DATABASE_URL;
// Measured locally at load 6: the slowest case 3.7 s, the setup hook 3.5 s.
// The limits leave room for CI's slower runner.
const timeout = 30_000;
const hookTimeout = 120_000;

describe.skipIf(!databaseUrl)(
  "protected mover and link checks",
  { timeout },
  () => {
    const prefix = `move_prot_${randomBytes(5).toString("hex")}`;
    const template = `${prefix}_seed`;
    const movedTemplate = `${prefix}_moved`;
    const grantee = `${prefix}_grantee`;
    const databases = new Set<string>();
    const roles = new Set<string>();
    let base: URL;
    let admin: Client;
    let output: string;
    let expectedCrossingKeys: (readonly [string, string[], string])[];
    let movedBinding: {
      namespaces: Namespaces;
      links: Record<(typeof linkTables)[number], BoundLink>;
    };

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
      db.on("error", () => {});
      await db.connect();
      try {
        return await run(db);
      } finally {
        await db.end();
      }
    }

    async function copy(database?: string, source = template) {
      const target = database ?? `${prefix}_${randomBytes(4).toString("hex")}`;
      await admin.query(
        `CREATE DATABASE ${quote(target)} TEMPLATE ${quote(source)}`,
      );
      databases.add(target);
      return target;
    }

    async function dropDatabases(names: Iterable<string>) {
      for (const database of names) {
        await admin.query(
          `DROP DATABASE IF EXISTS ${quote(database)} WITH (FORCE)`,
        );
        databases.delete(database);
      }
    }

    beforeAll(async () => {
      const port = new URL(databaseUrl!).port || "5432";
      base = new URL(
        guardedUrl(databaseUrl, [`${host}:${port}`, `127.0.0.1:${port}`]),
      );
      output = await mkdtemp(join(tmpdir(), "move-protection-"));
      admin = new Client(url("postgres"));
      await admin.connect();
      await admin.query(`CREATE ROLE ${quote(grantee)}`);
      roles.add(grantee);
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

      await copy(movedTemplate, template);
      await withDatabase(movedTemplate, async (db) => {
        await db.query("SET search_path = pg_catalog");
        await move(
          db,
          recordTiming([]),
          "move",
          () => {},
          randomUUID(),
          expectedCrossingKeys,
        );
        await db.query("BEGIN; SET LOCAL row_security = off");
        const split = await protect(db, "split");
        movedBinding = {
          namespaces: split.namespaces,
          links: {
            task_event_charge: bindLinkRelations(
              split.relations,
              "task_event_charge",
            ),
            soko_bot_delegation_job: bindLinkRelations(
              split.relations,
              "soko_bot_delegation_job",
            ),
          },
        };
        await db.query("ROLLBACK");
      });
    }, hookTimeout);

    afterEach(() =>
      dropDatabases(
        [...databases].filter((db) => db !== template && db !== movedTemplate),
      ),
    );

    afterAll(async () => {
      if (!admin) return;
      try {
        await dropDatabases(databases);
        for (const role of roles) {
          await admin.query(`DROP ROLE IF EXISTS ${quote(role)}`);
        }
      } finally {
        await admin.end();
        if (output) await rm(output, { force: true, recursive: true });
      }
    }, hookTimeout);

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

    it("derives the layout schema set once, witnesses sequence pins, and aborts on a missing schema", async () => {
      await withDatabase(template, async (db) => {
        const asOf = new Date();
        const before = await publicState(db, asOf);
        await db.query("BEGIN; SET LOCAL row_security = off");
        const pub = await protect(db, "public");
        expect(Object.keys(pub.namespaces)).toEqual(["public"]);
        expect([...new Set(pub.catalog.map((row) => row.schema))]).toEqual([
          "public",
        ]);
        const sequences = pub.relations.filter(
          ({ kind }) => kind === "sequence",
        );
        expect(sequences.map(({ name }) => name).sort()).toEqual(
          [...placementJson.sharedSqlOnly].sort(),
        );
        const { rows: locks } = await db.query<{ oid: string }>(
          `SELECT l.relation::text AS oid FROM pg_catalog.pg_locks l
           WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted
             AND l.locktype = 'relation' AND l.mode = 'AccessExclusiveLock'
             AND l.relation = ANY($1::oid[])`,
          [sequences.map(({ oid }) => oid)],
        );
        expect(locks.map(({ oid }) => oid).sort()).toEqual(
          sequences.map(({ oid }) => oid).sort(),
        );
        await db.query("ROLLBACK");

        await db.query("BEGIN; SET LOCAL row_security = off");
        await expect(protect(db, "split")).rejects.toThrow(
          "Schema shared cannot be bound",
        );
        await expect(db.query("SELECT 1")).rejects.toThrow();
        await db.query("ROLLBACK");
        expect(await publicState(db, asOf)).toEqual(before);
      });
      expect(() => bindLinkRelations([], "task_event_charge")).toThrow(
        "Missing locked relation mainnet.task_event_charge.",
      );
      await withDatabase(movedTemplate, async (db) => {
        await db.query("BEGIN; SET LOCAL row_security = off");
        try {
          const split = await protect(db, "split");
          await expect(
            protect(db, "split", {
              namespaces: split.namespaces,
              relations: split.relations.slice(1),
            }),
          ).rejects.toThrow(
            "Expected placement relations do not match the layout.",
          );
          await expect(
            protect(db, "split", {
              namespaces: split.namespaces,
              relations: [
                { ...split.relations[0], kind: "sequence" },
                ...split.relations.slice(1),
              ],
            }),
          ).rejects.toThrow(
            "Expected placement relations do not match the layout.",
          );
        } finally {
          await db.query("ROLLBACK");
        }
      });
    });

    it("holds or classifies every catalog row emitted by readCatalog across protect and move", async () => {
      // Runtime proof that every single-quoted kind emitted by CATALOG_SQL is in catalogKindHolders.
      const beforeUnsupported = CATALOG_SQL.split(
        "'unsupported ' || item.kind",
      )[0];
      const sqlKinds = new Set<string>();
      for (const m of beforeUnsupported.matchAll(
        /(?:SELECT\s+'([^']+)'|THEN\s+'([^']+)'|ELSE\s+'([^']+)')/g,
      )) {
        const k = m[1] ?? m[2] ?? m[3];
        if (
          (k &&
            ![
              "NO ACTION",
              "RESTRICT",
              "CASCADE",
              "SET NULL",
              "SET DEFAULT",
              "global",
              "schema",
            ].includes(k)) ||
          k === "schema"
        ) {
          sqlKinds.add(k);
        }
      }
      expect([...sqlKinds].sort()).toEqual(
        Object.keys(catalogKindHolders).sort(),
      );

      expect(() =>
        catalogRowHolder({
          kind: "unknown_kind" as never,
          schema: "public",
          table: "",
          name: "x",
          definition: null,
          details: {},
        }),
      ).toThrow("Catalog kind unknown_kind has no declared holder.");

      for (const kind of [
        "domain",
        "composite type",
        "range type",
        "type",
        "procedure",
        "aggregate",
        "routine",
        "extended statistics",
      ] as const) {
        expect(
          catalogRowHolder({
            kind: `unsupported ${kind}`,
            schema: "public",
            table: "",
            name: "x",
            definition: null,
            details: {},
          }).category,
        ).toBe("refused");
      }
      for (const kind of (
        Object.keys(catalogKindHolders) as CatalogBaseKind[]
      ).filter((k) => catalogKindHolders[k][0] === "refused")) {
        expect(
          catalogRowHolder({
            kind,
            schema: "public",
            table: "",
            name: "x",
            definition: null,
            details: {},
          }).category,
        ).toBe("refused");
      }

      async function verifyHeldRows(
        db: Client,
        other: Client,
        rows: CatalogObject[],
        uncommittedMove: boolean,
      ) {
        const {
          rows: [held],
        } = await db.query<{
          relations: string[];
          enums: string[];
          functions: string[];
          namespaces: string[];
          extensions: string[];
        }>(`
          SELECT
            coalesce((SELECT array_agg(n.nspname || '.' || c.relname)
              FROM pg_catalog.pg_locks l
              JOIN pg_catalog.pg_class c ON c.oid = l.relation
              JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
              WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted
                AND l.locktype = 'relation' AND l.mode = 'AccessExclusiveLock'
                AND l.database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())), '{}') AS relations,
            coalesce((SELECT array_agg(n.nspname || '.' || t.typname)
              FROM pg_catalog.pg_locks l
              JOIN pg_catalog.pg_type t ON t.oid = l.objid
              JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
              WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted
                AND l.locktype = 'object' AND l.classid = 'pg_catalog.pg_type'::regclass
                AND l.mode IN ('ExclusiveLock', 'AccessExclusiveLock')), '{}') AS enums,
            coalesce((SELECT array_agg(n.nspname || '.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')')
              FROM pg_catalog.pg_locks l
              JOIN pg_catalog.pg_proc p ON p.oid = l.objid
              JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
              WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted
                AND l.locktype = 'object' AND l.classid = 'pg_catalog.pg_proc'::regclass
                AND l.mode = 'AccessExclusiveLock'), '{}') AS functions,
            coalesce((SELECT array_agg(n.nspname::text)
              FROM pg_catalog.pg_locks l
              JOIN pg_catalog.pg_namespace n ON n.oid = l.objid
              WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted
                AND l.locktype = 'object' AND l.classid = 'pg_catalog.pg_namespace'::regclass
                AND l.mode = 'AccessShareLock'), '{}') AS namespaces,
            coalesce((SELECT array_agg(e.extname::text)
              FROM pg_catalog.pg_locks l
              JOIN pg_catalog.pg_extension e ON e.oid = l.objid
              WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted
                AND l.locktype = 'object' AND l.classid = 'pg_catalog.pg_extension'::regclass
                AND l.mode = 'AccessShareLock'), '{}') AS extensions
        `);
        const relSet = new Set(held.relations);
        const enumSet = new Set(held.enums);
        const fnSet = new Set(held.functions);
        const nsSet = new Set(held.namespaces);
        const extSet = new Set(held.extensions);

        const createdSchemas = new Set<string>();
        const unheld: string[] = [];
        for (const row of rows) {
          const holder = catalogRowHolder(row, uncommittedMove);
          if (holder.category === "refused") {
            unheld.push(
              `${row.kind} ${objectName(row)}: unexpected refused kind`,
            );
          } else if (holder.category === "locked") {
            const key = `${holder.schema}.${holder.name}`;
            const ok =
              holder.targetClass === "relation"
                ? relSet.has(key)
                : holder.targetClass === "enum"
                  ? enumSet.has(key)
                  : fnSet.has(key);
            if (!ok) {
              unheld.push(
                `${row.kind} ${objectName(row)}: missing ${holder.lock}`,
              );
            }
          } else if (holder.category === "created") {
            createdSchemas.add(holder.schema);
          } else {
            if (!holder.reason || !holder.refusalSite) {
              unheld.push(
                `${row.kind} ${objectName(row)}: missing class2 reason or refusalSite`,
              );
            }
            if (
              holder.pinLock === "object:AccessShareLock(pg_namespace)" &&
              !nsSet.has(holder.name)
            ) {
              unheld.push(
                `${row.kind} ${objectName(row)}: missing ${holder.pinLock}`,
              );
            }
            if (
              holder.pinLock === "object:AccessShareLock(pg_extension)" &&
              !extSet.has(holder.name)
            ) {
              unheld.push(
                `${row.kind} ${objectName(row)}: missing ${holder.pinLock}`,
              );
            }
          }
        }
        if (createdSchemas.size) {
          const { rows: visible } = await other.query<{ name: string }>(
            "SELECT nspname AS name FROM pg_catalog.pg_namespace WHERE nspname = ANY($1::text[])",
            [[...createdSchemas]],
          );
          for (const { name } of visible) {
            unheld.push(
              `created schema ${name}: visible to another session before COMMIT`,
            );
          }
        }
        return unheld;
      }

      const database = await copy();
      await withDatabase(database, async (db) => {
        // Populate default privileges and role search_path so every live catalog kind appears.
        await db.query(`
          ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${quote(grantee)};
          ALTER ROLE ${quote(grantee)} IN DATABASE ${quote(database)} SET search_path = public
        `);
        await withDatabase(database, async (other) => {
          await db.query("BEGIN; SET LOCAL row_security = off");
          const pub = await protect(db, "public");
          const pubUnheld = await verifyHeldRows(db, other, pub.catalog, false);
          await db.query("ROLLBACK");

          // Restore clean default privileges before running move() (which requires clean clone ACLs).
          await db.query(`
            ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM ${quote(grantee)}
          `);

          let markerUnheld: string[] = [];
          await db.query("SET search_path = pg_catalog");
          await move(
            db,
            async (stage, run) => {
              if (stage === "Record rehearsal move marker") {
                const splitRows = await readSplitCatalog(db);
                markerUnheld = await verifyHeldRows(db, other, splitRows, true);
              }
              return run();
            },
            "dry-run",
            () => {},
            randomUUID(),
            expectedCrossingKeys,
          );

          expect({ pubUnheld, markerUnheld }).toEqual({
            pubUnheld: [],
            markerUnheld: [],
          });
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
      expect(await state("SELECT 1 AS conname")).toEqual([true]);
      expect(
        await state(
          "SELECT * FROM (VALUES (true), (false), (NULL::boolean)) v(conenforced)",
        ),
      ).toEqual([true, false, false]);
      expect(
        await state(
          "SELECT * FROM (VALUES ('true'::text), ('false'::text), ('other'::text)) v(conenforced)",
        ),
      ).toEqual([false, false, false]);
    });

    describe.each(linkTables)(
      "Both link CHECKs accept precisely one own tag: %s",
      (link) => {
        const parent = `shared.${quote(linkParents[link].table)}`;
        const parentKey = (network: string) =>
          `conrelid = '${network}.${link}'::regclass AND confrelid = '${parent}'::regclass`;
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

        it.for([
          ["each accepts its own tag only", "", [0, 0, 0, 0, 0]],
          [
            "swapped Network tags",
            `${replace("mainnet", "network = 'preprod'")}; ${replace("preprod", "network = 'mainnet'")}`,
            [0, 2, 0, 0, 0],
          ],
          [
            "a missing table",
            `DROP TABLE preprod.${link} CASCADE`,
            [1, 0, 0, 0, 0],
          ],
          [
            "a view under the table's name",
            `ALTER TABLE preprod.${link} RENAME TO real;
             CREATE VIEW preprod.${link} AS SELECT * FROM preprod.real`,
            [1, 0, 0, 0, 0],
          ],
          [
            "an absent CHECK",
            `ALTER TABLE mainnet.${link} DROP CONSTRAINT ${check}`,
            [0, 1, 1, 0, 0],
          ],
          ["an extra CHECK", extra, [0, 1, 1, 0, 0]],
          [
            "a CHECK that is NOT VALID",
            `${replace("preprod", "network = 'preprod'")} NOT VALID`,
            [0, 1, 1, 0, 0],
          ],
          [
            "a CHECK that is NOT ENFORCED",
            `${replace("preprod", "network = 'preprod'")} NOT ENFORCED`,
            [0, 1, 1, 0, 0],
          ],
          [
            "a validated CHECK the catalog marks NOT ENFORCED",
            `UPDATE pg_catalog.pg_constraint SET conenforced = false
               WHERE conrelid = 'preprod.${link}'::regclass AND contype = 'c'`,
            [0, 1, 1, 0, 0],
          ],
          [
            "two CHECKs that accept no tag",
            `${replace("mainnet", "network = 'none'")}; ${replace("preprod", "network = 'none'")}`,
            [0, 2, 0, 0, 0],
          ],
          [
            "a tag both accept",
            replace("preprod", "network IN ('mainnet', 'preprod')"),
            [0, 1, 0, 0, 0],
          ],
          [
            "a wider CHECK",
            replace("mainnet", "network <> 'preprod'"),
            [0, 1, 0, 0, 0],
          ],
          [
            "a built-in call beside the canonical comparison",
            replace(
              "mainnet",
              "network = 'mainnet' AND nextval(('shared.' || 'calendar_invalidation_revision_seq')::regclass) > 0",
            ),
            [0, 1, 0, 0, 0],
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
            [1, 0, 0, 0, 0],
          ],
          [
            "another table under the shared parent's name",
            `ALTER TABLE ${parent} RENAME TO genuine;
             CREATE TABLE ${parent} (LIKE shared.genuine INCLUDING ALL)`,
            [1, 0, 0, 0, 0],
          ],
          ["no key to the shared parent", rekey(""), [0, 0, 0, 0, 1]],
          [
            "a key from another column of the link table",
            `ALTER TABLE preprod.${link} ADD COLUMN spare ${spare};
             ${rekey(`(spare, network) REFERENCES ${parent} (id, network)`)}`,
            [0, 0, 0, 0, 1],
          ],
          [
            "a key to another column of the shared parent",
            `ALTER TABLE ${parent} ADD COLUMN spare ${spare}, ADD UNIQUE (spare, network);
             ${rekey(`(${own}, network) REFERENCES ${parent} (spare, network)`)}`,
            [0, 0, 0, 0, 1],
          ],
          [
            "a key to the shared parent with swapped column order",
            `ALTER TABLE ${parent} ADD UNIQUE (network, id);
             ${rekey(`(network, ${own}) REFERENCES ${parent} (network, id)`)}`,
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
          ["a changed operator", ownOperator, [0, 1, 0, 1, 0]],
          [
            "a changed operator the caller's search path prints as built-in",
            `${ownOperator}; ${replace("preprod", "network OPERATOR(shared.=) 'preprod'")};
             SET LOCAL search_path = shared, pg_catalog`,
            [0, 2, 0, 2, 0],
          ],
          [
            "a session that quotes every identifier",
            "SET LOCAL quote_all_identifiers = on",
            [0, 0, 0, 0, 0],
          ],
        ] as const)("%s", async ([name, fault, counts], { skip }) => {
          await withDatabase(movedTemplate, async (db) => {
            const {
              rows: [{ server_version_num: version }],
            } = await db.query("SHOW server_version_num");
            skip(name.endsWith("NOT ENFORCED") && Number(version) < 180000);
            await db.query("BEGIN; SET LOCAL row_security = off");
            try {
              const split = await protect(db, "split");
              const trusted = bindLinkRelations(split.relations, link);
              if (fault) await db.query(fault);
              const seq: CatalogObject = {
                schema: "shared",
                name: "calendar_invalidation_revision_seq",
                kind: "sequence",
                table: "",
                definition: null,
                details: {},
              };
              const seqBefore = await sequenceChecksum(db, seq);
              const settings = async () =>
                (
                  await db.query(
                    "SELECT current_setting('search_path') AS path, current_setting('quote_all_identifiers') AS quoting",
                  )
                ).rows;
              const before = await settings();
              expect(
                await linkNetworkCheckGate(db, link, trusted, split.namespaces),
              ).toMatchObject({
                pass: counts.every((count) => count === 0),
                detail: detail(counts),
              });
              expect(await settings()).toEqual(before);
              expect(await sequenceChecksum(db, seq)).toBe(seqBefore);
            } finally {
              await db.query("ROLLBACK");
            }
          });
        });

        it.each(["pg_catalog", "shared, mainnet, preprod, public", ""])(
          "accepts and restores caller search_path %j",
          async (callerPath) => {
            await withDatabase(movedTemplate, async (db) => {
              await db.query("BEGIN; SET LOCAL row_security = off");
              try {
                const split = await protect(db, "split");
                const trusted = bindLinkRelations(split.relations, link);
                await db.query(
                  "SELECT pg_catalog.set_config('search_path', $1, true)",
                  [callerPath],
                );
                expect(
                  await linkNetworkCheckGate(
                    db,
                    link,
                    trusted,
                    split.namespaces,
                  ),
                ).toMatchObject({
                  pass: true,
                  detail: detail([0, 0, 0, 0, 0]),
                });
                const { rows } = await db.query<{ path: string }>(
                  "SELECT current_setting('search_path') AS path",
                );
                expect(rows[0].path).toBe(callerPath);
              } finally {
                await db.query("ROLLBACK");
              }
            });
          },
        );

        it.each(["mainnet", "preprod", "parent"] as const)(
          "requires %s to match its bound OID, schema, name, and held lock",
          async (role) => {
            await withDatabase(movedTemplate, async (db) => {
              await db.query("BEGIN; SET LOCAL row_security = off");
              try {
                const split = await protect(db, "split");
                const trusted = bindLinkRelations(split.relations, link);
                const target = trusted[role];
                const checkClause =
                  role === "parent"
                    ? ""
                    : `, CONSTRAINT ${check} CHECK (network = '${role}')`;
                const fkClause =
                  role === "parent"
                    ? ""
                    : `, FOREIGN KEY (${own}, network) REFERENCES ${parent} (id, network)`;

                // Same schema, same shape and constraints, different name.
                await db.query(
                  `CREATE TABLE ${quote(target.schema)}.other_same_shape (LIKE ${quote(target.schema)}.${quote(target.name)} INCLUDING DEFAULTS INCLUDING IDENTITY INCLUDING GENERATED${role === "parent" ? " INCLUDING INDEXES" : ""}${checkClause}${fkClause})`,
                );
                const [otherSameSchema] = await lockRelations(
                  db,
                  await inventory(db, [
                    { schema: target.schema, name: "other_same_shape" },
                  ]),
                  "ACCESS EXCLUSIVE",
                );
                expect(
                  await linkNetworkCheckGate(
                    db,
                    link,
                    { ...trusted, [role]: otherSameSchema },
                    split.namespaces,
                  ),
                ).toMatchObject({
                  pass: false,
                  detail: detail([1, 0, 0, 0, 0]),
                });

                // Different schema, same name and shape.
                const altSchema = role === "parent" ? "public" : "shared";
                await db.query(
                  `CREATE TABLE ${quote(altSchema)}.${quote(target.name)} (LIKE ${quote(target.schema)}.${quote(target.name)} INCLUDING DEFAULTS${checkClause}${fkClause})`,
                );
                const [otherSchema] = await lockRelations(
                  db,
                  await inventory(db, [
                    { schema: altSchema, name: target.name },
                  ]),
                  "ACCESS EXCLUSIVE",
                );
                expect(
                  await linkNetworkCheckGate(
                    db,
                    link,
                    { ...trusted, [role]: otherSchema },
                    split.namespaces,
                  ),
                ).toMatchObject({
                  pass: false,
                  detail: detail([1, 0, 0, 0, 0]),
                });

                // Tampered OID on the otherwise locked real table.
                expect(
                  await linkNetworkCheckGate(
                    db,
                    link,
                    {
                      ...trusted,
                      [role]: { ...target, oid: otherSameSchema.oid },
                    },
                    split.namespaces,
                  ),
                ).toMatchObject({
                  pass: false,
                  detail: detail([1, 0, 0, 0, 0]),
                });
              } finally {
                await db.query("ROLLBACK");
              }

              // Real binding from an earlier transaction, with only the other two roles locked here.
              await db.query("BEGIN; SET LOCAL row_security = off");
              try {
                const namespaces = await lockSchemas(db);
                const others = (["mainnet", "preprod", "parent"] as const)
                  .filter((candidate) => candidate !== role)
                  .map((candidate) => movedBinding.links[link][candidate]);
                await lockRelations(db, others, "ACCESS EXCLUSIVE");
                expect(
                  await linkNetworkCheckGate(
                    db,
                    link,
                    movedBinding.links[link],
                    namespaces,
                  ),
                ).toMatchObject({
                  pass: false,
                  detail: detail([1, 0, 0, 0, 0]),
                });

                // Held in a weaker lock mode than the binding declares.
                await lockRelations(
                  db,
                  [movedBinding.links[link][role]],
                  "ACCESS SHARE",
                );
                expect(
                  await linkNetworkCheckGate(
                    db,
                    link,
                    movedBinding.links[link],
                    namespaces,
                  ),
                ).toMatchObject({
                  pass: false,
                  detail: detail([1, 0, 0, 0, 0]),
                });
                // Unsupported declared lock mode fails closed.
                expect(
                  await linkNetworkCheckGate(
                    db,
                    link,
                    {
                      ...movedBinding.links[link],
                      [role]: {
                        ...movedBinding.links[link][role],
                        locked: "SHARE" as never,
                      },
                    },
                    namespaces,
                  ),
                ).toMatchObject({
                  pass: false,
                  detail: detail([1, 0, 0, 0, 0]),
                });
              } finally {
                await db.query("ROLLBACK");
              }
            });
          },
        );

        it("restores search_path and quote_all_identifiers and leaves the transaction usable on a client error", async () => {
          await withDatabase(movedTemplate, async (db) => {
            await db.query("BEGIN; SET LOCAL row_security = off");
            try {
              const split = await protect(db, "split");
              const trusted = bindLinkRelations(split.relations, link);
              await db.query(
                "SET LOCAL search_path = shared, public; SET LOCAL quote_all_identifiers = on",
              );
              let armed = true;
              const failing = new Proxy(db, {
                get(target, key, receiver) {
                  if (key !== "query")
                    return Reflect.get(target, key, receiver);
                  return async (...args: Parameters<Client["query"]>) => {
                    if (armed) {
                      const { rows } = await target.query<{
                        path: string;
                        quoting: string;
                      }>(
                        "SELECT pg_catalog.current_setting('search_path') AS path, pg_catalog.current_setting('quote_all_identifiers') AS quoting",
                      );
                      if (
                        rows[0].path === "pg_catalog" &&
                        rows[0].quoting === "off"
                      ) {
                        armed = false;
                        throw new Error("simulated client rejection");
                      }
                    }
                    return target.query(...args);
                  };
                },
              });
              await expect(
                linkNetworkCheckGate(failing, link, trusted, split.namespaces),
              ).rejects.toThrow("simulated client rejection");
              expect(armed).toBe(false);
              expect((await db.query("SELECT 1 AS usable")).rows).toEqual([
                { usable: 1 },
              ]);
              const { rows } = await db.query<{
                path: string;
                quoting: string;
              }>(
                "SELECT pg_catalog.current_setting('search_path') AS path, pg_catalog.current_setting('quote_all_identifiers') AS quoting",
              );
              expect(rows).toEqual([{ path: "shared, public", quoting: "on" }]);
            } finally {
              await db.query("ROLLBACK");
            }
          });
        });
      },
    );

    describe("isolation requirements", () => {
      it.each(["READ UNCOMMITTED", "REPEATABLE READ", "SERIALIZABLE"] as const)(
        "refuses %s in protect, linkNetworkCheckGate, and validatedKeysGate",
        async (isolation) => {
          await withDatabase(template, async (db) => {
            await db.query(
              `BEGIN ISOLATION LEVEL ${isolation} READ ONLY; SET LOCAL row_security = off`,
            );
            try {
              await expect(protect(db, "public")).rejects.toThrow(
                "READ COMMITTED",
              );
              await expect(validatedKeysGate(db)).rejects.toThrow(
                "READ COMMITTED",
              );
            } finally {
              await db.query("ROLLBACK");
            }
          });
          await withDatabase(movedTemplate, async (db) => {
            await db.query(
              `BEGIN ISOLATION LEVEL ${isolation} READ ONLY; SET LOCAL row_security = off`,
            );
            try {
              await expect(protect(db, "split")).rejects.toThrow(
                "READ COMMITTED",
              );
              await expect(
                linkNetworkCheckGate(
                  db,
                  "task_event_charge",
                  movedBinding.links.task_event_charge,
                  movedBinding.namespaces,
                ),
              ).rejects.toThrow("READ COMMITTED");
            } finally {
              await db.query("ROLLBACK");
            }
          });
          await withDatabase(template, async (db) => {
            await db.query(
              `SET search_path = pg_catalog; SET default_transaction_isolation = '${isolation.toLowerCase()}'`,
            );
            const statements: string[] = [];
            const tracked = new Proxy(db, {
              get(target, key, receiver) {
                if (key !== "query") return Reflect.get(target, key, receiver);
                return (...args: Parameters<Client["query"]>) => {
                  statements.push(String(args[0]));
                  return target.query(...args);
                };
              },
            });
            for (const mode of ["move", "dry-run"] as const) {
              statements.length = 0;
              await expect(
                move(
                  tracked,
                  recordTiming([]),
                  mode,
                  () => {},
                  randomUUID(),
                  expectedCrossingKeys,
                ),
              ).rejects.toThrow("READ COMMITTED");
              expect(
                statements.every(
                  (sql) =>
                    sql === "BEGIN" ||
                    sql === "ROLLBACK" ||
                    sql.includes("current_setting"),
                ),
              ).toBe(true);
            }
          });
          await withDatabase(movedTemplate, async (db) => {
            await db.query(
              `SET search_path = pg_catalog; SET default_transaction_isolation = '${isolation.toLowerCase()}'`,
            );
            const statements: string[] = [];
            const tracked = new Proxy(db, {
              get(target, key, receiver) {
                if (key !== "query") return Reflect.get(target, key, receiver);
                return (...args: Parameters<Client["query"]>) => {
                  statements.push(String(args[0]));
                  return target.query(...args);
                };
              },
            });
            await expect(
              move(
                tracked,
                recordTiming([]),
                "rollback",
                () => {},
                randomUUID(),
              ),
            ).rejects.toThrow("READ COMMITTED");
            expect(
              statements.every(
                (sql) =>
                  sql === "BEGIN" ||
                  sql === "ROLLBACK" ||
                  sql.includes("current_setting"),
              ),
            ).toBe(true);
          });
        },
      );
    });

    async function blocked(db: Client, sql: string) {
      const { rows } = await db.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const pid = rows[0].pid;
      let settled = false;
      const statement = db.query(sql).finally(() => {
        settled = true;
      });
      statement.catch(() => {});
      const deadline = Date.now() + 20_000;
      while (!settled && Date.now() < deadline) {
        const waiting = await admin.query(
          "SELECT FROM pg_catalog.pg_locks WHERE pid = $1 AND NOT granted",
          [pid],
        );
        if (waiting.rowCount) return { waited: true, pid, statement };
      }
      return { waited: false, pid, statement };
    }

    async function assertHeldThenCancel(
      change: Awaited<ReturnType<typeof blocked>> | undefined,
    ) {
      expect(change?.waited).toBe(true);
      const waiting = await admin.query(
        "SELECT FROM pg_catalog.pg_locks WHERE pid = $1 AND NOT granted",
        [change?.pid],
      );
      expect(waiting.rowCount).toBeGreaterThan(0);
      await admin.query("SELECT pg_catalog.pg_cancel_backend($1)", [
        change?.pid,
      ]);
      await change?.statement.catch(() => {});
    }

    function replaceLinkSql(schema: string, link: string, extraColumn = false) {
      return `
        CREATE TABLE ${quote(schema)}.replacement (LIKE ${quote(schema)}.${quote(link)} INCLUDING ALL);
        ${extraColumn ? `ALTER TABLE ${quote(schema)}.replacement ADD COLUMN extra_col text;` : ""}
        DO $$ DECLARE k record; BEGIN
          FOR k IN SELECT conname, pg_get_constraintdef(oid) AS definition
            FROM pg_catalog.pg_constraint
            WHERE conrelid = '${schema}.${link}'::regclass AND contype = 'f' LOOP
            EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', '${schema}', '${link}', k.conname);
            EXECUTE format('ALTER TABLE %I.replacement ADD CONSTRAINT %I %s', '${schema}', k.conname, k.definition);
          END LOOP;
          FOR k IN SELECT tgname, pg_get_triggerdef(oid) AS definition
            FROM pg_catalog.pg_trigger
            WHERE tgrelid = '${schema}.${link}'::regclass AND NOT tgisinternal LOOP
            EXECUTE replace(k.definition, ' ON ${schema}.${link} ', ' ON ${schema}.replacement ');
          END LOOP;
        END $$;
        DROP TABLE ${quote(schema)}.${quote(link)};
        ALTER TABLE ${quote(schema)}.replacement RENAME TO ${quote(link)};
        DO $$ DECLARE idx record; BEGIN
          FOR idx IN SELECT c.relname AS name
            FROM pg_catalog.pg_index i
            JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
            WHERE i.indrelid = '${schema}.${link}'::regclass
              AND c.relname LIKE 'replacement_%' LOOP
            EXECUTE format('ALTER INDEX %I.%I RENAME TO %I', '${schema}', idx.name, '${link}_' || substr(idx.name, length('replacement_') + 1));
          END LOOP;
        END $$;
      `;
    }

    async function executeRehearsal(
      mode: "run" | "rollback",
      database: string,
      directory: string,
      runMove?: Move,
    ) {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        return await rehearse(
          [mode, "--allow-host", base.host, "--output-dir", directory],
          url(database),
          {
            expectedCrossingKeys,
            historyGate: async () => [],
            runMove,
          },
        );
      } finally {
        log.mockRestore();
      }
    }

    describe.each(linkTables)("mover link protection: %s", (link) => {
      it("holds source locks so a concurrent link replacement with an extra column waits, then commits the original OID and columns", async () => {
        const database = await copy();
        await withDatabase(database, async (db) => {
          await withDatabase(database, async (other) => {
            const {
              rows: [{ oid: sourceOid }],
            } = await db.query<{ oid: string }>(
              `SELECT 'public.${link}'::regclass::oid::text AS oid`,
            );
            let change: Awaited<ReturnType<typeof blocked>> | undefined;
            const moved = await move(
              db,
              async (stage, run) => {
                if (stage === "Create schemas") {
                  change = await blocked(
                    other,
                    replaceLinkSql("public", link, true),
                  );
                }
                return run();
              },
              "move",
              () => {},
              randomUUID(),
              expectedCrossingKeys,
            );
            expect(change?.waited).toBe(true);
            await change?.statement.catch(() => {});
            const {
              rows: [{ oid: mainnetOid }],
            } = await db.query<{ oid: string }>(
              `SELECT 'mainnet.${link}'::regclass::oid::text AS oid`,
            );
            expect(mainnetOid).toBe(sourceOid);
            expect(
              moved?.relations.find(
                (rel) => rel.schema === "mainnet" && rel.name === link,
              )?.oid,
            ).toBe(sourceOid);
            const columnsOf = async (schema: string) =>
              (
                await db.query<{ name: string }>(
                  `SELECT attname AS name FROM pg_catalog.pg_attribute
                   WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped
                   ORDER BY attnum`,
                  [`${schema}.${link}`],
                )
              ).rows.map(({ name }) => name);
            const mainnetCols = await columnsOf("mainnet");
            const preprodCols = await columnsOf("preprod");
            expect(mainnetCols).toEqual(preprodCols);
            expect(mainnetCols).not.toContain("extra_col");
          });
        });
      });

      it("refuses a link replacement committed between inventory and lock and preserves the committed fixture state", async () => {
        const database = await copy();
        await withDatabase(database, async (db) => {
          await withDatabase(database, async (other) => {
            const asOf = new Date();
            let committedOid = "";
            let committedBefore:
              | Awaited<ReturnType<typeof publicState>>
              | undefined;
            await expect(
              move(
                db,
                async (stage, run) => {
                  if (stage === "Lock public placement objects") {
                    await other.query(replaceLinkSql("public", link, true));
                    committedOid = (
                      await other.query<{ oid: string }>(
                        `SELECT 'public.${link}'::regclass::oid::text AS oid`,
                      )
                    ).rows[0].oid;
                    committedBefore = await publicState(other, asOf);
                  }
                  return run();
                },
                "move",
                () => {},
                randomUUID(),
                expectedCrossingKeys,
              ),
            ).rejects.toThrow(/is not the relation that was inventoried/);
            expect(committedOid).not.toBe("");
            const {
              rows: [{ oid: afterOid }],
            } = await db.query<{ oid: string }>(
              `SELECT 'public.${link}'::regclass::oid::text AS oid`,
            );
            expect(afterOid).toBe(committedOid);
            expect(await publicState(db, asOf)).toEqual(committedBefore);
          });
        });
      });

      it("refuses a view at the shared parent's name before reading it and preserves sequence state", async () => {
        const database = await copy();
        const parent = linkParents[link].table;
        await withDatabase(database, async (db) => {
          await db.query(`
            DROP TABLE public.${quote(parent)} CASCADE;
            CREATE VIEW public.${quote(parent)} AS
              SELECT 'e'::text AS id, 'mainnet'::text AS network
              WHERE nextval('public.calendar_invalidation_revision_seq') > 0
          `);
          const asOf = new Date();
          const before = await publicState(db, asOf);
          const seq: CatalogObject = {
            schema: "public",
            name: "calendar_invalidation_revision_seq",
            kind: "sequence",
            table: "",
            definition: null,
            details: {},
          };
          const seqBefore = await sequenceChecksum(db, seq);
          await expect(
            move(
              db,
              recordTiming([]),
              "move",
              () => {},
              randomUUID(),
              expectedCrossingKeys,
            ),
          ).rejects.toThrow(`public.${parent} is not an ordinary table`);
          expect(await sequenceChecksum(db, seq)).toBe(seqBefore);
          expect(await publicState(db, asOf)).toEqual(before);
        });
      });

      it("refuses a missing shared parent with a RehearsalError and zero failing SQL statements", async () => {
        const database = await copy();
        const parent = linkParents[link].table;
        await withDatabase(database, async (db) => {
          await db.query(`DROP TABLE public.${quote(parent)} CASCADE`);
          const asOf = new Date();
          const before = await publicState(db, asOf);
          let sqlFailures = 0;
          const observed = new Proxy(db, {
            get(target, key, receiver) {
              if (key !== "query") return Reflect.get(target, key, receiver);
              return (...args: Parameters<Client["query"]>) =>
                (target.query(...args) as unknown as Promise<unknown>).catch(
                  (error) => {
                    sqlFailures++;
                    throw error;
                  },
                );
            },
          });
          await expect(
            move(
              observed,
              recordTiming([]),
              "move",
              () => {},
              randomUUID(),
              expectedCrossingKeys,
            ),
          ).rejects.toThrow(`public.${parent} is missing.`);
          expect(sqlFailures).toBe(0);
          expect(await publicState(db, asOf)).toEqual(before);
        });
      });

      it("refuses an in-transaction link table replacement through OID equality even when catalog definitions match", async () => {
        const database = await copy();
        await withDatabase(database, async (db) => {
          const asOf = new Date();
          const before = await publicState(db, asOf);
          let catalogDiffs = -1;
          await expect(
            move(
              db,
              async (stage, run) => {
                if (stage === "Ticket 54 crossing-key decision (pending)") {
                  await db.query(replaceLinkSql("mainnet", link, false));
                  const sourceCat = await withDatabase(template, (src) =>
                    src
                      .query("BEGIN")
                      .then(() => readCatalog(src, ["public"]))
                      .finally(() => src.query("ROLLBACK")),
                  );
                  const splitCat = await readSplitCatalog(db);
                  catalogDiffs = compareInventory(
                    publicCatalog(sourceCat),
                    publicCatalog(splitCat),
                    false,
                  ).filter(({ pass }) => !pass).length;
                }
                return run();
              },
              "move",
              () => {},
              randomUUID(),
              expectedCrossingKeys,
            ),
          ).rejects.toThrow(
            `Relocated relation mainnet.${link} does not have its source OID.`,
          );
          expect(catalogDiffs).toBe(0);
          expect(await publicState(db, asOf)).toEqual(before);
        });
      });
    });

    it("refuses a SELECT-only History view before reading it and preserves the visible seeded Job", async () => {
      const database = await copy();
      await withDatabase(database, async (db) => {
        await db.query(`
          DROP TABLE public.history CASCADE;
          CREATE VIEW public.history AS
            SELECT 'h-job'::text AS id, 'JOB'::public."HistoryKind" AS kind,
              'mainnet'::text AS network, j.id AS "entityId"
            FROM public."Job" j
            WHERE EXISTS (
              SELECT FROM pg_catalog.pg_class c
              JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public' AND c.relname = 'Job'
            )
        `);
        const countJobs = async () =>
          (
            await db.query<{ count: number }>(
              `SELECT count(*)::int AS count FROM public.history
               WHERE kind = 'JOB' AND "entityId" = 'fixture-job'`,
            )
          ).rows[0].count;
        expect(await countJobs()).toBe(1);
        const asOf = new Date();
        const before = await publicState(db, asOf);
        let historyReads = 0;
        const observed = new Proxy(db, {
          get(target, key, receiver) {
            if (key !== "query") return Reflect.get(target, key, receiver);
            return (...args: Parameters<Client["query"]>) => {
              if (String(args[0]).includes('FROM "public"."history"'))
                historyReads++;
              return target.query(...args);
            };
          },
        });
        await expect(
          move(
            observed,
            recordTiming([]),
            "move",
            () => {},
            randomUUID(),
            expectedCrossingKeys,
          ),
        ).rejects.toThrow("public.history is not an ordinary table.");
        expect(historyReads).toBe(0);
        expect(await countJobs()).toBe(1);
        expect(await publicState(db, asOf)).toEqual(before);
      });
    });

    it("refuses a view at public.verification and preserves public state", async () => {
      const database = await copy();
      await withDatabase(database, async (db) => {
        await db.query(`
          DROP TABLE public.verification CASCADE;
          CREATE VIEW public.verification AS SELECT 'v1'::text AS id
        `);
        const asOf = new Date();
        const before = await publicState(db, asOf);
        await expect(
          move(
            db,
            recordTiming([]),
            "move",
            () => {},
            randomUUID(),
            expectedCrossingKeys,
          ),
        ).rejects.toThrow("public.verification is not an ordinary table.");
        expect(await publicState(db, asOf)).toEqual(before);
      });
    });

    it.each([
      [
        "ALTER COLUMN TYPE",
        `ALTER TABLE public."user" ALTER COLUMN name TYPE text USING name || ''`,
      ],
      ["VACUUM FULL", `VACUUM FULL public."user"`],
    ])(
      "holds shared table locks so concurrent %s waits and row checksums match after commit",
      async (_, ddl) => {
        const database = await copy();
        await withDatabase(database, async (db) => {
          await withDatabase(database, async (other) => {
            const asOf = new Date();
            const beforeSummary = await summarizeTable(db, {
              schema: "public",
              name: "user",
            } as CatalogObject);
            const beforeBalances = await ledger(db, layouts.public, asOf);
            let change: Awaited<ReturnType<typeof blocked>> | undefined;
            await move(
              db,
              async (stage, run) => {
                if (stage === "Create schemas") {
                  change = await blocked(other, ddl);
                }
                return run();
              },
              "move",
              () => {},
              randomUUID(),
              expectedCrossingKeys,
            );
            expect(change?.waited).toBe(true);
            await change?.statement.catch(() => {});
            const afterSummary = await summarizeTable(db, {
              schema: "shared",
              name: "user",
            } as CatalogObject);
            expect(afterSummary).toEqual(beforeSummary);
            expect(await ledger(db, layouts.split, asOf)).toEqual(
              beforeBalances,
            );
          });
        });
      },
    );

    it.each([
      [
        "INHERITS child",
        "",
        `CREATE TABLE public.child_inh () INHERITS (public."Lock")`,
      ],
      [
        "ATTACH PARTITION",
        `CREATE TABLE public.part_parent (key text PRIMARY KEY) PARTITION BY LIST (key)`,
        `ALTER TABLE public.part_parent ATTACH PARTITION public."Lock" DEFAULT`,
      ],
      [
        "inbound foreign key",
        "",
        `CREATE TABLE public.fk_child (id text REFERENCES public."Lock"(key))`,
      ],
      [
        "trigger",
        "",
        `CREATE TRIGGER late_trig BEFORE UPDATE ON public."Lock" FOR EACH ROW
           EXECUTE FUNCTION suppress_redundant_updates_trigger()`,
      ],
      [
        "extra link CHECK",
        "",
        `ALTER TABLE public.task_event_charge ADD CONSTRAINT extra_check CHECK (network <> 'none')`,
      ],
      [
        "row level security",
        "",
        `ALTER TABLE public."Lock" ENABLE ROW LEVEL SECURITY;
         CREATE POLICY lock_pol ON public."Lock" USING (true)`,
      ],
      [
        "sequence OWNED BY locked table",
        "",
        `ALTER SEQUENCE public.calendar_invalidation_revision_seq OWNED BY public.task.id`,
      ],
    ])("makes concurrent %s wait during the move", async (_, setup, ddl) => {
      const database = await copy();
      await withDatabase(database, async (db) => {
        await withDatabase(database, async (other) => {
          let change: Awaited<ReturnType<typeof blocked>> | undefined;
          await move(
            db,
            async (stage, run) => {
              if (stage === "Create schemas") {
                if (setup) await other.query(setup);
                change = await blocked(other, ddl);
              }
              return run();
            },
            "move",
            () => {},
            randomUUID(),
            expectedCrossingKeys,
          ).catch((error) => {
            if (!setup) throw error;
          });
          expect(change?.waited).toBe(true);
          await change?.statement.catch(() => {});
        });
      });
    });

    it("refuses a new public table committed before the final read and reports one committed after it", async () => {
      const database = await copy();
      await withDatabase(database, async (db) => {
        const asOf = new Date();
        await expect(
          move(
            db,
            async (stage, run) => {
              if (stage === "Create schemas") {
                await withDatabase(database, (other) =>
                  other.query("CREATE TABLE public.extra_in_window (id int)"),
                );
              }
              return run();
            },
            "move",
            () => {},
            randomUUID(),
            expectedCrossingKeys,
          ),
        ).rejects.toThrow("Catalog definitions and placement");
        const committedFixture = await withDatabase(database, (other) =>
          publicState(other, asOf),
        );
        expect(await publicState(db, asOf)).toEqual(committedFixture);
      });

      const residualDb = await copy();
      const directory = join(
        output,
        `residual_${randomBytes(4).toString("hex")}`,
      );
      const exit = await executeRehearsal(
        "run",
        residualDb,
        directory,
        (db, time, mode, log, runId, keys) =>
          move(
            db,
            async (stage, run) => {
              if (stage === "Record rehearsal move marker") {
                await withDatabase(residualDb, (other) =>
                  other.query("CREATE TABLE public.extra_after_final (id int)"),
                );
              }
              return time(stage, run);
            },
            mode,
            log,
            runId,
            keys,
          ),
      );
      expect(exit).toBe(1);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(report).toContain(
        "table public.extra_after_final | FAIL | Unexpected catalog object.",
      );
    });

    it.each([
      [
        "shared function body replacement",
        `CREATE OR REPLACE FUNCTION public.project_default_identifier(p_name text, p_workspace_id uuid)
           RETURNS text LANGUAGE plpgsql AS $$ BEGIN RETURN 'FXT'; END $$`,
      ],
      [
        "Network enum label addition",
        `ALTER TYPE public."JobType" ADD VALUE 'fixture_label'`,
      ],
      [
        "sequence data type change",
        "ALTER SEQUENCE public.calendar_invalidation_revision_seq AS bigint",
      ],
      [
        "sequence increment change",
        "ALTER SEQUENCE public.calendar_invalidation_revision_seq INCREMENT BY 7",
      ],
      [
        "sequence ownership change to an unlocked table",
        "ALTER SEQUENCE public.calendar_invalidation_revision_seq OWNED BY public._prisma_migrations.id",
      ],
      [
        "sequence grant",
        `GRANT USAGE ON SEQUENCE public.calendar_invalidation_revision_seq TO ${quote(grantee)}`,
      ],
      [
        "sequence comment",
        "COMMENT ON SEQUENCE public.calendar_invalidation_revision_seq IS 'fixture'",
      ],
    ] as const)(
      "holds locks or refuses before commit under concurrent %s",
      async (_, sql) => {
        const database = await copy();
        await withDatabase(database, async (db) => {
          await withDatabase(database, async (other) => {
            const asOf = new Date();
            const before = await publicState(db, asOf);
            const baselineCat = await db
              .query("BEGIN")
              .then(() => readCatalog(db, ["public"]))
              .finally(() => db.query("ROLLBACK"));
            let change: Awaited<ReturnType<typeof blocked>> | undefined;
            let outcome: "committed" | "refused" = "committed";
            try {
              await move(
                db,
                async (stage, run) => {
                  if (stage === "Create schemas") {
                    change = await blocked(other, sql);
                  }
                  const res = await run();
                  if (
                    stage === "Record rehearsal move marker" &&
                    change?.waited
                  ) {
                    await assertHeldThenCancel(change);
                  }
                  return res;
                },
                "move",
                () => {},
                randomUUID(),
                expectedCrossingKeys,
              );
            } catch (error) {
              if (!(error instanceof RehearsalError)) throw error;
              outcome = "refused";
            }
            expect(change).toBeDefined();
            await change?.statement.catch(() => {});
            if (change?.waited) {
              expect(outcome).toBe("committed");
              await db.query("BEGIN");
              const splitCat = await readSplitCatalog(db);
              await db.query("ROLLBACK");
              const comparable = splitCat.filter(
                (row) =>
                  row.kind !== "schema comment" || row.schema !== "mainnet",
              );
              expect(
                compareInventory(
                  publicCatalog(baselineCat),
                  publicCatalog(comparable),
                  false,
                ).every(({ pass }) => pass),
              ).toBe(true);
            } else {
              expect(outcome).toBe("refused");
              expect(await publicState(db, asOf)).toEqual(before);
            }
          });
        });
      },
    );

    it.each([
      [
        "pre-relocation Network table grant",
        "Create schemas",
        `GRANT SELECT ON TABLE public."Job" TO ${quote(grantee)}`,
      ],
      [
        "post-relocation Network table grant",
        "Create empty Preprod definitions",
        `GRANT SELECT ON TABLE public."Job" TO ${quote(grantee)}`,
      ],
      [
        "schema-scoped default privilege in public",
        "Create schemas",
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${quote(grantee)}`,
      ],
      [
        "Network enum grant",
        "Create schemas",
        `GRANT USAGE ON TYPE public."JobType" TO ${quote(grantee)}`,
      ],
      [
        "Network function grant",
        "Create schemas",
        `GRANT EXECUTE ON FUNCTION public.upsert_history_job(text) TO ${quote(grantee)}`,
      ],
    ] as const)(
      "commits matching ACLs or refuses before commit under %s",
      async (_, triggerStage, sql) => {
        const database = await copy();
        await withDatabase(database, async (db) => {
          await withDatabase(database, async (other) => {
            const asOf = new Date();
            const before = await publicState(db, asOf);
            const baselineCat = await db
              .query("BEGIN")
              .then(() => readCatalog(db, ["public"]))
              .finally(() => db.query("ROLLBACK"));
            let change: Awaited<ReturnType<typeof blocked>> | undefined;
            let outcome: "committed" | "refused" = "committed";
            try {
              await move(
                db,
                async (stage, run) => {
                  if (stage === triggerStage) {
                    change = await blocked(other, sql);
                  }
                  return run();
                },
                "move",
                () => {},
                randomUUID(),
                expectedCrossingKeys,
              );
            } catch (error) {
              if (!(error instanceof RehearsalError)) throw error;
              outcome = "refused";
            }
            expect(change).toBeDefined();
            await change?.statement.catch(() => {});
            if (change?.waited) {
              expect(outcome).toBe("committed");
              await db.query("BEGIN");
              const splitCat = await readSplitCatalog(db);
              await db.query("ROLLBACK");
              const comparable = splitCat.filter(
                (row) =>
                  row.kind !== "schema comment" || row.schema !== "mainnet",
              );
              expect(
                compareInventory(
                  publicCatalog(baselineCat),
                  publicCatalog(comparable),
                  false,
                ).every(({ pass }) => pass),
              ).toBe(true);
            } else {
              expect(outcome).toBe("refused");
              expect(await publicState(db, asOf)).toEqual(before);
            }
          });
        });
      },
    );

    describe("default privileges on created schemas and objects", () => {
      it.each([
        [
          "schemas for pg_database_owner",
          `ALTER DEFAULT PRIVILEGES FOR ROLE pg_database_owner GRANT CREATE ON SCHEMAS TO ${quote(grantee)}`,
          `ALTER DEFAULT PRIVILEGES FOR ROLE pg_database_owner REVOKE CREATE ON SCHEMAS FROM ${quote(grantee)}`,
        ],
        [
          "tables",
          `ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO ${quote(grantee)}`,
          `ALTER DEFAULT PRIVILEGES REVOKE SELECT ON TABLES FROM ${quote(grantee)}`,
        ],
        [
          "functions grant",
          `ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO ${quote(grantee)}`,
          `ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM ${quote(grantee)}`,
        ],
        [
          "functions revoke PUBLIC",
          "ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC",
          "ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC",
        ],
        [
          "types grant",
          `ALTER DEFAULT PRIVILEGES GRANT USAGE ON TYPES TO ${quote(grantee)}`,
          `ALTER DEFAULT PRIVILEGES REVOKE USAGE ON TYPES FROM ${quote(grantee)}`,
        ],
        [
          "types revoke PUBLIC",
          "ALTER DEFAULT PRIVILEGES REVOKE USAGE ON TYPES FROM PUBLIC",
          "ALTER DEFAULT PRIVILEGES GRANT USAGE ON TYPES TO PUBLIC",
        ],
      ] as const)(
        "requires created schemas and objects to match source ACLs under default privileges on %s",
        async (_, applySql, undoSql) => {
          const database = await copy();
          await withDatabase(database, async (db) => {
            await db.query(applySql);
            try {
              const asOf = new Date();
              const before = await publicState(db, asOf);
              await expect(
                move(
                  db,
                  recordTiming([]),
                  "move",
                  () => {},
                  randomUUID(),
                  expectedCrossingKeys,
                ),
              ).rejects.toThrow("Catalog definitions and placement");
              expect(await publicState(db, asOf)).toEqual(before);
            } finally {
              await db.query(undoSql);
            }
          });
        },
      );

      it("refuses concurrent sequence default changes in-window and leaves relocated shared sequences without future-default grants", async () => {
        const inWindowDb = await copy();
        await withDatabase(inWindowDb, async (db) => {
          const asOf = new Date();
          const before = await publicState(db, asOf);
          await expect(
            move(
              db,
              async (stage, run) => {
                if (stage === "Create schemas") {
                  await withDatabase(inWindowDb, (other) =>
                    other.query(
                      `ALTER DEFAULT PRIVILEGES GRANT SELECT ON SEQUENCES TO ${quote(grantee)}`,
                    ),
                  );
                }
                return run();
              },
              "move",
              () => {},
              randomUUID(),
              expectedCrossingKeys,
            ),
          ).rejects.toThrow("Catalog definitions and placement");
          expect(await publicState(db, asOf)).toEqual(before);
        });

        const preExistingDb = await copy();
        await withDatabase(preExistingDb, async (db) => {
          await db.query(
            `ALTER DEFAULT PRIVILEGES GRANT SELECT ON SEQUENCES TO ${quote(grantee)}`,
          );
          await move(
            db,
            recordTiming([]),
            "move",
            () => {},
            randomUUID(),
            expectedCrossingKeys,
          );
          await db.query("CREATE SEQUENCE shared.future_probe_seq");
          const { rows } = await db.query<{
            cal: boolean;
            tbl: boolean;
            fresh: boolean;
          }>(
            `SELECT
               pg_catalog.has_sequence_privilege($1, 'shared.calendar_invalidation_revision_seq', 'SELECT') AS cal,
               pg_catalog.has_sequence_privilege($1, 'shared.table_change_sequence_seq', 'SELECT') AS tbl,
               pg_catalog.has_sequence_privilege($1, 'shared.future_probe_seq', 'SELECT') AS fresh`,
            [grantee],
          );
          expect(rows).toEqual([{ cal: false, tbl: false, fresh: true }]);
        });
      });
    });

    it.each([
      [
        "a Preprod clone ACL",
        `GRANT SELECT ON preprod."Job" TO ${quote(grantee)}`,
      ],
      [
        "a relocated relation in the wrong schema",
        "ALTER TABLE shared.verification SET SCHEMA mainnet",
      ],
      ["a dropped Preprod table", 'DROP TABLE preprod."UserAgentRating"'],
      [
        "a changed Preprod schema ACL",
        "REVOKE USAGE ON SCHEMA preprod FROM PUBLIC",
      ],
      [
        "a relocated enum in the wrong schema",
        'ALTER TYPE shared."HistoryKind" SET SCHEMA mainnet',
      ],
      [
        "a dropped Preprod index",
        'DROP INDEX preprod."jobEvent_jobId_status_idx"',
      ],
      [
        "an extra empty Preprod table",
        "CREATE TABLE preprod.extra_clone (id int)",
      ],
      [
        "a replaced shared function body",
        `CREATE OR REPLACE FUNCTION shared.project_default_identifier(p_name text, p_workspace_id uuid)
           RETURNS text LANGUAGE plpgsql AS $$ BEGIN RETURN 'FXT'; END $$`,
      ],
      [
        "an added Network enum label",
        `ALTER TYPE mainnet."JobType" ADD VALUE 'fixture_label'`,
      ],
      [
        "a changed shared sequence increment",
        "ALTER SEQUENCE shared.calendar_invalidation_revision_seq INCREMENT BY 7",
      ],
    ] as const)(
      "requires split catalog parity before commit (%s)",
      async (_, fault) => {
        const database = await copy();
        await withDatabase(database, async (db) => {
          const asOf = new Date();
          const before = await publicState(db, asOf);
          await expect(
            move(
              db,
              async (stage, run) => {
                if (stage === "Ticket 54 crossing-key decision (pending)") {
                  await db.query(fault);
                }
                return run();
              },
              "move",
              () => {},
              randomUUID(),
              expectedCrossingKeys,
            ),
          ).rejects.toThrow(RehearsalError);
          expect(await publicState(db, asOf)).toEqual(before);
        });
      },
    );

    it("requires crossing keys inside move to match the reviewed Core inventory", async () => {
      const database = await copy();
      const directory = join(
        output,
        `crossing_${randomBytes(4).toString("hex")}`,
      );
      let dropped = false;
      const exit = await executeRehearsal(
        "run",
        database,
        directory,
        async (db, time, mode, log, runId, keys) => {
          await withDatabase(database, (other) =>
            other.query(
              'ALTER TABLE public."jobShare" DROP CONSTRAINT "jobShare_jobId_fkey"',
            ),
          );
          dropped = true;
          return move(db, time, mode, log, runId, keys);
        },
      );
      expect(dropped).toBe(true);
      expect(exit).toBe(1);
      const report = await readFile(join(directory, "report.md"), "utf8");
      expect(report).toContain(
        "Move schemas | FAIL | Crossing keys match the reviewed Core inventory",
      );
      await withDatabase(database, async (db) => {
        expect(await userSchemas(db)).toEqual(["public"]);
      });
    });

    it("refuses when public was renamed before move and makes a rename during move wait", async () => {
      const renamedDb = await copy();
      await withDatabase(renamedDb, async (db) => {
        await db.query("ALTER SCHEMA public RENAME TO original_public");
        await expect(
          move(
            db,
            recordTiming([]),
            "move",
            () => {},
            randomUUID(),
            expectedCrossingKeys,
          ),
        ).rejects.toThrow("Expected schemas public");
        expect(await userSchemas(db)).toEqual(["original_public"]);
      });

      const duringDb = await copy();
      await withDatabase(duringDb, async (db) => {
        await withDatabase(duringDb, async (other) => {
          let change: Awaited<ReturnType<typeof blocked>> | undefined;
          await move(
            db,
            async (stage, run) => {
              if (stage === "Create schemas") {
                change = await blocked(
                  other,
                  "ALTER SCHEMA public RENAME TO moved_public",
                );
              }
              return run();
            },
            "move",
            () => {},
            randomUUID(),
            expectedCrossingKeys,
          );
          expect(change?.waited).toBe(true);
          await db.query("SELECT 1");
          await change?.statement;
          expect(await userSchemas(other)).toEqual([
            "mainnet",
            "moved_public",
            "preprod",
            "shared",
          ]);
        });
      });
    });

    describe("reversal protection and class-2 drift", () => {
      it("holds locks on Mainnet tables during reversal and refuses a view under a shared name", async () => {
        const waitDb = await copy();
        const runId = randomUUID();
        await withDatabase(waitDb, async (db) => {
          await db.query("SET search_path = pg_catalog");
          await move(
            db,
            recordTiming([]),
            "move",
            () => {},
            runId,
            expectedCrossingKeys,
          );
          const {
            rows: [{ oid: mainnetOid }],
          } = await db.query<{ oid: string }>(
            "SELECT 'mainnet.task_event_charge'::regclass::oid::text AS oid",
          );
          await withDatabase(waitDb, async (other) => {
            let change: Awaited<ReturnType<typeof blocked>> | undefined;
            await move(
              db,
              async (stage, run) => {
                if (stage === "Remove empty Preprod") {
                  change = await blocked(
                    other,
                    replaceLinkSql("mainnet", "task_event_charge", false),
                  );
                }
                return run();
              },
              "rollback",
              () => {},
              runId,
            );
            expect(change?.waited).toBe(true);
            await change?.statement.catch(() => {});
            expect(await userSchemas(db)).toEqual(["public"]);
            const {
              rows: [{ oid: restoredOid }],
            } = await db.query<{ oid: string }>(
              "SELECT 'public.task_event_charge'::regclass::oid::text AS oid",
            );
            expect(restoredOid).toBe(mainnetOid);
          });
        });

        const viewDb = await copy();
        const viewRunId = randomUUID();
        await withDatabase(viewDb, async (db) => {
          await db.query("SET search_path = pg_catalog");
          await move(
            db,
            recordTiming([]),
            "move",
            () => {},
            viewRunId,
            expectedCrossingKeys,
          );
          await db.query(`
            DROP TABLE shared.verification CASCADE;
            CREATE VIEW shared.verification AS SELECT 'v1'::text AS id
          `);
          await db.query("BEGIN");
          const splitCat = await readSplitCatalog(db);
          await db.query("ROLLBACK");
          // Refresh the marker for this split state so only protect() decides.
          const candidate = splitCat.find(
            (row) => row.kind === "schema comment" && row.schema === "mainnet",
          );
          void candidate;
          const withoutComment = splitCat.filter(
            (row) => row.kind !== "schema comment" || row.schema !== "mainnet",
          );
          const { digest: sha256 } = await import("./catalog.js");
          const markerBody = JSON.stringify(
            publicCatalog(
              withoutComment
                .filter((row) => row.kind !== "default privileges")
                .map((row) => {
                  if (row.kind !== "schema" || row.schema !== "public")
                    return row;
                  const {
                    acl: _acl,
                    defaultSchemaPrivileges: _def,
                    ...details
                  } = row.details;
                  return { ...row, details };
                }),
            ),
          );
          await db.query(
            `COMMENT ON SCHEMA mainnet IS 'network-rehearsal-v1:${viewRunId}:${sha256(markerBody)}'`,
          );
          await db.query("BEGIN");
          expect(matchesMoveMarker(await readSplitCatalog(db), viewRunId)).toBe(
            true,
          );
          await db.query("ROLLBACK");

          await expect(
            move(db, recordTiming([]), "rollback", () => {}, viewRunId),
          ).rejects.toThrow("shared.verification is not an ordinary table.");
          expect(await userSchemas(db)).toEqual([
            "mainnet",
            "preprod",
            "public",
            "shared",
          ]);
        });
      });

      it("reports post-final-read public schema and default privilege drift after commit, then reverses cleanly", async () => {
        const database = await copy();
        const asOf = new Date();
        const before = await withDatabase(database, (db) =>
          publicState(db, asOf),
        );
        const directory = join(
          output,
          `class2_${randomBytes(4).toString("hex")}`,
        );
        const exit = await executeRehearsal(
          "run",
          database,
          directory,
          (db, time, mode, log, runId, keys) =>
            move(
              db,
              async (stage, run) => {
                const res = await time(stage, run);
                if (stage === "Record rehearsal move marker") {
                  await withDatabase(database, (other) =>
                    other.query(`
                      GRANT CREATE ON SCHEMA public TO ${quote(grantee)};
                      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${quote(grantee)};
                      ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO ${quote(grantee)}
                    `),
                  );
                }
                return res;
              },
              mode,
              log,
              runId,
              keys,
            ),
        );
        expect(exit).toBe(1);
        const report = await readFile(join(directory, "report.md"), "utf8");
        expect(report).toContain("Catalog definitions and placement | FAIL");
        expect(report).toContain("schema public | FAIL");
        expect(report).toContain(
          "Recorded move marker and catalog digest | PASS",
        );

        const baseline = JSON.parse(
          await readFile(join(directory, "baseline.json"), "utf8"),
        ) as { runId: string };
        await withDatabase(database, async (db) => {
          await db.query("BEGIN");
          const currentSplit = await readSplitCatalog(db);
          await db.query("ROLLBACK");
          expect(matchesMoveMarker(currentSplit, baseline.runId)).toBe(true);
          expect(
            matchesMoveMarker(
              currentSplit.map((row) =>
                row.kind === "schema" && row.schema === "public"
                  ? { ...row, details: { ...row.details, owner: "different" } }
                  : row,
              ),
              baseline.runId,
            ),
          ).toBe(false);

          await db.query(
            "SET search_path = pg_catalog; SET quote_all_identifiers = on",
          );
          await move(
            db,
            recordTiming([]),
            "rollback",
            () => {},
            baseline.runId,
          );
          expect(await publicState(db, asOf)).toEqual(before);
          await db.query(`
            REVOKE CREATE ON SCHEMA public FROM ${quote(grantee)};
            ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM ${quote(grantee)};
            ALTER DEFAULT PRIVILEGES REVOKE SELECT ON TABLES FROM ${quote(grantee)}
          `);
          await move(
            db,
            recordTiming([]),
            "dry-run",
            () => {},
            randomUUID(),
            expectedCrossingKeys,
          );
          expect(await publicState(db, asOf)).toEqual(before);
        });
      });
    });

    describe("enum, catalog-object, ledger, and schema-list protection", () => {
      it.each([
        ["ADD VALUE", `ALTER TYPE public."JobType" ADD VALUE 'fixture_label'`],
        [
          "RENAME VALUE",
          `ALTER TYPE public."JobType" RENAME VALUE 'FREE' TO 'FREE_ALT'`,
        ],
        ["RENAME TO", `ALTER TYPE public."JobType" RENAME TO "JobTypeAlt"`],
        [
          "SET SCHEMA",
          `CREATE SCHEMA IF NOT EXISTS alt_s; ALTER TYPE public."JobType" SET SCHEMA alt_s`,
        ],
        ["OWNER TO", `ALTER TYPE public."JobType" OWNER TO ${quote(grantee)}`],
        ["COMMENT ON TYPE", `COMMENT ON TYPE public."JobType" IS 'fixture'`],
        ["DROP TYPE", `DROP TYPE public."JobType"`],
      ] as const)(
        "holds enum locks across the marker boundary against %s",
        async (_, sql) => {
          const database = await copy();
          const runId = randomUUID();
          await withDatabase(database, async (db) => {
            await withDatabase(database, async (other) => {
              const baselineCat = await db
                .query("BEGIN")
                .then(() => readCatalog(db, ["public"]))
                .finally(() => db.query("ROLLBACK"));
              let change: Awaited<ReturnType<typeof blocked>> | undefined;
              await move(
                db,
                async (stage, run) => {
                  if (stage === "Record rehearsal move marker") {
                    change = await blocked(other, sql);
                    const res = await run();
                    await assertHeldThenCancel(change);
                    return res;
                  }
                  return run();
                },
                "move",
                () => {},
                runId,
                expectedCrossingKeys,
              );
              expect(change?.waited).toBe(true);

              await db.query("BEGIN");
              const splitCat = await readSplitCatalog(db);
              await db.query("ROLLBACK");
              expect(matchesMoveMarker(splitCat, runId)).toBe(true);
              const comparable = splitCat.filter(
                (row) =>
                  row.kind !== "schema comment" || row.schema !== "mainnet",
              );
              expect(
                compareInventory(
                  publicCatalog(baselineCat),
                  publicCatalog(comparable),
                  false,
                ).every(({ pass }) => pass),
              ).toBe(true);
            });
          });
        },
      );

      it("refuses without writing when an enum's first label is renamed before the lock in both forward move and reversal", async () => {
        const forwardDb = await copy();
        await withDatabase(forwardDb, async (db) => {
          await withDatabase(forwardDb, async (other) => {
            const asOf = new Date();
            const beforeState = await publicState(db, asOf);
            const {
              rows: [{ labels: beforeLabels }],
            } = await db.query<{ labels: string[] }>(
              `SELECT array_agg(enumlabel::text ORDER BY enumsortorder) AS labels
               FROM pg_catalog.pg_enum WHERE enumtypid = 'public."JobType"'::regtype`,
            );
            await expect(
              move(
                db,
                async (stage, run) => {
                  if (stage === "Lock public catalog objects") {
                    await other.query(
                      `ALTER TYPE public."JobType" RENAME VALUE 'FREE' TO 'FREE_RENAMED'`,
                    );
                  }
                  return run();
                },
                "move",
                () => {},
                randomUUID(),
                expectedCrossingKeys,
              ),
            ).rejects.toThrow(
              "public.JobType is not the enum that was inventoried.",
            );
            const {
              rows: [{ labels }],
            } = await db.query<{ labels: string[] }>(
              `SELECT array_agg(enumlabel::text ORDER BY enumsortorder) AS labels
               FROM pg_catalog.pg_enum WHERE enumtypid = 'public."JobType"'::regtype`,
            );
            expect(labels).toEqual(["FREE_RENAMED", ...beforeLabels.slice(1)]);
            const committedOther = await publicState(other, asOf);
            expect(await publicState(db, asOf)).toEqual(committedOther);
            expect(committedOther).toEqual({
              ...beforeState,
              rows: [
                {
                  ...beforeState.rows[0],
                  job: {
                    ...beforeState.rows[0].job,
                    jobType: "FREE_RENAMED",
                  },
                },
              ],
            });
          });
        });

        const emptyEnumDb = await copy();
        await withDatabase(emptyEnumDb, async (db) => {
          await db.query("CREATE TYPE public.empty_enum AS ENUM ()");
          await expect(
            move(
              db,
              recordTiming([]),
              "move",
              () => {},
              randomUUID(),
              expectedCrossingKeys,
            ),
          ).rejects.toThrow("Enum public.empty_enum has no labels to pin.");
        });

        const reverseDb = await copy();
        const runId = randomUUID();
        await withDatabase(reverseDb, async (db) => {
          await db.query("SET search_path = pg_catalog");
          await move(
            db,
            recordTiming([]),
            "move",
            () => {},
            runId,
            expectedCrossingKeys,
          );
          await withDatabase(reverseDb, async (other) => {
            await expect(
              move(
                db,
                async (stage, run) => {
                  if (stage === "Lock split catalog objects") {
                    await other.query(
                      `ALTER TYPE mainnet."JobType" RENAME VALUE 'FREE' TO 'FREE_RENAMED'`,
                    );
                  }
                  return run();
                },
                "rollback",
                () => {},
                runId,
              ),
            ).rejects.toThrow(
              "mainnet.JobType is not the enum that was inventoried.",
            );
            const {
              rows: [{ labels }],
            } = await db.query<{ labels: string[] }>(
              `SELECT array_agg(enumlabel::text ORDER BY enumsortorder) AS labels
               FROM pg_catalog.pg_enum WHERE enumtypid = 'mainnet."JobType"'::regtype`,
            );
            expect(labels).not.toContain("FREE");
            expect(labels).toContain("FREE_RENAMED");
          });
        });
      });

      it.each([
        [
          "function COMMENT before relocation",
          "Create schemas",
          "COMMENT ON FUNCTION public.project_default_identifier(text, uuid) IS 'fixture'",
        ],
        [
          "moved index COMMENT at marker",
          "Record rehearsal move marker",
          `COMMENT ON INDEX public."Job_pkey" IS 'fixture'`,
        ],
        [
          "ledger index COMMENT at marker",
          "Record rehearsal move marker",
          "COMMENT ON INDEX public._prisma_migrations_pkey IS 'fixture'",
        ],
        [
          "ledger index RENAME at marker",
          "Record rehearsal move marker",
          "ALTER INDEX public._prisma_migrations_pkey RENAME TO migrations_pkey_alt",
        ],
        [
          "standalone sequence nextval",
          "Create schemas",
          "SELECT nextval('public.calendar_invalidation_revision_seq')",
        ],
        [
          "owned sequence nextval",
          "Create schemas",
          "SELECT nextval('public.table_change_sequence_seq')",
        ],
        [
          "extension DROP",
          "Record rehearsal move marker",
          "DROP EXTENSION unaccent",
        ],
      ] as const)(
        "makes concurrent %s wait until commit",
        async (_, triggerStage, sql) => {
          const database = await copy();
          await withDatabase(database, async (db) => {
            await withDatabase(database, async (other) => {
              let change: Awaited<ReturnType<typeof blocked>> | undefined;
              await move(
                db,
                async (stage, run) => {
                  if (stage === triggerStage) {
                    change = await blocked(other, sql);
                  }
                  return run();
                },
                "dry-run",
                () => {},
                randomUUID(),
                expectedCrossingKeys,
              );
              expect(change?.waited).toBe(true);
              await db.query("SELECT 1");
              await change?.statement.catch(() => {});
            });
          });
        },
      );

      it.each([
        ["DROP ledger", "DROP TABLE public._prisma_migrations"],
        [
          "UPDATE ledger row",
          "UPDATE public._prisma_migrations SET logs = 'fixture' WHERE id = (SELECT id FROM public._prisma_migrations LIMIT 1)",
        ],
        [
          "ACCESS SHARE on ledger heap",
          "BEGIN; LOCK TABLE ONLY public._prisma_migrations IN ACCESS SHARE MODE; COMMIT",
        ],
      ] as const)(
        "holds ACCESS EXCLUSIVE on public._prisma_migrations so concurrent %s waits",
        async (_, sql) => {
          for (const mode of ["move", "dry-run"] as const) {
            const database = await copy();
            await withDatabase(database, async (db) => {
              await withDatabase(database, async (other) => {
                const {
                  rows: [{ oid: beforeOid, digest: beforeDigest }],
                } = await db.query<{ oid: string; digest: string }>(`
                  SELECT 'public._prisma_migrations'::regclass::oid::text AS oid,
                    md5(jsonb_agg(to_jsonb(m) ORDER BY id)::text) AS digest
                  FROM public._prisma_migrations m
                `);
                let change: Awaited<ReturnType<typeof blocked>> | undefined;
                await move(
                  db,
                  async (stage, run) => {
                    if (stage === "Record rehearsal move marker") {
                      change = await blocked(other, sql);
                      const res = await run();
                      await assertHeldThenCancel(change);
                      return res;
                    }
                    return run();
                  },
                  mode,
                  () => {},
                  randomUUID(),
                  expectedCrossingKeys,
                );
                expect(change?.waited).toBe(true);
                const {
                  rows: [{ oid: afterOid, digest: afterDigest }],
                } = await db.query<{ oid: string; digest: string }>(`
                  SELECT 'public._prisma_migrations'::regclass::oid::text AS oid,
                    md5(jsonb_agg(to_jsonb(m) ORDER BY id)::text) AS digest
                  FROM public._prisma_migrations m
                `);
                expect({ oid: afterOid, digest: afterDigest }).toEqual({
                  oid: beforeOid,
                  digest: beforeDigest,
                });
              });
            });
          }
        },
      );

      it.each([
        ["move", "Validate source and resolve placement"],
        ["move", "Create schemas"],
        ["dry-run", "Create schemas"],
      ] as const)(
        "refuses in %s when an extra schema is created at %s before the final read",
        async (mode, triggerStage) => {
          const database = await copy();
          await withDatabase(database, async (db) => {
            const asOf = new Date();
            const before = await publicState(db, asOf);
            await expect(
              move(
                db,
                async (stage, run) => {
                  if (stage === triggerStage) {
                    await withDatabase(database, (other) =>
                      other.query("CREATE SCHEMA extra_in_window"),
                    );
                  }
                  return run();
                },
                mode,
                () => {},
                randomUUID(),
                expectedCrossingKeys,
              ),
            ).rejects.toThrow(/Expected schemas .*\. Found .*extra_in_window/);
            await db.query("DROP SCHEMA extra_in_window RESTRICT");
            expect(await publicState(db, asOf)).toEqual(before);
          });
        },
      );

      it("reports post-final-read public schema comment and extension comment drift after commit", async () => {
        const database = await copy();
        const directory = join(
          output,
          `class2_comments_${randomBytes(4).toString("hex")}`,
        );
        const exit = await executeRehearsal(
          "run",
          database,
          directory,
          (db, time, mode, log, runId, keys) =>
            move(
              db,
              async (stage, run) => {
                const res = await time(stage, run);
                if (stage === "Record rehearsal move marker") {
                  await withDatabase(database, (other) =>
                    other.query(`
                      COMMENT ON SCHEMA public IS 'fixture_comment';
                      COMMENT ON EXTENSION unaccent IS 'fixture_ext_comment'
                    `),
                  );
                }
                return res;
              },
              mode,
              log,
              runId,
              keys,
            ),
        );
        expect(exit).toBe(1);
        const report = await readFile(join(directory, "report.md"), "utf8");
        expect(report).toContain("schema comment public | FAIL");
        expect(report).toContain("extension public.unaccent | FAIL");
      });
    });
  },
);
