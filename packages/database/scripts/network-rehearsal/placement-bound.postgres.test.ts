import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { quote, RehearsalError } from "./catalog.js";
import { admitDestination } from "./destination.js";
import {
  boundCounts,
  inventory,
  lockRelations,
  lockSchemas,
  membership,
  refuseOutsideReferences,
} from "./placement.js";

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
