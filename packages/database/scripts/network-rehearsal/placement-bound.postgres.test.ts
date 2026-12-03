import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { quote, RehearsalError } from "./catalog.js";
import { admitDestination } from "./destination.js";
import {
  boundCounts,
  heapFilenodes,
  inventory,
  lockRelations,
  lockSchemas,
  membership,
  wipeWitness,
} from "./placement.js";

const databaseUrl = process.env.NETWORK_REHEARSAL_TEST_DATABASE_URL;
// Measured locally at load 24: the slowest case 0.4 s, the setup hook under
// 1 s. The limits leave room for CI's slower runner.
const timeout = 30_000;
const hookTimeout = 120_000;

const table = (schema: string, name: string) =>
  ({ schema, name }) as Parameters<typeof inventory>[1][number];
const targets = [
  table("preprod", "c"),
  table("preprod", "empty"),
  table("preprod", "p"),
];
const kept = [
  table("mainnet", "c"),
  table("mainnet", "p"),
  table("shared", "sync_metadata"),
  table("shared", "Lock"),
  table("public", "anchor"),
];
const untouched = {
  mainnet: [{ id: "sentinel", note: "mainnet" }],
  pause: [{ key: "network-pause:preprod", cursorId: "paused" }],
  receipts: 0,
};

