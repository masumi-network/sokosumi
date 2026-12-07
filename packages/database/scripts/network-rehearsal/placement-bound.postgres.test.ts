import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { buildAssetSplit } from "./__tests__/__fixtures__/trigger-delta.js";
import {
  digest,
  mainnetCatalogPath,
  qualified,
  quote,
  RehearsalError,
  readCatalog,
  userSchemas,
} from "./catalog.js";
import { sequenceChecksum } from "./checks.js";
import { admitDestination } from "./destination.js";
import { move } from "./move.js";
import {
  boundCounts,
  inventory,
  lockRelations,
  lockSchemas,
  membership,
  placementSchemas,
  refuseOutsideReferences,
} from "./placement.js";
import { withPlacement } from "./placement-session.js";
import {
  advance,
  createRecord,
  type MoveDelta,
  placementRecord,
  readPlacement,
} from "./record.js";

const databaseUrl = process.env.NETWORK_REHEARSAL_TEST_DATABASE_URL;
// Measured locally at load 24: the slowest case 0.4 s, the setup hook under
// 1 s. The limits leave room for CI's slower runner.
// The subset, sequence and view cases also measured under one second each.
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
  // Preprod's own ledger stays: it is no wipe target.
  table("preprod", "ledger"),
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
      CREATE TABLE preprod.ledger (migration text);
      CREATE TABLE mainnet.extra (id text);
      INSERT INTO preprod.ledger VALUES ('applied');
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
    if (!admin) return;
    try {
      for (const database of databases)
        await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
      await admin.query(`DROP ROLE IF EXISTS ${quote(reader)}`);
    } finally {
      await admin.end();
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

  const sentinels = async (db: Client, mainnet = "mainnet") =>
    (
      await db.query(`SELECT
        (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM ${mainnet}.p t) AS mainnet,
        (SELECT jsonb_agg(to_jsonb(t)) FROM shared.sync_metadata t) AS pause,
        (SELECT count(*)::int FROM public.anchor) AS receipts`)
    ).rows[0];

  // The only transaction the checks accept: read committed, row security off.
  const begin = (db: Client, mode = "") =>
    db.query(`BEGIN ${mode}; SET LOCAL row_security = off`);
  const asReader = async (db: Client) => {
    await begin(db, "READ ONLY");
    await db.query(`SET LOCAL ROLE ${quote(reader)}`);
  };
  const fresh = async (db: Client, name: string) =>
    (await db.query(`SELECT count(*)::int AS count FROM ONLY ${name}`)).rows[0]
      .count;

  // Which heap an OID has now: shows that a rewrite took place.
  const filenodes = async (db: Client, relations: { oid: string }[]) =>
    new Map(
      (
        await db.query<{ oid: string; filenode: string }>(
          `SELECT oid::text, relfilenode::text AS filenode FROM pg_catalog.pg_class
           WHERE oid = ANY($1::oid[])`,
          [relations.map(({ oid }) => oid)],
        )
      ).rows.map(({ oid, filenode }) => [oid, filenode]),
    );

  async function record(db: Client) {
    await begin(db);
    const namespaces = await lockSchemas(db);
    const relations = await inventory(db, [...targets, ...kept]);
    const members = await membership(db, namespaces);
    await db.query("COMMIT");
    return { namespaces, relations, members };
  }

  it("refuses the old public layout before reading a table", async () => {
    const db = await connect(new URL(databaseUrl!).pathname.slice(1));
    await begin(db);
    await expect(lockSchemas(db)).rejects.toThrow(
      "Schema shared cannot be bound",
    );
  });

  it("holds the public namespace alone until the transaction ends", async () => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    await begin(a);
    const namespaces = await lockSchemas(a, undefined, ["public"]);
    expect(Object.keys(namespaces)).toEqual(["public"]);
    const change = await blocked(b, "ALTER SCHEMA public RENAME TO moved");
    try {
      expect(change.waited).toBe(true);
      expect(await lockSchemas(a, namespaces, ["public"])).toEqual(namespaces);
    } finally {
      await a.query("ROLLBACK");
      await change.statement;
    }
  });

  it.each([
    "DROP SEQUENCE preprod.empty_id_seq",
    "ALTER SEQUENCE preprod.empty_id_seq RENAME TO moved",
    "ALTER SEQUENCE preprod.empty_id_seq SET SCHEMA shared",
  ])("holds a sequence through concurrent DDL: %s", async (ddl) => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    await a.query(
      "ALTER SEQUENCE preprod.empty_id_seq OWNED BY NONE; ALTER TABLE preprod.empty ALTER COLUMN id DROP DEFAULT",
    );
    await begin(a);
    await lockSchemas(a);
    const relations = await inventory(a, [
      { schema: "preprod", name: "empty_id_seq", kind: "sequence" },
    ]);
    const [sequence] = await lockRelations(a, relations, "ACCESS EXCLUSIVE");
    await expect(boundCounts(a, sequence)).rejects.toThrow(
      "is not an ordinary table",
    );
    const change = await blocked(b, ddl);
    try {
      expect(change.waited).toBe(true);
    } finally {
      await a.query("ROLLBACK");
      await change.statement;
    }
  });

  it("refuses a view with an extra rule", async () => {
    const db = await connect(tiny);
    await begin(db);
    await db.query(
      "CREATE VIEW public.visible AS SELECT note FROM mainnet.p; CREATE RULE skip_delete AS ON DELETE TO public.visible DO INSTEAD NOTHING",
    );
    await expect(
      inventory(db, [{ schema: "public", name: "visible", kind: "view" }]),
    ).rejects.toThrow("public.visible has a rule");
    await db.query("ROLLBACK");
    expect(await sentinels(db)).toEqual(untouched);
  });

  it("Prior schema swap refuses before access", async () => {
    const db = await connect(await copy());
    const { namespaces } = await record(db);
    await db.query(`ALTER SCHEMA mainnet RENAME TO spare;
      ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA spare RENAME TO preprod`);
    await begin(db);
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
      await (holder === "reader" ? asReader(a) : begin(a));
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
    await begin(a);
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
    await begin(db);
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
    const before = await filenodes(db, was.relations);
    await db.query("VACUUM FULL mainnet.p");
    await db.query("CLUSTER preprod.p USING p_pkey");
    // A rewriting ALTER TABLE that keeps the column's type.
    await db.query(
      "ALTER TABLE preprod.empty ALTER COLUMN note TYPE text USING note || ''",
    );
    await begin(db);
    const namespaces = await lockSchemas(db, was.namespaces);
    await lockRelations(db, was.relations, "ACCESS SHARE");
    expect(await membership(db, namespaces)).toEqual(was.members);
    const after = await filenodes(db, was.relations);
    const rewritten = was.relations.filter(
      ({ oid }) => before.get(oid) !== after.get(oid),
    );
    expect(rewritten.map(({ schema, name }) => `${schema}.${name}`)).toEqual([
      "preprod.empty",
      "preprod.p",
      "mainnet.p",
    ]);
  });

  it("Catalog snapshot and later table lock must name the same relation", async () => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    await begin(a, "READ ONLY");
    await lockSchemas(a);
    const snapshot = await inventory(a, [table("preprod", "empty")]);
    await b.query(`DROP TABLE preprod.empty;
      CREATE TABLE preprod.empty (id serial PRIMARY KEY, note text)`);
    await expect(lockRelations(a, snapshot, "ACCESS SHARE")).rejects.toThrow(
      "is not the relation that was inventoried",
    );
  });

  // An earlier transaction's inventory of a heap with no key, trigger or
  // child: no fingerprint of its edges can tell for it.
  const earlier = async (db: Client) => {
    await begin(db);
    await lockSchemas(db);
    const found = await inventory(db, [table("mainnet", "extra")]);
    await db.query("COMMIT");
    return found;
  };

  it("An earlier inventory refuses once its schema is another namespace", async () => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    const was = await record(b);
    const found = await earlier(b);
    // Every table under its old name, in a namespace that took the old name.
    await b.query(`CREATE SCHEMA fresh;
      ALTER TABLE mainnet.c SET SCHEMA fresh; ALTER TABLE mainnet.p SET SCHEMA fresh;
      ALTER TABLE mainnet.extra SET SCHEMA fresh;
      DROP SCHEMA mainnet; ALTER SCHEMA fresh RENAME TO mainnet;
      GRANT USAGE ON SCHEMA mainnet TO ${quote(reader)}`);
    await asReader(a);
    const namespaces = await lockSchemas(a);
    expect(namespaces.mainnet).not.toBe(was.namespaces.mainnet);
    await expect(lockRelations(a, found, "ACCESS SHARE")).rejects.toThrow(
      "is not the relation that was inventoried",
    );
    await a.query("ROLLBACK");
    // What a binding returns is what it read under its locks.
    await asReader(a);
    await lockSchemas(a);
    const [bound] = await lockRelations(
      a,
      await inventory(a, found),
      "ACCESS SHARE",
    );
    expect(bound).toMatchObject({
      oid: found[0].oid,
      namespace: namespaces.mainnet,
      locked: "ACCESS SHARE",
    });
    expect(bound).not.toHaveProperty("held");
  });

  it("An earlier inventory refuses once the catalog gives another row type", async () => {
    const db = await connect(await copy());
    const found = await earlier(db);
    await begin(db);
    // No DDL changes a living table's row type: only a catalog write can.
    await db.query(`UPDATE pg_catalog.pg_class SET reltype = 'preprod.loose'::regtype
      WHERE oid = 'mainnet.extra'::regclass`);
    await lockSchemas(db);
    await expect(lockRelations(db, found, "ACCESS SHARE")).rejects.toThrow(
      "is not the relation that was inventoried",
    );
  });

  it("refuses a lock that was acknowledged and not taken", async () => {
    const db = await connect(tiny);
    await begin(db);
    await lockSchemas(db);
    const found = await inventory(db, [
      table("preprod", "c"),
      table("preprod", "p"),
    ]);
    // The other target is locked in the same mode: only the relation tells.
    const faulty = new Proxy(db, {
      get: (target, key) =>
        key === "query"
          ? (...query: Parameters<Client["query"]>) =>
              String(query[0]).startsWith('LOCK TABLE ONLY "preprod"."p"')
                ? Promise.resolve({ rows: [] })
                : target.query(...query)
          : Reflect.get(target, key),
    });
    await expect(lockRelations(faulty, found, "ACCESS SHARE")).rejects.toThrow(
      "is not the relation that was inventoried",
    );
  });

  it("A rewrite between inventory and lock leaves the count a fresh session's", async () => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    await asReader(a);
    await lockSchemas(a);
    const found = await inventory(a, [table("preprod", "loose")]);
    // Same columns, same OID, same row type, a new heap.
    const before = await filenodes(b, found);
    await b.query(
      "ALTER TABLE preprod.loose ALTER COLUMN note TYPE text USING note || ''",
    );
    expect(await filenodes(b, found)).not.toEqual(before);
    const [loose] = await lockRelations(a, found, "ACCESS SHARE");
    expect(await boundCounts(a, loose)).toEqual([
      { key: null, count: await fresh(b, "preprod.loose") },
    ]);
    expect(await fresh(b, "preprod.loose")).toBe(1);
  });

  it("Row security committed after the schema locks refuses", async () => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    const was = await record(b);
    await asReader(a);
    await lockSchemas(a);
    await b.query(`CREATE POLICY hide ON preprod.p USING (false);
      ALTER TABLE preprod.p ENABLE ROW LEVEL SECURITY;
      ALTER TABLE preprod.p FORCE ROW LEVEL SECURITY`);
    await expect(inventory(a, [table("preprod", "p")])).rejects.toThrow(
      "preprod.p has row security",
    );
    await expect(
      lockRelations(a, was.relations, "ACCESS SHARE"),
    ).rejects.toThrow("preprod.p has row security");
    expect(await fresh(b, "preprod.p")).toBe(3);
  });

  it.each(["REPEATABLE READ", "SERIALIZABLE"])(
    "refuses %s: its snapshot can predate the locks",
    async (isolation) => {
      const db = await connect(tiny);
      const was = await record(db);
      await begin(db, `ISOLATION LEVEL ${isolation} READ ONLY`);
      for (const call of [
        () => lockSchemas(db),
        () => inventory(db, targets),
        () => lockRelations(db, was.relations, "ACCESS SHARE"),
        () => membership(db, was.namespaces),
        () => refuseOutsideReferences(db, was.relations),
        () => boundCounts(db, { ...was.relations[0], locked: "ACCESS SHARE" }),
      ])
        await expect(call()).rejects.toThrow("READ COMMITTED only");
    },
  );

  it("refuses a transaction that row security could filter", async () => {
    const db = await connect(tiny);
    await db.query("BEGIN; SET LOCAL row_security = on");
    await expect(lockSchemas(db)).rejects.toThrow("row_security = off");
  });

  it("refuses schema locks that end with their statement", async () => {
    const db = await connect(tiny);
    await db.query("SET row_security = off");
    await expect(lockSchemas(db)).rejects.toThrow(
      "Schema public has no granted lock witness",
    );
  });

  it("refuses relation locks without schema locks, and SQL in place of a name", async () => {
    const db = await connect(tiny);
    const { relations } = await record(db);
    const p = relations[2];
    await begin(db);
    await expect(lockRelations(db, [p], "ACCESS SHARE")).rejects.toThrow(
      "is not the relation that was inventoried",
    );
    await db.query("ROLLBACK");
    await begin(db);
    await lockSchemas(db);
    await expect(
      lockRelations(db, [p], "SHARE; DROP TABLE preprod.p" as "ACCESS SHARE"),
    ).rejects.toThrow("Unsupported lock mode");
    const [locked] = await lockRelations(db, [p], "ACCESS SHARE");
    expect(await boundCounts(db, locked)).toEqual([{ key: null, count: 3 }]);
    // A column is one quoted identifier: this one does not exist.
    await expect(
      boundCounts(db, locked, { where: { "id IS NOT NULL OR r.id": "a" } }),
    ).rejects.toThrow("preprod.p cannot be counted");
  });

  it("Empty and hidden rows have different outcomes", async () => {
    const db = await connect(tiny);
    await begin(db);
    await lockSchemas(db);
    const [p, empty, loose] = await lockRelations(
      db,
      await inventory(db, [
        table("preprod", "p"),
        table("preprod", "empty"),
        table("preprod", "loose"),
      ]),
      "ACCESS SHARE",
    );
    expect(await boundCounts(db, empty)).toEqual([]);
    expect(await boundCounts(db, p, { where: { id: "none" } })).toEqual([]);
    expect(await boundCounts(db, p, { where: { id: "a", note: "x" } })).toEqual(
      [{ key: null, count: 1 }],
    );
    expect(await boundCounts(db, loose)).toEqual([{ key: null, count: 1 }]);
    expect(await boundCounts(db, p)).toEqual([{ key: null, count: 3 }]);
    expect(await boundCounts(db, p, { by: "note" })).toEqual([
      { key: "x", count: 2 },
      { key: null, count: 1 },
    ]);
    expect(await boundCounts(db, empty, { by: "id" })).toEqual([]);
    // The same names with the rows out of sight: a zero would read as empty.
    await db.query(`ALTER TABLE preprod.loose RENAME TO loose_rows;
      CREATE TABLE preprod.loose (note text);
      ALTER TABLE preprod.p RENAME TO p_rows;
      CREATE VIEW preprod.p AS SELECT * FROM preprod.p_rows WHERE false`);
    await expect(boundCounts(db, loose)).rejects.toThrow(
      "did not return its own row type",
    );
    await expect(boundCounts(db, p)).rejects.toThrow(RehearsalError);
  });

  // What ACCESS SHARE does not hold is read again by every count.
  it.for([
    ["a child", "CREATE TABLE mainnet.kid () INHERITS (preprod.p)", true],
    [
      "an inbound foreign key",
      "CREATE TABLE mainnet.outside (id text REFERENCES preprod.p)",
      true,
    ],
    [
      "a trigger",
      `CREATE TRIGGER late BEFORE UPDATE ON preprod.p FOR EACH ROW
         EXECUTE FUNCTION suppress_redundant_updates_trigger()`,
      true,
    ],
    [
      // PostgreSQL 18: a key without the triggers an enforced one brings.
      "an unenforced inbound foreign key",
      "CREATE TABLE mainnet.outside (id text REFERENCES preprod.p NOT ENFORCED)",
      true,
    ],
    ["a new table in the schema", "CREATE TABLE preprod.late (id int)", false],
  ] as const)(
    "%s commits under ACCESS SHARE and the next count refuses",
    async ([name, ddl, exclusiveHolds], { skip }) => {
      for (const mode of ["ACCESS SHARE", "ACCESS EXCLUSIVE"] as const) {
        const database = await copy();
        const [a, b] = [await connect(database), await connect(database)];
        const {
          rows: [{ server_version_num: version }],
        } = await a.query("SHOW server_version_num");
        skip(name.startsWith("an unenforced") && Number(version) < 180000);
        await (mode === "ACCESS SHARE" ? asReader(a) : begin(a));
        await lockSchemas(a);
        const [p] = await lockRelations(
          a,
          await inventory(a, [table("preprod", "p")]),
          mode,
        );
        expect(await boundCounts(a, p)).toEqual([{ key: null, count: 3 }]);
        const change = await blocked(b, ddl);
        expect(change.waited).toBe(
          mode === "ACCESS EXCLUSIVE" && exclusiveHolds,
        );
        if (change.waited) {
          expect(await boundCounts(a, p)).toEqual([{ key: null, count: 3 }]);
          await a.query("ROLLBACK");
          await change.statement;
          continue;
        }
        await change.statement;
        await expect(boundCounts(a, p)).rejects.toThrow(
          "preprod.p changed since its inventory",
        );
        await a.query("ROLLBACK");
        expect(await fresh(b, "preprod.p")).toBe(3);
      }
    },
  );

  it("A foreign key from outside the wipe set refuses the plan", async () => {
    const database = await copy();
    const [a, b] = [await connect(database), await connect(database)];
    const plan = async () => {
      await asReader(a);
      try {
        await lockSchemas(a);
        const set = await lockRelations(
          a,
          await inventory(a, targets),
          "ACCESS SHARE",
        );
        // preprod.c references preprod.p inside the set: that key is fine.
        await refuseOutsideReferences(a, set);
        return await boundCounts(a, set[2]);
      } finally {
        await a.query("ROLLBACK");
      }
    };
    expect(await plan()).toEqual([{ key: null, count: 3 }]);
    await b.query(
      "CREATE TABLE mainnet.outside (id text REFERENCES preprod.p)",
    );
    await expect(plan()).rejects.toThrow(
      "A foreign key outside the set points into it",
    );
    await b.query(
      "ALTER TABLE mainnet.outside DROP CONSTRAINT outside_id_fkey",
    );
    expect(await plan()).toEqual([{ key: null, count: 3 }]);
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
    [
      // Nothing of an inventoried table changes: only its schema's members.
      "a table that entered the schema",
      "is not the relation that was inventoried",
      "CREATE TABLE preprod.late (id int)",
    ],
    [
      "an added foreign key",
      "is not the relation that was inventoried",
      "ALTER TABLE preprod.c ADD FOREIGN KEY (id) REFERENCES preprod.p",
    ],
    [
      "an added trigger",
      "is not the relation that was inventoried",
      `CREATE TRIGGER late BEFORE UPDATE ON preprod.p FOR EACH ROW
         EXECUTE FUNCTION suppress_redundant_updates_trigger()`,
    ],
  ])(
    "Wipe set cannot include descendants or outside references: %s",
    async (_, refusal, ddl) => {
      const db = await connect(tiny);
      const was = await record(db);
      await begin(db);
      await db.query(ddl);
      await lockSchemas(db, was.namespaces);
      await expect(
        lockRelations(db, was.relations, "ACCESS SHARE"),
      ).rejects.toThrow(refusal);
      await db.query("ROLLBACK");
      expect(await sentinels(db)).toEqual(untouched);
    },
  );
});

// PostgreSQL 17 measured 1.25 s for the slowest record case, including its moved fixture.
// The four-file gates measured 1.46 s on 17 and 1.78 s on 18 against the 30 s case limit.
describe.skipIf(!databaseUrl)("placement record", { timeout }, () => {
  const { name, schema } = placementRecord;
  const table = qualified(schema, name);
  const receipts = {
    mainnet: "resolved on move",
    shared: "resolved on move",
    preprod: "resolved on move",
  } as const;
  const databases = new Set<string>();
  const sessions = new Set<Client>();
  let destination: ReturnType<typeof admitDestination>;
  let admin: Client;
  let reader: string;
  let base: string;
  let migrated: string;

  const fixtureDelta = (): MoveDelta => ({
    keys: [],
    path: mainnetCatalogPath,
    quoting: "off",
    functions: [],
    indexes: [],
  });

  function malformedCursorDeltas() {
    const { keys: _keys, ...oldDelta } = fixtureDelta();
    const entry = {
      from: "cursor",
      to: "mainnet:cursor",
      before: "a".repeat(32),
      after: "b".repeat(32),
    };
    return [
      oldDelta,
      ...[
        [{}],
        [{ ...entry, extra: true }],
        [{ ...entry, to: "cursor" }],
        [entry, entry],
        [{ ...entry, before: "invalid" }],
        [{ ...entry, after: "invalid" }],
        [{ ...entry, from: "preprod:cursor", to: "mainnet:preprod:cursor" }],
        [{ ...entry, from: "mainnet:cursor", to: "mainnet:mainnet:cursor" }],
      ].map((keys) => ({ ...oldDelta, keys })),
    ];
  }

  async function connect(database: string) {
    const db = new Client({ ...destination.pgConfig, database });
    await db.connect();
    sessions.add(db);
    return db;
  }
  async function close(db: Client) {
    await db.end();
    sessions.delete(db);
  }
  async function copy(
    source = base,
    database = `rec_${randomBytes(8).toString("hex")}`,
  ) {
    await admin.query(
      `CREATE DATABASE ${quote(database)} TEMPLATE ${quote(source)}`,
    );
    databases.add(database);
    return database;
  }
  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    destination = admitDestination(
      "rehearsal",
      "shared",
      {
        NETWORK_REHEARSAL_URL: databaseUrl,
        DATABASE_SCHEMA_SHARED: "shared",
        DATABASE_SCHEMA_MAINNET: "mainnet",
        DATABASE_SCHEMA_PREPROD: "preprod",
      },
      [url.host],
    );
    base = destination.pgConfig.database;
    reader = `reader_${randomBytes(6).toString("hex")}`;
    admin = await connect("postgres");
    sessions.delete(admin);
    await admin.query(`CREATE ROLE ${quote(reader)}`);
  });
  beforeEach(async () => {
    migrated = await copy();
  }, hookTimeout);
  afterEach(async () => {
    for (const db of sessions) await close(db);
    for (const database of databases) {
      await admin.query(`DROP DATABASE ${quote(database)}`);
      databases.delete(database);
    }
  }, hookTimeout);
  afterAll(async () => {
    if (!admin) return;
    try {
      await admin.query(`DROP ROLE IF EXISTS ${quote(reader)}`);
    } finally {
      await admin.end();
    }
  });

  async function begin(db: Client) {
    await db.query("BEGIN; SET LOCAL row_security=off");
  }
  async function locks(db: Client) {
    const { rows } = await db.query<{
      name: (typeof placementSchemas)[number];
    }>(
      "SELECT nspname AS name FROM pg_catalog.pg_namespace WHERE nspname=ANY($1::text[])",
      [placementSchemas],
    );
    if (rows.length)
      await lockSchemas(
        db,
        undefined,
        rows.map((r) => r.name),
      );
  }
  async function evidence(db: Client) {
    const catalog = await readCatalog(db, [...placementSchemas]);
    const sequences = [];
    for (const seq of catalog.filter((r) => r.kind === "sequence"))
      sequences.push(await sequenceChecksum(db, seq));
    const rows = catalog.some(
      (r) => r.schema === "public" && r.name === name && r.kind === "table",
    )
      ? (
          await db.query(
            `SELECT pg_catalog.to_jsonb(r) AS row FROM ONLY ${table} r`,
          )
        ).rows
      : [];
    return { catalog: digest(JSON.stringify(catalog)), sequences, rows };
  }
  async function observed(db: Client, target = destination) {
    const before = await evidence(db);
    const result = await readPlacement(db, target);
    expect(await evidence(db)).toEqual(before);
    return result;
  }

  function afterRecordRead(db: Client, change: () => Promise<unknown>) {
    let switched = false;
    return new Proxy(db, {
      get(target, key, receiver) {
        if (key !== "query") return Reflect.get(target, key, receiver);
        return async (query: string, values?: unknown[]) => {
          const result = await target.query(query, values);
          if (!switched && result.rows[0]?.entries) {
            switched = true;
            await change();
          }
          return result;
        };
      },
    });
  }

  async function recorded() {
    const database = migrated;
    const db = await connect(database);
    const runId = randomUUID();
    await move(
      db,
      (_stage, run) => run(),
      "move",
      () => {},
      runId,
      destination.endpointDigest,
    );
    await begin(db);
    await lockSchemas(db);
    return { db, database, runId };
  }

  describe("placement session", () => {
    const target = (database = migrated) => ({
      endpointDigest: destination.endpointDigest,
      pgConfig: { ...destination.pgConfig, database },
    });
    const backendPid = async (db: Client) =>
      (
        await db.query<{ pid: number }>(
          "SELECT pg_catalog.pg_backend_pid() AS pid",
        )
      ).rows[0].pid;

    async function terminateBackend(db: Client) {
      const pid = await backendPid(db);
      const result = await admin.query(
        "SELECT pg_catalog.pg_terminate_backend($1, 5000) AS ended",
        [pid],
      );
      expect(result.rows).toEqual([{ ended: true }]);
    }

    async function sessionEnded() {
      const remaining = () =>
        admin
          .query(
            "SELECT FROM pg_catalog.pg_stat_activity WHERE datname=$1 AND application_name='network-rehearsal'",
            [migrated],
          )
          .then(({ rowCount }) => rowCount);
      await expect.poll(remaining, { timeout }).toBe(0);
    }

    async function released(observer: Client) {
      await sessionEnded();
      expect(
        (
          await observer.query(
            "SELECT pg_catalog.pg_try_advisory_lock(40,45) AS held",
          )
        ).rows,
      ).toEqual([{ held: true }]);
      await observer.query("SELECT pg_catalog.pg_advisory_unlock(40,45)");
    }

    async function waitForAdvisory(pid: number, prisma = false) {
      const key = prisma ? [0, 72707369, 1] : [40, 45, 2];
      await expect
        .poll(
          async () =>
            (
              await admin.query(
                `SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND locktype='advisory'
         AND (classid,objid,objsubid)=($2,$3,$4) AND NOT granted`,
                [pid, ...key],
              )
            ).rowCount,
          { timeout },
        )
        .toBe(1);
    }

    it("is busy during a move and reads its pending record after commit", async () => {
      const mover = await connect(migrated);
      const runId = randomUUID();
      let entered!: () => void;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const resume = new Promise<void>((resolve) => {
        release = resolve;
      });
      const moving = move(
        mover,
        (_stage, run) => run(),
        "move",
        () => {},
        runId,
        destination.endpointDigest,
        () => {
          entered();
          return resume;
        },
      );
      const use = vi.fn(async () => {
        throw new Error("Placement callback ran during the move.");
      });
      try {
        await Promise.race([
          gate,
          moving.then(() => {
            throw new Error("Move ended before its gate.");
          }),
        ]);
        expect(await withPlacement(target(), use)).toEqual({ outcome: "busy" });
        expect(use).not.toHaveBeenCalled();
        await sessionEnded();
      } finally {
        release();
        await moving;
      }
      await released(mover);
      expect(
        await withPlacement(target(), async ({ state }) => state),
      ).toMatchObject({
        outcome: "done",
        value: { state: "pending", record: { runId } },
      });
    });

    it("holds the move until its lock timeout and preserves the public layout", async () => {
      const mover = await connect(migrated);
      const pid = await backendPid(mover);
      const before = await userSchemas(mover);
      expect(before).toEqual(["public"]);
      expect(
        await withPlacement(target(), async () => {
          const moving = move(
            mover,
            (_stage, run) => run(),
            "move",
            () => {},
            randomUUID(),
            destination.endpointDigest,
          );
          const result = moving.then(
            () => undefined,
            (error: unknown) => error,
          );
          await Promise.race([
            waitForAdvisory(pid),
            result.then(async (error) => {
              if (error) throw error;
              const schemas = await userSchemas(mover);
              throw new Error(
                `Move committed before waiting. Schemas: ${schemas.join(", ")}.`,
              );
            }),
          ]);
          const error = await result;
          expect(error).toBeInstanceOf(RehearsalError);
          expect(error).toHaveProperty(
            "message",
            expect.stringContaining("55P03"),
          );
          expect(await userSchemas(mover)).toEqual(before);
          return "observed";
        }),
      ).toEqual({ outcome: "done", value: "observed" });
    });

    it("ends the session on return, callback error and backend termination", async () => {
      const observer = await connect(migrated);
      const result = await withPlacement(target(), async ({ db }) => db);
      expect(result.outcome).toBe("done");
      if (result.outcome !== "done") throw new Error("Expected a client.");
      await released(observer);
      await expect(result.value.query("SELECT 1")).rejects.toThrow();

      const failure = new Error("Callback failed.");
      await expect(
        withPlacement(target(), async () => {
          throw failure;
        }),
      ).rejects.toBe(failure);
      await released(observer);

      let rejected: unknown;
      await expect(
        withPlacement(target(), async ({ db }) => {
          await terminateBackend(db);
          try {
            await db.query("SELECT 1");
          } catch (error) {
            rejected = error;
            throw error;
          }
        }),
      ).rejects.toSatisfy(
        (error: unknown) => rejected instanceof Error && error === rejected,
      );
      await released(observer);
    });

    it("refuses a missing public schema or database before calling the callback", async () => {
      const observer = await connect(migrated);
      await observer.query("DROP SCHEMA public CASCADE");
      const use = vi.fn(async () => {});
      expect(await withPlacement(target(), use)).toMatchObject({
        outcome: "refused",
        reason: expect.stringMatching(
          /^Schema public cannot be bound: operation failed \[.*\]\.$/,
        ),
      });
      expect(use).not.toHaveBeenCalled();
      await released(observer);
      expect(await withPlacement(target(`${migrated}_absent`), use)).toEqual({
        outcome: "refused",
        reason: "operation failed [3D000]",
      });
      expect(use).not.toHaveBeenCalled();
    });

    it("passes the public state outside a transaction", async () => {
      expect(
        await withPlacement(target(), async ({ db, state }) => {
          expect(db.getTransactionStatus()).toBe("I");
          return state;
        }),
      ).toEqual({ outcome: "done", value: { state: "old-public" } });
    });

    it("rolls back an open transaction when the callback awaited every statement", async () => {
      const observer = await connect(migrated);
      await observer.query("CREATE TABLE public.callback_work (id int)");
      await expect(
        withPlacement(target(), async ({ db }) => {
          await db.query("BEGIN");
          await db.query("INSERT INTO public.callback_work VALUES (1)");
        }),
      ).rejects.toThrow("Placement callback left a transaction open.");
      await released(observer);
      expect(
        (await observer.query("SELECT id FROM public.callback_work")).rows,
      ).toEqual([]);
    });

    async function withUnfinishedCallback(
      use: Parameters<typeof withPlacement>[1],
    ) {
      // pg warns once per loaded copy. Only these cases deliberately queue queries.
      const emitWarning = process.emitWarning;
      process.emitWarning = (warning, ...args: unknown[]) => {
        if (
          warning ===
            "Calling client.query() when the client is already executing a query is deprecated and will be removed in pg@9.0. Use async/await or an external async flow control mechanism instead." &&
          args[0] === "DeprecationWarning"
        )
          return;
        Reflect.apply(emitWarning, process, [warning, ...args]);
      };
      try {
        return await withPlacement(target(), use);
      } finally {
        process.emitWarning = emitWarning;
      }
    }

    it.each([false, true])(
      "rejects a queued BEGIN at callback return (queued write: %s)",
      async (write) => {
        const observer = await connect(migrated);
        await observer.query("CREATE TABLE public.callback_work (id int)");
        await expect(
          withUnfinishedCallback(async ({ db }) => {
            void db.query("BEGIN");
            if (write)
              void db.query("INSERT INTO public.callback_work VALUES (1)");
          }),
        ).rejects.toThrow("Placement callback left a transaction open.");
        await released(observer);
        expect(
          (await observer.query("SELECT id FROM public.callback_work")).rows,
        ).toEqual([]);
      },
    );

    it("rejects when an in-flight query sends COMMIT after the callback returns", async () => {
      const observer = await connect(migrated);
      await observer.query("CREATE TABLE public.callback_work (id int)");
      let commitSent = false;
      await expect(
        withUnfinishedCallback(async ({ db }) => {
          await db.query("BEGIN");
          db.query("INSERT INTO public.callback_work VALUES (1)", (error) => {
            if (error) return;
            db.query("COMMIT", () => {});
            commitSent = true;
          });
        }),
      ).rejects.toThrow("Placement callback left a transaction open.");
      expect(commitSent).toBe(true);
      await released(observer);
    });

    it("refuses a live aborted transaction at callback return", async () => {
      const observer = await connect(migrated);
      await expect(
        withPlacement(target(), async ({ db }) => {
          await db.query("BEGIN");
          await expect(db.query("SELECT 1 / 0")).rejects.toMatchObject({
            code: "22012",
          });
          await expect(db.query("SELECT 1")).rejects.toMatchObject({
            code: "25P02",
          });
        }),
      ).rejects.toThrow("Placement callback left a transaction open.");
      await released(observer);
    });

    it("reports a missing lock after a terminated transaction", async () => {
      const observer = await connect(migrated);
      await expect(
        withPlacement(target(), async ({ db }) => {
          await db.query("BEGIN");
          await terminateBackend(db);
          await expect(db.query("SELECT 1")).rejects.toThrow();
        }),
      ).rejects.toThrow("Placement lock was not held through the callback.");
      await released(observer);
    });

    it("requires the lock at callback return", async () => {
      await expect(
        withPlacement(target(), async ({ db }) => {
          expect(
            (
              await db.query(
                "SELECT pg_catalog.pg_advisory_unlock(40,45) AS released",
              )
            ).rows,
          ).toEqual([{ released: true }]);
        }),
      ).rejects.toThrow("Placement lock was not held through the callback.");
    });

    it("excludes its own lock on a quiet database", async () => {
      expect(
        await withPlacement(target(), async ({ quiescence }) => quiescence),
      ).toEqual({
        outcome: "done",
        value: { placementLocks: 0, prismaLocks: 0, sokosumiBackends: 0 },
      });
    });

    it("counts a placement waiter after reading the record", async () => {
      const { db: holder } = await recorded();
      await holder.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      const holderPid = await backendPid(holder);
      const waiter = await connect(migrated);
      const waiterPid = await backendPid(waiter);
      const reading = withPlacement(
        target(),
        async ({ state, quiescence }) => ({
          state: state.state,
          placementLocks: quiescence.placementLocks,
        }),
      );
      let waiting: Promise<unknown> | undefined;
      try {
        await expect
          .poll(
            async () =>
              (
                await admin.query(
                  `SELECT FROM pg_catalog.pg_stat_activity a JOIN pg_catalog.pg_locks l ON a.pid=l.pid
           WHERE a.datname=$1 AND a.application_name='network-rehearsal' AND l.locktype='relation'
             AND NOT l.granted AND $2=ANY(pg_catalog.pg_blocking_pids(a.pid))`,
                  [migrated, holderPid],
                )
              ).rowCount,
            { timeout },
          )
          .toBe(1);
        waiting = waiter.query("SELECT pg_catalog.pg_advisory_lock(40,45)");
        await waitForAdvisory(waiterPid);
      } finally {
        await holder.query("COMMIT");
        await reading;
        await waiting;
      }
      expect(await reading).toEqual({
        outcome: "done",
        value: { state: "pending", placementLocks: 1 },
      });
    });

    it("counts the local Prisma holder and waiter", async () => {
      const local = await connect(migrated);
      const waiter = await connect(migrated);
      const other = await connect("postgres");
      const pid = await backendPid(waiter);
      const lock = "SELECT pg_catalog.pg_advisory_lock(72707369)";
      await local.query(lock);
      await other.query(lock);
      const waiting = waiter.query(lock);
      try {
        await waitForAdvisory(pid, true);
        expect(
          await withPlacement(
            target(),
            async ({ quiescence }) => quiescence.prismaLocks,
          ),
        ).toEqual({ outcome: "done", value: 2 });
      } finally {
        await local.query("SELECT pg_catalog.pg_advisory_unlock(72707369)");
        await waiting;
      }
    });

    it("counts idle tagged backends belonging to another role on this database", async () => {
      const peer = `peer_${randomBytes(6).toString("hex")}`;
      const password = randomBytes(18).toString("hex");
      const tagged: Client[] = [];
      await admin.query(
        `ALTER ROLE ${quote(reader)} LOGIN PASSWORD '${password}'`,
      );
      try {
        await admin.query(
          `CREATE ROLE ${quote(peer)} LOGIN PASSWORD '${password}'`,
        );
        await admin.query(
          `ALTER DATABASE ${quote(migrated)} OWNER TO ${quote(reader)}`,
        );
        const owner = target();
        owner.pgConfig.user = reader;
        owner.pgConfig.password = password;
        const count = () =>
          withPlacement(
            owner,
            async ({ quiescence }) => quiescence.sokosumiBackends,
          );
        const ownIdle = new Client({
          ...owner.pgConfig,
          application_name: "sokosumi-reader:test",
        });
        await ownIdle.connect();
        tagged.push(ownIdle);
        expect(await count()).toEqual({ outcome: "done", value: 1 });
        for (const [database, application_name] of [
          [migrated, "sokosumi-deploy:test"],
          ["postgres", "sokosumi-deploy:test"],
          [migrated, "x-sokosumi-y"],
        ]) {
          const db = new Client({
            ...destination.pgConfig,
            database,
            application_name,
            user: peer,
            password,
          });
          await db.connect();
          tagged.push(db);
        }
        expect(await count()).toEqual({ outcome: "done", value: 2 });
      } finally {
        await admin.query(`ALTER ROLE ${quote(reader)} NOLOGIN PASSWORD NULL`);
        for (const db of tagged) await db.end();
        await admin.query(`DROP ROLE IF EXISTS ${quote(peer)}`);
      }
    });

    it("sets the session path when the role inherits public", async () => {
      await admin.query(
        `ALTER ROLE ${quote(destination.pgConfig.user)} IN DATABASE ${quote(migrated)} SET search_path = public`,
      );
      const observer = await connect(migrated);
      const path = "SELECT pg_catalog.current_setting('search_path') AS path";
      expect((await observer.query(path)).rows).toEqual([{ path: "public" }]);
      expect(
        await withPlacement(
          target(),
          async ({ db }) => (await db.query(path)).rows,
        ),
      ).toEqual({ outcome: "done", value: [{ path: "pg_catalog" }] });
    });
  });

  it("classifies the public and incomplete layouts from their namespaces", async () => {
    const db = await connect(migrated);
    await begin(db);
    await lockSchemas(db, undefined, ["public"]);
    expect((await observed(db)).state).toBe("old-public");
    await db.query("CREATE SCHEMA shared");
    await locks(db);
    expect(await observed(db)).toEqual({
      state: "invalid",
      check: "placement schemas incomplete",
    });
  });

  describe("on the script-built split", () => {
    beforeEach(async () => {
      const url = new URL(databaseUrl!);
      url.pathname = "/" + migrated;
      await buildAssetSplit(url.href);
    }, hookTimeout);
    it("keeps script-built split databases unrecorded with or without side ledgers", async () => {
      const db = await connect(migrated);
      await begin(db);
      await lockSchemas(db);
      for (const planted of [false, true]) {
        if (planted)
          for (const schema of placementSchemas.filter((s) => s !== "public"))
            await db.query(
              `CREATE TABLE ${qualified(schema, "_prisma_migrations")} (LIKE public._prisma_migrations)`,
            );
        const result = await observed(db);
        expect(result).toEqual({ state: "unrecorded-split" });
        const before = await evidence(db);
        await expect(
          createRecord(db, destination, result, randomUUID(), fixtureDelta()),
        ).rejects.toThrow(RehearsalError);
        expect(await evidence(db)).toEqual(before);
      }
    });
  });

  it("requires read committed and unfiltered rows before classifying a layout", async () => {
    const db = await connect(migrated);
    for (const settings of [
      "BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL row_security=off",
      "BEGIN; SET LOCAL row_security=on",
    ]) {
      await db.query(settings);
      const before = await evidence(db);
      await expect(readPlacement(db, destination)).rejects.toThrow(
        RehearsalError,
      );
      expect(await evidence(db)).toEqual(before);
      await db.query("ROLLBACK");
    }
  });

  it("refuses an autocommit read with row security off", async () => {
    const db = await connect(migrated);
    await db.query("SET row_security=off");
    const before = await evidence(db);
    await expect(readPlacement(db, destination)).rejects.toThrow(
      RehearsalError,
    );
    expect(await evidence(db)).toEqual(before);
  });

  it("requires an old-public proof from the creating transaction and an available name", async () => {
    const db = await connect(migrated);
    await begin(db);
    await lockSchemas(db, undefined, ["public"]);
    const stale = await readPlacement(db, destination);
    await db.query("COMMIT");
    await begin(db);
    await lockSchemas(db, undefined, ["public"]);
    const current = await readPlacement(db, destination);
    await db.query(
      "CREATE SCHEMA shared; CREATE SCHEMA mainnet; CREATE SCHEMA preprod",
    );
    await lockSchemas(db);
    const before = await evidence(db);
    await expect(
      createRecord(db, destination, stale, randomUUID(), fixtureDelta()),
    ).rejects.toThrow(RehearsalError);
    expect(await evidence(db)).toEqual(before);
    for (const delta of [
      ...malformedCursorDeltas(),
      {},
      { ...fixtureDelta(), extra: true },
      { ...fixtureDelta(), indexes: "wrong" },
      {
        ...fixtureDelta(),
        functions: [{ schema: "preprod", signature: "f()", previous: "f" }],
      },
    ]) {
      await expect(
        createRecord(
          db,
          destination,
          current,
          randomUUID(),
          delta as MoveDelta,
        ),
      ).rejects.toThrow(RehearsalError);
      expect(await evidence(db)).toEqual(before);
    }
    await db.query("SAVEPOINT grants");
    await db.query(
      `ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO ${quote(reader)}`,
    );
    const withGrant = await evidence(db);
    await expect(
      createRecord(db, destination, current, randomUUID(), fixtureDelta()),
    ).rejects.toMatchObject({
      constructor: RehearsalError,
      message: expect.stringMatching(/shape/i),
    });
    expect(await evidence(db)).toEqual(withGrant);
    await db.query("ROLLBACK TO grants");
    await db.query(`CREATE TABLE ${table} (occupied boolean)`);
    const occupied = await evidence(db);
    await expect(
      createRecord(db, destination, current, randomUUID(), fixtureDelta()),
    ).rejects.toThrow(RehearsalError);
    expect(await evidence(db)).toEqual(occupied);
  });

  describe("after a recorded move", () => {
    let fixture: Awaited<ReturnType<typeof recorded>>;
    beforeEach(async () => {
      fixture = await recorded();
    }, hookTimeout);
    it("binds the committed pending record to the moved catalogs", async () => {
      const { db, database, runId } = fixture;
      const pending = await observed(db);
      expect(pending.state).toBe("pending");
      if (pending.state !== "pending") throw new Error("Expected pending.");
      const { record } = pending;
      expect(record).toMatchObject({
        format: 1,
        revision: "0",
        runId,
        origin: "move",
        delta: {
          path: mainnetCatalogPath,
          functions: expect.any(Array),
          indexes: expect.any(Array),
        },
      });
      expect(Object.values(record.receipts)).toEqual([
        "pending",
        "pending",
        "pending",
      ]);
      const bindings = record.bindings;
      expect(bindings.databaseName).toBe(database);
      expect(bindings.databaseOid).toBe(
        (
          await admin.query(
            "SELECT oid::text FROM pg_database WHERE datname=$1",
            [database],
          )
        ).rows[0].oid,
      );
      expect(bindings.endpointDigest).toBe(destination.endpointDigest);
      for (const [field, relname] of [
        ["anchorOid", name],
        ["ledgerOid", "_prisma_migrations"],
      ] as const)
        expect(bindings[field]).toBe(
          (
            await db.query(
              "SELECT c.oid::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=$1",
              [relname],
            )
          ).rows[0].oid,
        );
      for (const schema of placementSchemas) {
        const ns = (
          await db.query(
            "SELECT oid::text FROM pg_namespace WHERE nspname=$1",
            [schema],
          )
        ).rows[0].oid;
        expect(bindings.namespaces[schema]).toBe(ns);
        const {
          rows: [members],
        } = await db.query(
          `SELECT jsonb_agg(jsonb_build_array(relname,oid::text) ORDER BY relname COLLATE "C")::text AS entries FROM pg_class WHERE relnamespace=$1 AND relkind IN ('r','p')`,
          [ns],
        );
        expect(bindings.membership[schema]).toBe(
          members.entries ? digest(members.entries) : "",
        );
      }
      const before = await evidence(db);
      await expect(
        createRecord(db, destination, pending, runId, record.delta),
      ).rejects.toThrow(RehearsalError);
      expect(await evidence(db)).toEqual(before);
      expect(
        await advance(db, "99999999999999999999", {
          destination,
          receipts,
        }),
      ).toBe("conflict");
      expect(await evidence(db)).toEqual(before);
      const mixed = { ...receipts, preprod: "pending" } as const;
      expect(await advance(db, "0", { destination, receipts: mixed })).toBe(
        "advanced",
      );
      expect(await observed(db)).toMatchObject({
        state: "pending",
        record: { revision: "1", receipts: mixed },
      });
      const completed = { ...receipts, preprod: "applied on empty" } as const;
      expect(await advance(db, "1", { destination, receipts: completed })).toBe(
        "advanced",
      );
      expect(await observed(db)).toMatchObject({
        state: "ready",
        record: { revision: "2", receipts: completed },
      });
    });

    it("names the unreadable fact and leaves the transaction usable", async () => {
      const { db } = fixture;
      await db.query(`SET LOCAL ROLE ${quote(reader)}`);
      expect(await readPlacement(db, destination)).toEqual({
        state: "invalid",
        check: "record row unreadable",
      });
      await db.query(
        "RESET ROLE; REVOKE SELECT ON pg_catalog.pg_attrdef FROM PUBLIC",
      );
      await db.query(`SET LOCAL ROLE ${quote(reader)}`);
      expect(await readPlacement(db, destination)).toEqual({
        state: "invalid",
        check: "record catalog unreadable",
      });
      expect((await db.query("SELECT 1 AS usable")).rows[0].usable).toBe(1);
    });

    it("checks each table shape before trusting its contents", async () => {
      const { db } = fixture;
      const pk = (
        await db.query(
          "SELECT conname FROM pg_constraint WHERE conrelid=$1::regclass AND contype='p'",
          [table],
        )
      ).rows[0].conname;
      const removeKey = `ALTER TABLE ${table} DROP CONSTRAINT ${quote(pk)}`;
      const cases = [
        `DROP TABLE ${table}; CREATE VIEW ${table} AS SELECT 1`,
        `ALTER TABLE ${table} SET UNLOGGED`,
        `ALTER TABLE ${table} SET SCHEMA shared`,
        `ALTER TABLE ${table} OWNER TO ${quote(reader)}`,
        `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
        `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
        `CREATE TRIGGER record_updated BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION pg_catalog.suppress_redundant_updates_trigger()`,
        `CREATE RULE record_deletes AS ON DELETE TO ${table} DO INSTEAD NOTHING`,
        `GRANT SELECT ON ${table} TO ${quote(reader)}`,
        `GRANT SELECT (revision) ON ${table} TO ${quote(reader)}`,
        `ALTER TABLE ${table} ADD COLUMN extra int`,
        `ALTER TABLE ${table} ALTER COLUMN singleton DROP EXPRESSION`,
        `DROP TABLE ${table}; CREATE TABLE ${table} (revision bigint NOT NULL, payload jsonb NOT NULL,
          singleton boolean GENERATED ALWAYS AS (revision > 0) STORED PRIMARY KEY)`,
        `${removeKey}; ALTER TABLE ${table} ADD CHECK (singleton) NOT VALID`,
        `ALTER TABLE ${table} ADD CHECK (revision >= 0)`,
        `${removeKey}; ALTER TABLE ${table} ADD PRIMARY KEY (singleton) DEFERRABLE`,
        removeKey,
        `${removeKey}; INSERT INTO ${table} (revision,payload) SELECT revision,payload FROM ${table}`,
        `CREATE TABLE public.record_child () INHERITS (${table})`,
        `CREATE TABLE public.record_parent(revision bigint); ALTER TABLE ${table} INHERIT public.record_parent`,
        `DROP TABLE ${table}; CREATE TABLE ${table} (revision bigint) PARTITION BY LIST (revision)`,
        `DROP TABLE ${table}; CREATE TEMP TABLE ${quote(name)} (revision bigint)`,
        `DROP TABLE ${table}; CREATE EXTENSION file_fdw; CREATE SERVER record_files FOREIGN DATA WRAPPER file_fdw;
        CREATE FOREIGN TABLE ${table} (revision bigint) SERVER record_files OPTIONS (filename '/dev/null')`,
      ];
      for (const damage of cases) {
        await db.query("SAVEPOINT shape");
        await db.query(damage);
        expect(
          damage.includes("SET UNLOGGED")
            ? await observed(db)
            : await readPlacement(db, destination),
          damage,
        ).toEqual({
          state: "invalid",
          check: "record table shape",
        });
        await db.query("ROLLBACK TO shape");
      }
      const before = await evidence(db);
      await expect(
        createRecord(
          db,
          destination,
          { state: "unrecorded-split" },
          randomUUID(),
          fixtureDelta(),
        ),
      ).rejects.toThrow(RehearsalError);
      expect(await evidence(db)).toEqual(before);
    });

    it("requires exactly one row on an intact table", async () => {
      const { db } = fixture;
      await db.query(`DELETE FROM ${table}`);
      expect(await observed(db)).toEqual({
        state: "invalid",
        check: "record row count",
      });
      await expect(advance(db, "0", { destination, receipts })).rejects.toThrow(
        RehearsalError,
      );
      expect(
        (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
      ).toBe(0);
    });

    it("checks the complete format and revision", async () => {
      const { db } = fixture;
      for (const expr of [
        `payload || '{"format":2}'`,
        `payload - 'runId'`,
        `payload - 'delta'`,
        `jsonb_set(payload, '{delta}', '{}')`,
        `payload #- '{delta,path}'`,
        `jsonb_set(payload, '{delta,extra}', '1')`,
        `jsonb_set(payload, '{delta,indexes}', 'null')`,
        `jsonb_set(payload, '{delta,functions}', '[{"schema":"preprod","signature":"f()","previous":"f"}]')`,
        `payload || '{"extra":true}'`,
        `payload || '{"revision":1}'`,
        `payload || '{"revision":"8"}'`,
        `payload #- '{bindings,namespaces,public}'`,
        `payload || '{"receipts":{}}'`,
        `payload || '{"origin":"copy"}'`,
        `jsonb_set(payload, '{receipts,mainnet}', '"unknown"')`,
      ]) {
        await db.query("SAVEPOINT format");
        await db.query(`UPDATE ${table} SET payload=${expr}`);
        expect(await observed(db), expr).toEqual({
          state: "invalid",
          check: "record format",
        });
        await db.query("ROLLBACK TO format");
      }
    });

    it("requires complete cursor renames in the placement record", async () => {
      const { db } = fixture;
      for (const delta of malformedCursorDeltas()) {
        await db.query("SAVEPOINT cursor_format");
        await db.query(
          `UPDATE ${table} SET payload=jsonb_set(payload,'{delta}',$1::jsonb)`,
          [delta],
        );
        expect(await observed(db)).toEqual({
          state: "invalid",
          check: "record format",
        });
        await db.query("ROLLBACK TO cursor_format");
      }
    });

    it("binds each namespace, membership, anchor, ledger and listener", async () => {
      const { db } = fixture;
      async function changed(sql: string, field: string) {
        await db.query("SAVEPOINT binding");
        await db.query(sql);
        await locks(db);
        expect(await readPlacement(db, destination), field).toEqual({
          state: "invalid",
          check: `binding ${field}`,
        });
        await db.query("ROLLBACK TO binding");
      }
      const recreated = `ALTER TABLE ${table} RENAME TO old_record;
      CREATE TABLE ${table} (LIKE public.old_record INCLUDING ALL);
      INSERT INTO ${table} (revision,payload) SELECT revision,payload FROM public.old_record;
      DROP TABLE public.old_record`;
      await changed(recreated, "anchorOid");
      await changed(
        "ALTER TABLE public._prisma_migrations RENAME TO old_ledger; CREATE TABLE public._prisma_migrations (LIKE public.old_ledger INCLUDING ALL)",
        "ledgerOid",
      );
      await changed(
        "ALTER SCHEMA mainnet RENAME TO swapping; ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA swapping RENAME TO preprod",
        "namespaces.mainnet",
      );
      for (const schema of placementSchemas) {
        let sql = `ALTER SCHEMA ${quote(schema)} RENAME TO moved; CREATE SCHEMA ${quote(schema)}`;
        if (schema === "public")
          sql += `; ALTER TABLE moved.${quote(name)} SET SCHEMA public; ALTER TABLE moved._prisma_migrations SET SCHEMA public`;
        await changed(sql, `namespaces.${schema}`);
        await changed(
          `CREATE TABLE ${qualified(schema, "added_member")} (id int)`,
          `membership.${schema}`,
        );
      }
      await changed(
        'CREATE SCHEMA saved; ALTER TABLE preprod."Agent" SET SCHEMA saved; ALTER TABLE mainnet."Agent" SET SCHEMA preprod',
        "membership.mainnet",
      );
      const alt = admitDestination(
        "rehearsal",
        "shared",
        {
          NETWORK_REHEARSAL_URL: databaseUrl!.replace(
            new URL(databaseUrl!).hostname,
            new URL(databaseUrl!).hostname === "localhost"
              ? "127.0.0.1"
              : "localhost",
          ),
          DATABASE_SCHEMA_SHARED: "shared",
          DATABASE_SCHEMA_MAINNET: "mainnet",
          DATABASE_SCHEMA_PREPROD: "preprod",
        },
        [
          `127.0.0.1:${destination.pgConfig.port}`,
          `localhost:${destination.pgConfig.port}`,
        ],
      );
      expect(await observed(db, alt)).toEqual({
        state: "invalid",
        check: "binding endpointDigest",
      });
    });

    it("decides the record and table membership at the same instant across a rename", async () => {
      const { db, database } = fixture;
      const peer = await connect(database);
      await peer.query('ALTER TABLE mainnet."Agent" RENAME TO old_agent');
      const barrier = afterRecordRead(db, () =>
        peer.query(`BEGIN; ALTER TABLE mainnet.old_agent RENAME TO "Agent";
            GRANT SELECT ON ${table} TO ${quote(reader)}; COMMIT`),
      );
      expect(await readPlacement(barrier, destination)).toEqual({
        state: "invalid",
        check: "binding membership.mainnet",
      });
      expect(await readPlacement(db, destination)).toEqual({
        state: "invalid",
        check: "record table shape",
      });
    });

    it("binds the database name and OID independently across a rename and a template copy", async () => {
      const { db, database } = fixture;
      await close(db);
      const renamed = database + "_renamed";
      await admin.query(
        `ALTER DATABASE ${quote(database)} RENAME TO ${quote(renamed)}`,
      );
      databases.delete(database);
      databases.add(renamed);
      const other = await connect(renamed);
      await begin(other);
      await lockSchemas(other);
      expect(await readPlacement(other, destination)).toEqual({
        state: "invalid",
        check: "binding databaseName",
      });
      await close(other);
      const clone = await connect(await copy(renamed, database));
      await begin(clone);
      await lockSchemas(clone);
      expect(await readPlacement(clone, destination)).toEqual({
        state: "invalid",
        check: "binding databaseOid",
      });
    });

    it.each([
      ["membership", "CREATE TABLE mainnet.late (id int)"],
      ["row", `UPDATE ${table} SET payload=payload || '{"runId":"peer"}'`],
      ["shape", `GRANT SELECT ON ${table} TO PUBLIC`],
    ])(
      "rechecks the %s changed after the record read",
      async (fact, change) => {
        const { db, database } = fixture;
        const peer = await connect(database);
        const readRow = `SELECT * FROM ${table}`;
        let committed: unknown;
        const barrier = afterRecordRead(db, async () => {
          await peer.query(change);
          committed = (await peer.query(readRow)).rows;
        });
        await db.query("SAVEPOINT before_advance");
        const result = advance(barrier, "0", { destination, receipts });
        if (fact === "row") await expect(result).resolves.toBe("conflict");
        else await expect(result).rejects.toThrow(RehearsalError);
        expect(committed).toMatchObject([{ revision: "0" }]);
        expect((await db.query(readRow)).rows).toEqual(committed);
        await db.query("RELEASE SAVEPOINT before_advance");
      },
    );

    it.each(["maximum revision", "read-only transaction"])(
      "refuses an advance with a %s and keeps the transaction usable",
      async (condition) => {
        const { db } = fixture;
        let revision = "0";
        if (condition === "maximum revision") {
          revision = "9223372036854775807";
          await db.query(
            `UPDATE ${table} SET revision=$1::bigint,
              payload=jsonb_set(payload, '{revision}', to_jsonb($1::bigint::text))`,
            [revision],
          );
        } else {
          await db.query("COMMIT; BEGIN READ ONLY; SET LOCAL row_security=off");
          await lockSchemas(db);
        }
        expect(await readPlacement(db, destination)).toMatchObject({
          state: "pending",
          record: { revision },
        });
        const before = await evidence(db);
        await db.query("SAVEPOINT before_advance");
        await expect(
          advance(db, revision, { destination, receipts }),
        ).rejects.toThrow(RehearsalError);
        expect(await evidence(db)).toEqual(before);
        await db.query("RELEASE SAVEPOINT before_advance");
      },
    );

    it("commits one writer at a revision and keeps the conflicting transaction usable", async () => {
      const { db: a, database } = fixture;
      const b = await connect(database);
      await b.query("CREATE TEMP TABLE earlier_write (id int)");
      await begin(b);
      await b.query("INSERT INTO pg_temp.earlier_write VALUES (17)");
      await lockSchemas(b);
      expect((await readPlacement(a, destination)).state).toBe("pending");
      expect((await readPlacement(b, destination)).state).toBe("pending");
      const pid = (await b.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      expect(await advance(a, "0", { destination, receipts })).toBe("advanced");
      const loser = advance(b, "0", {
        destination,
        receipts: { ...receipts, preprod: "pending" },
      });
      try {
        const deadline = Date.now() + 20_000;
        let waiting = false;
        while (!waiting && Date.now() < deadline) {
          waiting =
            (
              await admin.query(
                "SELECT FROM pg_stat_activity WHERE pid=$1 AND cardinality(pg_blocking_pids(pid))>0",
                [pid],
              )
            ).rowCount === 1;
        }
        expect(waiting).toBe(true);
      } finally {
        await a.query("COMMIT");
      }
      expect(await loser).toBe("conflict");
      expect((await b.query("SELECT 17 AS witness")).rows[0].witness).toBe(17);
      await b.query("COMMIT");
      expect(
        (await b.query("SELECT id FROM pg_temp.earlier_write")).rows,
      ).toEqual([{ id: 17 }]);
      await begin(a);
      await lockSchemas(a);
      expect(await readPlacement(a, destination)).toMatchObject({
        state: "ready",
        record: { revision: "1", receipts },
      });
    });
  });
});