describe.skipIf(!databaseUrl)("bound placement checks", { timeout }, () => {
  const prefix = `bound_${randomBytes(5).toString("hex")}`;
  const [tiny, reader] = [`${prefix}_tiny`, `${prefix}_reader`];
  const databases = new Set<string>();
  const clients = new Set<Client>();
  let config: ReturnType<typeof admitDestination>["pgConfig"];
  let admin: Client;

  async function connect(database: string) {
    const db = new Client({ ...config, database });
    await db.connect();
    clients.add(db);
    return db;
  }

  async function copy(source = tiny) {
    const database = `${prefix}_${randomBytes(4).toString("hex")}`;
    await admin.query(
      `CREATE DATABASE ${quote(database)} TEMPLATE ${quote(source)}`,
    );
    databases.add(database);
    return database;
  }

  beforeAll(async () => {
    const { hostname, port } = new URL(databaseUrl!);
    ({ pgConfig: config } = admitDestination(
      "rehearsal",
      "shared",
      {
        NETWORK_REHEARSAL_URL: databaseUrl,
        DATABASE_SCHEMA_SHARED: "shared",
        DATABASE_SCHEMA_MAINNET: "mainnet",
        DATABASE_SCHEMA_PREPROD: "preprod",
      },
      [hostname, `${hostname}:${port || 5432}`],
    ));
    admin = new Client({ ...config, database: "postgres" });
    await admin.connect();
    await admin.query(`CREATE ROLE ${quote(reader)}`);
    await admin.query(`CREATE DATABASE ${quote(tiny)} TEMPLATE template0`);
    databases.add(tiny);
    const db = await connect(tiny);
    await db.query(`
      CREATE SCHEMA shared; CREATE SCHEMA mainnet; CREATE SCHEMA preprod;
      CREATE TABLE public.anchor (run text);
      CREATE TABLE shared.sync_metadata (key text PRIMARY KEY, "cursorId" text);
      CREATE TABLE shared."Lock" (key text PRIMARY KEY);
      CREATE TABLE mainnet.p (id text PRIMARY KEY, note text);
      CREATE TABLE mainnet.c (id text PRIMARY KEY, "pId" text REFERENCES mainnet.p);
      CREATE TABLE preprod.p (LIKE mainnet.p INCLUDING ALL);
      CREATE TABLE preprod.c (id text PRIMARY KEY, "pId" text REFERENCES preprod.p);
      CREATE TABLE preprod.empty (id serial PRIMARY KEY, note text);
      CREATE TABLE preprod.loose (note text);
      INSERT INTO mainnet.p VALUES ('sentinel', 'mainnet');
      INSERT INTO mainnet.c VALUES ('sentinel', 'sentinel');
      INSERT INTO preprod.p VALUES ('a', 'x'), ('b', 'x'), ('c', NULL);
      INSERT INTO preprod.c VALUES ('a', 'a');
      INSERT INTO preprod.loose VALUES (NULL);
      INSERT INTO shared.sync_metadata VALUES ('network-pause:preprod', 'paused');
      SELECT nextval('preprod.empty_id_seq');
      GRANT USAGE ON SCHEMA shared, mainnet, preprod TO ${quote(reader)};
      GRANT SELECT ON ALL TABLES IN SCHEMA public, shared, mainnet, preprod TO ${quote(reader)};
    `);
    await db.end();
  }, hookTimeout);

  afterEach(async () => {
    for (const db of clients) await db.end().catch(() => {});
    clients.clear();
    for (const database of databases) {
      if (database === tiny) continue;
      await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
      databases.delete(database);
    }
  });

  afterAll(async () => {
    try {
      for (const database of databases)
        await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
      await admin.query(`DROP ROLE IF EXISTS ${quote(reader)}`);
    } finally {
      await admin?.end();
    }
  }, hookTimeout);

  // A real signal, not a delay: true once PostgreSQL shows the statement's
  // backend waiting for a lock, false if the statement ended without waiting.
  async function blocked(db: Client, sql: string) {
    const { rows } = await db.query("SELECT pg_backend_pid() AS pid");
    let settled = false;
    const statement = db.query(sql).finally(() => {
      settled = true;
    });
    statement.catch(() => {});
    while (!settled) {
      const waiting = await admin.query(
        "SELECT FROM pg_catalog.pg_locks WHERE pid = $1 AND NOT granted",
        [rows[0].pid],
      );
      if (waiting.rowCount) return { waited: true, statement };
    }
    return { waited: false, statement };
  }

  const sentinels = async (db: Client, mainnet = "mainnet") =>
    (
      await db.query(`SELECT
        (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM ${mainnet}.p t) AS mainnet,
        (SELECT jsonb_agg(to_jsonb(t)) FROM shared.sync_metadata t) AS pause,
        (SELECT count(*)::int FROM public.anchor) AS receipts`)
    ).rows[0];

  async function record(db: Client) {
    await db.query("BEGIN");
    const namespaces = await lockSchemas(db);
    const relations = await inventory(db, [...targets, ...kept]);
    const members = await membership(db, namespaces);
    await db.query("COMMIT");
    return { namespaces, relations, members };
  }

  it("refuses the old public layout before reading a table", async () => {
    const db = await connect(new URL(databaseUrl!).pathname.slice(1));
    await db.query("BEGIN");
    await expect(lockSchemas(db)).rejects.toThrow(
      "Schema shared cannot be bound",
    );
  });

  it("Prior schema swap refuses before access", async () => {
    const db = await connect(await copy());
    const { namespaces } = await record(db);
    await db.query(`ALTER SCHEMA mainnet RENAME TO spare;
      ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA spare RENAME TO preprod`);
    await db.query("BEGIN");
    await expect(lockSchemas(db, namespaces)).rejects.toThrow(RehearsalError);
    await db.query("ROLLBACK");
    expect(await sentinels(db, "preprod")).toEqual(untouched);
  });

  it.each([
    ["public", "owner", "COMMIT", "ALTER SCHEMA public RENAME TO moved"],
    ["shared", "reader", "ROLLBACK", "ALTER SCHEMA shared RENAME TO moved"],
    ["mainnet", "owner", "disconnect", "ALTER SCHEMA mainnet RENAME TO moved"],
    ["preprod", "reader", "COMMIT", "DROP SCHEMA preprod CASCADE"],
  ])(
    "Rename or drop during use waits through completion: %s, held by the %s until %s",
    async (schema, holder, release, ddl) => {
      const database = await copy();
      const [a, b] = [await connect(database), await connect(database)];
      await a.query(
        holder === "reader"
          ? `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL ROLE ${quote(reader)}`
          : "BEGIN",
      );
      const namespaces = await lockSchemas(a);
      const change = await blocked(b, ddl);
      expect(change.waited).toBe(true);
      // The use: the same namespaces, still under their names.
      expect(await lockSchemas(a, namespaces)).toEqual(namespaces);
      await (release === "disconnect" ? a.end() : a.query(release));
      await change.statement;
      const { rowCount } = await b.query(
        "SELECT FROM pg_catalog.pg_namespace WHERE nspname = $1",
        [schema],
      );
      expect(rowCount).toBe(0);
    },
  );

  it("a table lock alone lets the schema rename commit", async () => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    await a.query("BEGIN; LOCK TABLE mainnet.p IN ACCESS EXCLUSIVE MODE");
    const change = await blocked(b, "ALTER SCHEMA mainnet RENAME TO moved");
    expect(change.waited).toBe(false);
  });

  it("Restoring the names cannot mask the wrong write", async () => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    await a.query("BEGIN");
    await lockSchemas(a);
    const [target] = await inventory(a, [table("preprod", "p")]);
    await lockRelations(a, [target], "ROW EXCLUSIVE");
    // Mainnet's heap under Preprod's name for the length of the write.
    const swap = await blocked(
      b,
      "ALTER SCHEMA preprod RENAME TO spare; ALTER SCHEMA mainnet RENAME TO preprod",
    );
    expect(swap.waited).toBe(true);
    const { rows } = await a.query(
      "INSERT INTO preprod.p VALUES ('written', NULL) RETURNING tableoid::text AS oid",
    );
    expect(rows[0].oid).toBe(target.oid);
    await a.query("COMMIT");
    await swap.statement;
    await b.query(
      "ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA spare RENAME TO preprod",
    );
    expect(await sentinels(b)).toEqual(untouched);
    expect(
      (await b.query("SELECT FROM preprod.p WHERE id = 'written'")).rowCount,
    ).toBe(1);
  });

  it("Identical heaps exchanged within unchanged namespaces refuse", async () => {
    const db = await connect(await copy());
    const was = await record(db);
    await db.query(`ALTER TABLE mainnet.p SET SCHEMA public;
      ALTER TABLE preprod.p SET SCHEMA mainnet; ALTER TABLE public.p SET SCHEMA preprod`);
    await db.query("BEGIN");
    const namespaces = await lockSchemas(db, was.namespaces);
    const now = await membership(db, namespaces);
    expect([now.public, now.shared]).toEqual([
      was.members.public,
      was.members.shared,
    ]);
    expect(now.mainnet).not.toBe(was.members.mainnet);
    expect(now.preprod).not.toBe(was.members.preprod);
    await expect(
      lockRelations(db, was.relations, "ACCESS SHARE"),
    ).rejects.toThrow("is not the relation that was inventoried");
    await db.query("ROLLBACK");
    expect(await sentinels(db, "preprod")).toEqual(untouched);
  });

  it("Ordinary rewrites retain placement", async () => {
    const db = await connect(await copy());
    const was = await record(db);
    const before = await heapFilenodes(db, was.relations);
    await db.query("VACUUM FULL mainnet.p");
    await db.query("CLUSTER preprod.p USING p_pkey");
    await db.query("BEGIN");
    const namespaces = await lockSchemas(db, was.namespaces);
    await lockRelations(db, was.relations, "ACCESS SHARE");
    expect(await membership(db, namespaces)).toEqual(was.members);
    const after = await heapFilenodes(db, was.relations);
    const rewritten = was.relations.filter(
      ({ oid }) => before.get(oid) !== after.get(oid),
    );
    expect(rewritten.map(({ schema, name }) => `${schema}.${name}`)).toEqual([
      "preprod.p",
      "mainnet.p",
    ]);
  });

  it("Catalog snapshot and later table lock must name the same relation", async () => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    await a.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await lockSchemas(a);
    const snapshot = await inventory(a, [table("preprod", "empty")]);
    await b.query(`DROP TABLE preprod.empty;
      CREATE TABLE preprod.empty (id serial PRIMARY KEY, note text)`);
    await expect(lockRelations(a, snapshot, "ACCESS SHARE")).rejects.toThrow(
      "is not the relation that was inventoried",
    );
    // The snapshot still shows the dropped table; only the live lock tells.
    expect(await inventory(a, [table("preprod", "empty")])).toEqual(snapshot);
  });

  it("Empty and hidden rows have different outcomes", async () => {
    const db = await connect(tiny);
    await db.query("BEGIN");
    await lockSchemas(db);
    const [p, empty, loose] = await inventory(db, [
      table("preprod", "p"),
      table("preprod", "empty"),
      table("preprod", "loose"),
    ]);
    expect(await boundCounts(db, empty)).toEqual([]);
    expect(await boundCounts(db, p, "r.id = $1", ["none"])).toEqual([]);
    expect(await boundCounts(db, loose)).toEqual([{ key: null, count: 1 }]);
    expect(await boundCounts(db, p)).toEqual([{ key: null, count: 3 }]);
    expect(await boundCounts(db, p, "true", [], "r.note")).toEqual([
      { key: "x", count: 2 },
      { key: null, count: 1 },
    ]);
    expect(await boundCounts(db, empty, "true", [], "r.id")).toEqual([]);
    // The same names with the rows out of sight: a zero would read as empty.
    await db.query(`ALTER TABLE preprod.loose RENAME TO loose_rows;
      CREATE TABLE preprod.loose (note text);
      ALTER TABLE preprod.p RENAME TO p_rows;
      CREATE VIEW preprod.p AS SELECT * FROM preprod.p_rows WHERE false`);
    await expect(boundCounts(db, loose)).rejects.toThrow(RehearsalError);
    await expect(boundCounts(db, p)).rejects.toThrow();
  });

  it.each([
    [
      "row security",
      "has row security",
      "ALTER TABLE preprod.p ENABLE ROW LEVEL SECURITY",
    ],
    [
      "forced row security",
      "has row security",
      "ALTER TABLE preprod.p FORCE ROW LEVEL SECURITY",
    ],
    [
      "a rule",
      "has a rule",
      "CREATE RULE keep AS ON DELETE TO preprod.p DO INSTEAD NOTHING",
    ],
    [
      "a filtered view over the pause control",
      "is not an ordinary table",
      `ALTER TABLE shared.sync_metadata RENAME TO real;
       CREATE VIEW shared.sync_metadata AS SELECT * FROM shared.real WHERE false`,
    ],
    [
      "a filtered view over the lock control",
      "is not an ordinary table",
      `ALTER TABLE shared."Lock" RENAME TO real;
       CREATE VIEW shared."Lock" AS SELECT * FROM shared.real WHERE false`,
    ],
    [
      "a child in another schema",
      "has an inheritance or partition edge",
      "CREATE TABLE mainnet.kid () INHERITS (preprod.p)",
    ],
    [
      "a parent in another schema",
      "has an inheritance or partition edge",
      "ALTER TABLE preprod.p INHERIT mainnet.p",
    ],
    [
      "a partitioned table",
      "is not an ordinary table",
      `DROP TABLE preprod.empty;
       CREATE TABLE preprod.empty (id int, note text) PARTITION BY LIST (id)`,
    ],
    [
      "a partition",
      "has an inheritance or partition edge",
      `CREATE TABLE public.whole (id int, note text) PARTITION BY LIST (id);
       DROP TABLE preprod.empty;
       CREATE TABLE preprod.empty PARTITION OF public.whole DEFAULT`,
    ],
    [
      "an unlogged table",
      "is not permanent",
      "ALTER TABLE preprod.empty SET UNLOGGED",
    ],
    [
      "a changed column",
      "is not the relation that was inventoried",
      "ALTER TABLE preprod.p ALTER COLUMN note TYPE varchar",
    ],
    [
      "an added tag column",
      "is not the relation that was inventoried",
      "ALTER TABLE preprod.p ADD COLUMN network text",
    ],
  ])(
    "Wipe set cannot include descendants or outside references: %s",
    async (_, refusal, ddl) => {
      const db = await connect(tiny);
      const was = await record(db);
      await db.query("BEGIN");
      await db.query(ddl);
      await lockSchemas(db, was.namespaces);
      await expect(
        lockRelations(db, was.relations, "ACCESS SHARE"),
      ).rejects.toThrow(refusal);
      await db.query("ROLLBACK");
      expect(await sentinels(db)).toEqual(untouched);
    },
  );

  it("Wipe witnesses distinguish intended heaps even for zero rows", async () => {
    const db = await connect(await copy());
    const wipe = async (truncate: string, cleanup: string, setup = "") => {
      await db.query("BEGIN");
      try {
        await db.query(setup);
        await lockSchemas(db);
        const wiped = await inventory(db, targets);
        const others = await inventory(db, kept);
        await lockRelations(db, wiped, "ACCESS EXCLUSIVE");
        const before = await heapFilenodes(db, [...wiped, ...others]);
        await db.query(`TRUNCATE ${truncate} CONTINUE IDENTITY RESTRICT`);
        await db.query(`DELETE FROM ONLY ${cleanup} WHERE key = 'absent'`);
        await db.query("INSERT INTO public.anchor VALUES ('receipt')");
        const written = others.filter(({ name }) =>
          ["sync_metadata", "anchor"].includes(name),
        );
        await wipeWitness(db, before, wiped, written);
        await db.query("COMMIT");
        return { wiped, others, before };
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    };
    const preprod = "ONLY preprod.c, ONLY preprod.empty, ONLY preprod.p";
    // Each refusal has one witness that tells: a cleanup on the other shared
    // heap changes no heap, so only its lock does; a target left out keeps
    // its lock, so only its heap does. Then a misbound target, and an outside
    // reference PostgreSQL refuses itself.
    await expect(wipe(preprod, 'shared."Lock"')).rejects.toThrow(
      "The cleanup did not lock exactly its tables",
    );
    await expect(
      wipe("ONLY preprod.c, ONLY preprod.empty", "shared.sync_metadata"),
    ).rejects.toThrow("preprod.p was not given a new heap");
    await expect(
      wipe("ONLY mainnet.c, ONLY mainnet.p", "shared.sync_metadata"),
    ).rejects.toThrow(RehearsalError);
    await expect(
      wipe(
        preprod,
        "shared.sync_metadata",
        "CREATE TABLE mainnet.outside (id text REFERENCES preprod.p)",
      ),
    ).rejects.toThrow();
    expect(await sentinels(db)).toEqual(untouched);
    expect(await boundCounts(db, (await inventory(db, targets))[2])).toEqual([
      { key: null, count: 3 },
    ]);

    const { wiped, others, before } = await wipe(
      preprod,
      "shared.sync_metadata",
    );
    const after = await heapFilenodes(db, [...wiped, ...others]);
    for (const { oid } of wiped) {
      expect(after.get(oid)).toBeTruthy();
      expect(after.get(oid)).not.toBe(before.get(oid));
    }
    for (const { oid } of others) expect(after.get(oid)).toBe(before.get(oid));
    for (const relation of wiped)
      expect(await boundCounts(db, relation)).toEqual([]);
    expect(await sentinels(db)).toEqual({ ...untouched, receipts: 1 });
    expect(
      (await db.query("SELECT nextval('preprod.empty_id_seq')::int AS next"))
        .rows[0].next,
    ).toBe(2);
  });
});
