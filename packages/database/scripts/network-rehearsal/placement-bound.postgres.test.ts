import { randomBytes, randomUUID } from "node:crypto";
import { Client, type QueryResult } from "pg";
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
import { listCatalogs } from "./empty-catalog.js";
import { checkPendingMove, move } from "./move.js";
import { OUTSIDE_SURFACE_FORMAT } from "./outside-surface.js";
import {
  boundCounts,
  inventory,
  lockRelations,
  lockSchemas,
  membership,
  placementSchemas,
  refuseOutsideReferences,
} from "./placement.js";
import {
  holdSchemas,
  preprodPaused,
  withPlacement,
} from "./placement-session.js";
import {
  bootstrapEmpty,
  checkpoint,
  createRecord,
  type MoveDelta,
  placementRecord,
  type Role,
  readPlacement,
  reseal,
  sealReceipt,
  stepEnd,
} from "./record.js";

import { heapFilenodes, wipeWitness } from "./wipe.js";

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

async function evidence(db: Client) {
  const { name } = placementRecord;
  const table = qualified(placementRecord.schema, name);
  const inTransaction = db.getTransactionStatus() === "T";
  if (inTransaction) await db.query("SAVEPOINT record_evidence");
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
  if (inTransaction)
    await db.query("ROLLBACK TO record_evidence; RELEASE record_evidence");
  return { catalog: digest(JSON.stringify(catalog)), sequences, rows };
}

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

  it("counts exactly one explicit paused row in the recorded shared relation", async () => {
    const db = await connect(await copy());
    await begin(db);
    const namespaces = await lockSchemas(db);
    const bindings = {
      namespaces,
      membership: await membership(db, namespaces),
    };
    await db.query(
      "SET search_path=pg_catalog; SELECT pg_advisory_lock(40,45)",
    );
    for (const [key, cursorId, expected] of [
      ["network-pause:preprod", "paused", true],
      ["network-pause:preprod", "open", false],
      ["network-pause:preprod", "PAUSED", false],
      ["network-pause:preprod", null, false],
      ["network-pause:mainnet", "paused", false],
      [null, null, false],
    ] as const) {
      await db.query("DELETE FROM shared.sync_metadata");
      if (key)
        await db.query(
          'INSERT INTO shared.sync_metadata(key,"cursorId") VALUES ($1,$2)',
          [key, cursorId],
        );
      const before = await evidence(db);
      expect(await preprodPaused(db, bindings)).toBe(expected);
      expect(await evidence(db)).toEqual(before);
    }
    await db.query(
      "ALTER TABLE shared.sync_metadata DROP CONSTRAINT sync_metadata_pkey",
    );
    await db.query(
      `INSERT INTO shared.sync_metadata VALUES ('network-pause:preprod','paused'), ('network-pause:preprod','paused')`,
    );
    const before = await evidence(db);
    expect(await preprodPaused(db, bindings)).toBe(false);
    expect(await evidence(db)).toEqual(before);
  });

  it("requires the recorded shared namespace, table membership and text columns", async () => {
    const db = await connect(await copy());
    await begin(db);
    const namespaces = await lockSchemas(db);
    const bindings = {
      namespaces,
      membership: await membership(db, namespaces),
    };
    await db.query(
      "SET search_path=pg_catalog; SELECT pg_advisory_lock(40,45)",
    );
    for (const [ddl, reason] of [
      [
        "ALTER SCHEMA shared RENAME TO former; CREATE SCHEMA shared",
        "recorded namespace",
      ],
      [
        "ALTER TABLE shared.sync_metadata RENAME TO former; CREATE TABLE shared.sync_metadata (LIKE shared.former INCLUDING ALL); INSERT INTO shared.sync_metadata SELECT * FROM shared.former",
        "membership differs",
      ],
      [
        "ALTER TABLE shared.sync_metadata RENAME TO former; CREATE VIEW shared.sync_metadata AS SELECT * FROM shared.former",
        "ordinary table",
      ],
      [
        'ALTER TABLE shared.sync_metadata ALTER COLUMN "cursorId" TYPE varchar',
        "text with default collation",
      ],
      [
        'ALTER TABLE shared.sync_metadata ALTER COLUMN key TYPE text COLLATE "C"',
        "text with default collation",
      ],
    ]) {
      await db.query("SAVEPOINT pause_shape");
      await db.query(ddl);
      const before = await evidence(db);
      await expect(preprodPaused(db, bindings)).rejects.toThrow(reason);
      expect(await evidence(db)).toEqual(before);
      await db.query("ROLLBACK TO pause_shape");
    }
  });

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
  describe("wipe witness", () => {
    const allTargets = [...targets, table("preprod", "loose")];
    const cleanupTable = table("shared", "sync_metadata");
    const names = (tables: typeof targets) =>
      tables
        .map(({ schema, name }) => `ONLY ${qualified(schema, name)}`)
        .join(", ");
    const truncate = (db: Client, tables = allTargets, restart = false) =>
      db.query(
        `TRUNCATE ${names(tables)} ${restart ? "RESTART" : "CONTINUE"} IDENTITY RESTRICT`,
      );
    const clean = (db: Client) =>
      db.query(
        "DELETE FROM shared.sync_metadata WHERE pg_catalog.starts_with(key, 'preprod:')",
      );

    async function fixture() {
      const database = await copy();
      const db = await connect(database);
      await db.query(`SET search_path = pg_catalog;
        ALTER TABLE preprod.p ADD COLUMN lock_key pg_catalog.text REFERENCES shared."Lock";
        INSERT INTO shared."Lock" VALUES ('held');
        UPDATE preprod.p SET lock_key = 'held';
        INSERT INTO preprod.empty(id) VALUES (19);
        INSERT INTO mainnet.extra VALUES ('kept');
        INSERT INTO shared.sync_metadata VALUES ('preprod:cursor','cursor'), ('mainnet:cursor','cursor')`);
      const recorded = await record(db);
      const ledger = recorded.relations.find(
        (r) => r.schema === "preprod" && r.name === "ledger",
      )!.oid;
      const observer = await connect(database);
      return { db, observer, database, recorded, ledger };
    }
    type Fixture = Awaited<ReturnType<typeof fixture>>;

    async function bind(
      f: Fixture,
      tables = allTargets,
      mode: "ACCESS EXCLUSIVE" | "ACCESS SHARE" = "ACCESS EXCLUSIVE",
    ) {
      const { db, recorded, ledger } = f;
      await begin(db);
      const namespaces = await lockSchemas(db, recorded.namespaces);
      const targets = await lockRelations(
        db,
        await inventory(db, tables),
        mode,
      );
      const written = await lockRelations(
        db,
        await inventory(db, [cleanupTable]),
        "ROW EXCLUSIVE",
      );
      await refuseOutsideReferences(db, targets);
      return {
        input: { namespaces, members: recorded.members, ledger, targets },
        written,
      };
    }

    async function start(f: Fixture) {
      const { input, written } = await bind(f);
      const baseline = await heapFilenodes(f.db, input);
      return { baseline, written };
    }

    async function counts(db: Client) {
      const result = [];
      for (const { schema, name } of allTargets)
        result.push(await fresh(db, qualified(schema, name)));
      return result;
    }

    async function allNodes(db: Client) {
      const { rows } = await db.query<{ oid: string }>(
        `SELECT c.oid::pg_catalog.text FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
         WHERE n.nspname OPERATOR(pg_catalog.<>) ALL('{pg_catalog,information_schema}'::pg_catalog.name[])
           AND c.relpersistence OPERATOR(pg_catalog.<>) 't'
           AND c.relkind OPERATOR(pg_catalog.=) ANY('{r,p,m,S}'::pg_catalog."char"[])`,
      );
      return filenodes(db, rows);
    }

    async function refused(
      f: Fixture,
      run: Awaited<ReturnType<typeof start>>,
      expected = [1, 1, 3, 1],
      message?: string,
    ) {
      const outcome = wipeWitness(f.db, run.baseline, run.written);
      await outcome.catch(() => {});
      expect(f.db.getTransactionStatus()).toBe("I");
      const verifier = await connect(f.database);
      expect(await counts(verifier)).toEqual(expected);
      expect((await sentinels(verifier)).mainnet).toEqual(untouched.mainnet);
      await expect(outcome).rejects.toBeInstanceOf(RehearsalError);
      if (message) await expect(outcome).rejects.toThrow(message);
      return verifier;
    }

    it("commits exactly the target heap changes and the Preprod cleanup", async () => {
      const f = await fixture();
      await f.db.query("DELETE FROM preprod.loose");
      expect(await fresh(f.observer, "preprod.loose")).toBe(0);
      const before = await allNodes(f.observer);
      const { input, written } = await bind(f);
      const targetOids = new Set(input.targets.map(({ oid }) => oid));
      const baseline = await heapFilenodes(f.db, input);
      await truncate(f.db);
      await clean(f.db);
      await wipeWitness(f.db, baseline, written);
      expect(f.db.getTransactionStatus()).toBe("I");
      const verifier = await connect(f.database);
      expect(await counts(verifier)).toEqual([0, 0, 0, 0]);
      expect(await fresh(verifier, 'shared."Lock"')).toBe(1);
      expect(await fresh(verifier, "preprod.ledger")).toBe(1);
      expect(await fresh(verifier, "mainnet.c")).toBe(1);
      expect(await fresh(verifier, "mainnet.extra")).toBe(1);
      const observed = await sentinels(verifier);
      expect(observed.pause).toContainEqual({
        key: "mainnet:cursor",
        cursorId: "cursor",
      });
      expect({
        ...observed,
        pause: observed.pause.filter(
          (r: { key: string }) => r.key !== "mainnet:cursor",
        ),
      }).toEqual(untouched);
      const after = await allNodes(verifier);
      expect(new Set(after.keys())).toEqual(new Set(before.keys()));
      for (const [oid, node] of before)
        expect(after.get(oid) !== node).toBe(targetOids.has(oid));
    });

    it.each(["Mainnet sequence", "owned Preprod sequence"] as const)(
      "rolls back a restarted %s",
      async (which) => {
        const f = await fixture();
        const owned = which === "owned Preprod sequence";
        const seq = owned ? "preprod.empty_id_seq" : "mainnet.kept_seq";
        if (!owned)
          await f.db.query(
            `CREATE SEQUENCE ${seq} START 19; SELECT pg_catalog.nextval('${seq}')`,
          );
        const state = async (db: Client) =>
          (await db.query(`SELECT last_value, is_called FROM ${seq}`)).rows;
        const before = await state(f.observer);
        const seqRelation = (
          await f.db.query<{ oid: string }>(
            "SELECT $1::pg_catalog.regclass::pg_catalog.oid::pg_catalog.text AS oid",
            [seq],
          )
        ).rows;
        const beforeNodes = await filenodes(f.observer, seqRelation);
        const run = await start(f);
        await truncate(f.db, allTargets, owned);
        if (!owned) await f.db.query(`ALTER SEQUENCE ${seq} RESTART WITH 23`);
        expect(await filenodes(f.db, seqRelation)).not.toEqual(beforeNodes);
        const verifier = await refused(f, run);
        expect(await state(verifier)).toEqual(before);
        expect(await filenodes(verifier, seqRelation)).toEqual(beforeNodes);
      },
    );

    it("rolls back a delete on a kept Mainnet table", async () => {
      const f = await fixture();
      const before = await sentinels(f.observer);
      const run = await start(f);
      await truncate(f.db);
      await f.db.query("DELETE FROM mainnet.c");
      const verifier = await refused(f, run);
      expect(await fresh(verifier, "mainnet.c")).toBe(1);
      expect(await sentinels(verifier)).toEqual(before);
    });

    it("rolls back a kept table truncated in place", async () => {
      const f = await fixture();
      const { input, written } = await bind(f);
      await f.db.query("TRUNCATE mainnet.extra");
      const extra = await inventory(f.db, [table("mainnet", "extra")]);
      const before = await filenodes(f.db, extra);
      const baseline = await heapFilenodes(f.db, input);
      await truncate(f.db);
      await f.db.query("TRUNCATE mainnet.extra");
      expect(await filenodes(f.db, extra)).toEqual(before);
      const verifier = await refused(f, { baseline, written });
      expect(await fresh(verifier, "mainnet.extra")).toBe(1);
    });

    it("refuses a peer's committed rewrite of a kept table", async () => {
      const f = await fixture();
      const mainnet = f.recorded.relations.filter(
        (r) => r.schema === "mainnet" && r.name === "p",
      );
      const before = await filenodes(f.observer, mainnet);
      const run = await start(f);
      await truncate(f.db);
      await f.observer.query(
        "ALTER TABLE mainnet.p ALTER COLUMN note TYPE pg_catalog.text USING note OPERATOR(pg_catalog.||) ''",
      );
      expect(await filenodes(f.observer, mainnet)).not.toEqual(before);
      await refused(f, run);
    });

    it.each(["before", "after"] as const)(
      "decides a peer's addition %s the final snapshot",
      async (when) => {
        const f = await fixture();
        const run = await start(f);
        await truncate(f.db);
        const addTable = () =>
          f.observer.query(
            "CREATE TABLE preprod.new_table(id pg_catalog.int4)",
          );
        if (when === "before") {
          await addTable();
          await refused(f, run);
        } else {
          const query = f.db.query.bind(f.db);
          let pending = true;
          const writer = Object.create(f.db) as Client;
          writer.query = (async (sql: string, values?: unknown[]) => {
            const result = await query(sql, values);
            if (pending && sql.includes("pg_catalog.pg_class")) {
              pending = false;
              await addTable();
            }
            return result;
          }) as Client["query"];
          await wipeWitness(writer, run.baseline, run.written);
          expect(await counts(await connect(f.database))).toEqual([0, 0, 0, 0]);
        }
        expect(
          await fresh(await connect(f.database), "preprod.new_table"),
        ).toBe(0);
      },
    );

    it("refuses changed recorded membership before a target can be wiped", async () => {
      const f = await fixture();
      await f.observer.query(`BEGIN; DROP TABLE preprod.loose; ALTER TABLE mainnet.extra SET SCHEMA preprod;
        ALTER TABLE preprod.extra RENAME TO loose; COMMIT`);
      const { input } = await bind(f);
      await expect(heapFilenodes(f.db, input)).rejects.toBeInstanceOf(
        RehearsalError,
      );
      await f.db.query("ROLLBACK");
      const verifier = await connect(f.database);
      expect(await counts(verifier)).toEqual([1, 1, 3, 1]);
      expect(
        (
          await verifier.query(
            "SELECT FROM preprod.loose WHERE id OPERATOR(pg_catalog.=) 'kept'",
          )
        ).rowCount,
      ).toBe(1);
    });

    it("refuses a target list that leaves out a Preprod table", async () => {
      const f = await fixture();
      const { input } = await bind(f, targets);
      await expect(heapFilenodes(f.db, input)).rejects.toBeInstanceOf(
        RehearsalError,
      );
      await f.db.query("ROLLBACK");
      expect(await counts(await connect(f.database))).toEqual([1, 1, 3, 1]);
    });

    it("requires a new heap for every target", async () => {
      const f = await fixture();
      const run = await start(f);
      await truncate(f.db, targets);
      await refused(f, run);
    });

    it("requires a new heap for an empty target", async () => {
      const f = await fixture();
      await f.db.query("DELETE FROM preprod.loose");
      expect(await fresh(f.observer, "preprod.loose")).toBe(0);
      const run = await start(f);
      await truncate(f.db, targets);
      await refused(f, run, [1, 1, 3, 0]);
    });

    it("rolls back with an open holdable cursor", async () => {
      const f = await fixture();
      const run = await start(f);
      await truncate(f.db);
      await f.db.query("DECLARE wipe_cursor CURSOR WITH HOLD FOR SELECT 1");
      await refused(f, run);
    });

    it("refuses a wipe whose caller holds a savepoint", async () => {
      const f = await fixture();
      const run = await start(f);
      await truncate(f.db);
      await f.db.query("SAVEPOINT caller_hold");
      await refused(
        f,
        run,
        [1, 1, 3, 1],
        "The wipe requires a top-level transaction.",
      );
    });

    it.each([
      ["cleanup table", "shared.sync_metadata", "DEFERRED"],
      ["target", "preprod.loose", "IMMEDIATE"],
    ])(
      "rolls back with a deferrable trigger on a %s",
      async (_, relation, timing) => {
        const f = await fixture();
        await f.db.query(`CREATE FUNCTION shared.no_op() RETURNS pg_catalog.trigger LANGUAGE plpgsql
        AS 'BEGIN RETURN NULL; END';
        CREATE CONSTRAINT TRIGGER wipe_check AFTER DELETE ON ${relation}
        DEFERRABLE INITIALLY ${timing} FOR EACH ROW EXECUTE FUNCTION shared.no_op()`);
        const run = await start(f);
        await truncate(f.db);
        await clean(f.db);
        const verifier = await refused(f, run);
        expect(await fresh(verifier, "shared.sync_metadata")).toBe(3);
      },
    );

    it.each(["same", "other"] as const)(
      "rolls back a later transaction on the %s client",
      async (client) => {
        const f = await fixture();
        const { baseline } = await start(f);
        await f.db.query("ROLLBACK");
        const db = client === "same" ? f.db : await connect(f.database);
        await db.query("SET search_path = pg_catalog");
        const writer = { ...f, db };
        const { written } = await bind(writer);
        await truncate(db);
        await db.query(
          "INSERT INTO shared.sync_metadata VALUES ('receipt', 'done')",
        );
        const verifier = await refused(writer, { baseline, written });
        expect(await fresh(verifier, "shared.sync_metadata")).toBe(3);
      },
    );

    it("refuses a completed wipe's baseline on an idle client", async () => {
      const f = await fixture();
      const run = await start(f);
      await truncate(f.db);
      await wipeWitness(f.db, run.baseline, run.written);
      await f.db.query(
        "SET row_security = off; SET default_transaction_read_only = on",
      );
      await expect(
        wipeWitness(f.db, run.baseline, run.written),
      ).rejects.toBeInstanceOf(RehearsalError);
      const verifier = await connect(f.database);
      expect(await counts(verifier)).toEqual([0, 0, 0, 0]);
      expect((await sentinels(verifier)).mainnet).toEqual(untouched.mainnet);
    });

    it("rolls back a share row exclusive lock on a cleanup table", async () => {
      const f = await fixture();
      const run = await start(f);
      await truncate(f.db);
      await f.db.query(
        "LOCK TABLE ONLY shared.sync_metadata IN SHARE ROW EXCLUSIVE MODE",
      );
      await refused(f, run);
    });

    it("checks a deferred cleanup trigger's write before committing", async () => {
      const f = await fixture();
      await f.db.query(`CREATE FUNCTION shared.clear_child() RETURNS pg_catalog.trigger LANGUAGE plpgsql
        AS 'BEGIN DELETE FROM mainnet.c; RETURN NULL; END';
        CREATE CONSTRAINT TRIGGER cleanup_child AFTER DELETE ON shared.sync_metadata
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shared.clear_child()`);
      const run = await start(f);
      await truncate(f.db);
      await clean(f.db);
      const verifier = await refused(f, run);
      expect(await fresh(verifier, "mainnet.c")).toBe(1);
      expect(await fresh(verifier, "shared.sync_metadata")).toBe(3);
    });

    it("ends a refused wipe before its caller can commit", async () => {
      const f = await fixture();
      const run = await start(f);
      await truncate(f.db);
      await f.db.query("DELETE FROM mainnet.c");
      let status;
      await wipeWitness(f.db, run.baseline, run.written).catch(
        async (error) => {
          expect(error).toBeInstanceOf(RehearsalError);
          status = f.db.getTransactionStatus();
          await f.db.query("COMMIT");
        },
      );
      const verifier = await connect(f.database);
      expect(await fresh(verifier, "mainnet.c")).toBe(1);
      expect(await counts(verifier)).toEqual([1, 1, 3, 1]);
      expect(status).toBe("I");
    });

    describe.each(["baseline", "final witness"] as const)(
      "%s session",
      (phase) => {
        it.each([
          "REPEATABLE READ",
          "SERIALIZABLE",
          "READ UNCOMMITTED",
          "row_security",
          "search_path",
          "session-local text",
        ])("refuses %s", async (setting) => {
          const f = await fixture();
          const { input, written } = await bind(f);
          const baseline = await heapFilenodes(f.db, input);
          const isolation = ![
            "row_security",
            "search_path",
            "session-local text",
          ].includes(setting);
          if (phase === "baseline" || isolation) {
            await f.db.query("ROLLBACK");
            await begin(f.db, isolation ? `ISOLATION LEVEL ${setting}` : "");
            await f.db.query(
              `LOCK TABLE ${names(allTargets)} IN ACCESS EXCLUSIVE MODE`,
            );
          }
          if (setting === "row_security")
            await f.db.query("SET LOCAL row_security = on");
          if (setting === "search_path")
            await f.db.query("SET LOCAL search_path = public");
          if (setting === "session-local text")
            await f.db.query("CREATE DOMAIN pg_temp.text AS pg_catalog.text");
          if (phase === "baseline") {
            await expect(heapFilenodes(f.db, input)).rejects.toBeInstanceOf(
              RehearsalError,
            );
            await f.db.query("ROLLBACK");
          } else {
            await truncate(f.db);
            await refused(
              f,
              { baseline, written },
              [1, 1, 3, 1],
              isolation
                ? "Placement checks read after their locks: READ COMMITTED only."
                : undefined,
            );
          }
          expect(await counts(await connect(f.database))).toEqual([1, 1, 3, 1]);
        });
      },
    );

    it.each(["outside Preprod", "only access-share locked"] as const)(
      "refuses a target %s",
      async (which) => {
        const f = await fixture();
        const outside = which === "outside Preprod";
        const extra = table("mainnet", "extra");
        const { input } = await bind(
          f,
          outside ? [...allTargets, extra] : allTargets,
          outside ? "ACCESS EXCLUSIVE" : "ACCESS SHARE",
        );
        const check = outside
          ? "mainnet.extra is not a locked ordinary Preprod target."
          : "is not a locked ordinary Preprod target.";
        await expect(heapFilenodes(f.db, input)).rejects.toThrow(check);
        await f.db.query("ROLLBACK");
        expect(await counts(await connect(f.database))).toEqual([1, 1, 3, 1]);
        expect(await fresh(await connect(f.database), "mainnet.extra")).toBe(1);
      },
    );
  });
});

// PostgreSQL 17 measured 1.25 s for the slowest record case, including its moved fixture.
// The four-file gates measured 1.46 s on 17 and 1.78 s on 18 against the 30 s case limit.
describe.skipIf(!databaseUrl)("placement record", { timeout }, () => {
  const { name, schema } = placementRecord;
  const table = qualified(schema, name);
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

    it("rejects a queued BEGIN at callback return", async () => {
      const observer = await connect(migrated);
      await observer.query("CREATE TABLE public.callback_work (id int)");
      await expect(
        withPlacement(target(), async ({ db }) => {
          void db.query("BEGIN");
        }),
      ).rejects.toThrow("Placement callback left a transaction open.");
      await released(observer);
      expect(
        (await observer.query("SELECT id FROM public.callback_work")).rows,
      ).toEqual([]);
    });

    it("rejects a COMMIT sent while the lock witness runs", async () => {
      const observer = await connect(migrated);
      await expect(
        withPlacement(target(), async ({ db }) => {
          await db.query("BEGIN");
          // The next tick runs after withPlacement sends its witness, so the empty driver queue raises no notice.
          process.nextTick(
            () =>
              void db
                .query("COMMIT; SELECT pg_catalog.pg_advisory_unlock(40, 45)")
                .catch(() => {}),
          );
        }),
      ).rejects.toThrow("Placement callback left a transaction open.");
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
    const step = (role: Role = "mainnet") => ({
      role,
      destination,
      runId: "deployment",
      artifact: digest("artifact"),
      ledger: digest("ledger"),
    });
    async function acquire(db: Client) {
      await db.query(
        "SET search_path = pg_catalog; SELECT pg_catalog.pg_advisory_lock(40,45)",
      );
    }
    async function refused(
      db: Client,
      run: () => Promise<unknown>,
      reason?: string,
    ) {
      const before = await evidence(db);
      await expect(run()).rejects.toThrow(reason ?? RehearsalError);
      expect(await evidence(db)).toEqual(before);
    }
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
      if (record.origin !== "move") throw new Error("Expected move.");
      const before = await evidence(db);
      await expect(
        createRecord(db, destination, pending, runId, record.delta),
      ).rejects.toThrow(RehearsalError);
      expect(await evidence(db)).toEqual(before);
      await acquire(db);
      expect(await checkpoint(db, "99999999999999999999", step())).toBe(
        "conflict",
      );
      expect(await evidence(db)).toEqual(before);
      expect(await checkpoint(db, "1", step())).toBe("conflict");
      expect(await evidence(db)).toEqual(before);
      let revision = 0;
      for (const role of placementSchemas.filter((s) => s !== "public")) {
        const input = step(role);
        expect(await checkpoint(db, String(revision++), input)).toBe(
          "advanced",
        );
        expect(await sealReceipt(db, String(revision++), input)).toBe(
          "advanced",
        );
        const sealed = await readPlacement(db, destination);
        expect(sealed).toMatchObject({
          record: { receipts: { [role]: "resolved on move" } },
        });
        await refused(db, () => sealReceipt(db, String(revision), input));
        expect(await stepEnd(db, String(revision++), input)).toBe("advanced");
      }
      expect(await observed(db)).toMatchObject({
        state: "ready",
        record: { revision: String(revision), checkpoint: null },
      });
      expect(await checkpoint(db, String(revision++), step())).toBe("advanced");
      expect(await observed(db)).toMatchObject({
        state: "ready",
        record: { checkpoint: { role: "mainnet" } },
      });
    });

    it("publishes the step and its catalog members only on commit", async () => {
      const { db, database } = fixture;
      const observer = await connect(database);
      await begin(observer);
      await acquire(db);
      const input = step();
      const { destination: _destination, ...identity } = input;
      expect(await checkpoint(db, "0", input)).toBe("advanced");
      expect(await observed(observer)).toMatchObject({
        state: "pending",
        record: { checkpoint: null },
      });
      await db.query("COMMIT");
      const members = (
        await observer.query({
          text: `SELECT c.relname,c.oid::text FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname=$1 AND c.relkind IN ('r','p') ORDER BY c.relname COLLATE pg_catalog."C"`,
          values: [input.role],
          rowMode: "array",
        })
      ).rows;
      expect(members.length).toBeGreaterThan(0);
      expect(await observed(observer)).toMatchObject({
        state: "pending",
        record: { revision: "1", checkpoint: { ...identity, members } },
      });
      await begin(db);
      await refused(db, () => checkpoint(db, "1", input));
      for (const wrong of [step("shared"), { ...input, runId: "another" }]) {
        await refused(db, () => stepEnd(db, "1", wrong));
        await refused(db, () => sealReceipt(db, "1", wrong));
        await refused(db, () =>
          reseal(db, "1", { ...wrong, added: [], removed: [] }),
        );
      }
      expect(await stepEnd(db, "1", input)).toBe("advanced");
      await db.query("COMMIT");
      expect(await observed(observer)).toMatchObject({
        state: "pending",
        record: { revision: "2", checkpoint: null },
      });
    });

    it("reseals only the declared table additions and removals in the open role", async () => {
      const { db } = fixture;
      await acquire(db);
      const input = step();
      const change = (added: string[], removed: string[]) =>
        reseal(db, "1", { ...input, added, removed });
      await refused(db, () =>
        reseal(db, "0", { ...input, added: [], removed: [] }),
      );
      await refused(db, () => sealReceipt(db, "0", input));
      await refused(db, () => stepEnd(db, "0", input));
      expect(await checkpoint(db, "0", input)).toBe("advanced");
      await refused(db, () => change(["absent"], []));
      await refused(db, () => change([], ["Agent"]));
      await db.query("SAVEPOINT initial_step");
      for (const [ddl, added, removed] of [
        [
          'ALTER TABLE mainnet."Agent" RENAME TO renamed',
          ["renamed"],
          ["Agent"],
        ],
        [
          'DROP TABLE mainnet."Agent" CASCADE; CREATE TABLE mainnet."Agent" (id int)',
          ["Agent"],
          ["Agent"],
        ],
        ["CREATE TABLE mainnet.undeclared(id int)", [], []],
      ] as const) {
        await db.query(ddl);
        expect(await readPlacement(db, destination)).toMatchObject({
          state: "step",
          role: input.role,
        });
        await refused(db, () => change([...added], [...removed]));
        await db.query("ROLLBACK TO initial_step");
      }
      await db.query("CREATE TABLE mainnet.added (id int)");
      expect(await observed(db)).toMatchObject({
        state: "step",
        role: input.role,
      });
      await refused(db, () => sealReceipt(db, "1", input));
      await refused(db, () => stepEnd(db, "1", input));
      await refused(db, () => checkpoint(db, "1", input));
      await db.query(
        "SAVEPOINT other_schema; CREATE TABLE preprod.wrong (id int)",
      );
      expect(await observed(db)).toEqual({
        state: "invalid",
        check: "binding membership.preprod",
      });
      await refused(
        db,
        () => change(["added"], []),
        "binding membership.preprod",
      );
      await db.query("ROLLBACK TO other_schema");
      await refused(db, () => change(["added", "added"], []));
      expect(await change(["added"], [])).toBe("advanced");
      const state = await observed(db);
      if (state.state !== "pending")
        throw new Error("Expected a bound record.");
      expect(state.record.bindings.membership.mainnet).toBe(
        (await membership(db, state.record.bindings.namespaces)).mainnet,
      );
      await db.query("DROP TABLE mainnet.added");
      expect(
        await reseal(db, "2", { ...input, added: [], removed: ["added"] }),
      ).toBe("advanced");
      expect(await observed(db)).toMatchObject({
        state: "pending",
        record: { revision: "3" },
      });
    });

    it("binds a split ledger to its namespace and OID once proved", async () => {
      const { db } = fixture;
      await acquire(db);
      const input = step("preprod");
      expect(await checkpoint(db, "0", input)).toBe("advanced");
      await db.query(
        "CREATE TABLE preprod._prisma_migrations (LIKE public._prisma_migrations)",
      );
      expect(await readPlacement(db, destination)).toMatchObject({
        state: "step",
        role: "preprod",
      });
      expect(
        await reseal(db, "1", {
          ...input,
          added: ["_prisma_migrations"],
          removed: [],
        }),
      ).toBe("advanced");
      const oid = (
        await db.query(
          "SELECT 'preprod._prisma_migrations'::regclass::oid::text AS oid",
        )
      ).rows[0].oid;
      expect(await observed(db)).toMatchObject({
        state: "pending",
        record: { splitLedgerOids: { preprod: oid } },
      });
      await db.query(
        "DROP TABLE preprod._prisma_migrations; CREATE TABLE preprod._prisma_migrations (LIKE public._prisma_migrations)",
      );
      expect(await observed(db)).toEqual({
        state: "invalid",
        check: "binding splitLedgerOids.preprod",
      });
      await refused(
        db,
        () => stepEnd(db, "2", input),
        "splitLedgerOids.preprod",
      );
    });

    it("refuses every transition and child on an unrecorded or inconsistent layout", async () => {
      const { db } = fixture;
      await db.query("COMMIT");
      const oldDatabase = await copy();
      const old = await connect(oldDatabase);
      for (const [client, ddl, verdict] of [
        [old, "", "old-public"],
        [
          db,
          "CREATE TABLE mainnet.drift(id int)",
          "binding membership.mainnet",
        ],
        [db, `DROP TABLE ${table}`, "unrecorded-split"],
      ] as const) {
        if (ddl) await client.query(ddl);
        await acquire(client);
        await begin(client);
        for (const run of [
          () => checkpoint(client, "0", step()),
          () => reseal(client, "0", { ...step(), added: [], removed: [] }),
          () => sealReceipt(client, "0", step()),
          () => stepEnd(client, "0", step()),
        ])
          await refused(client, run, verdict);
        await client.query("COMMIT");
        const observer = await connect(
          client === old ? oldDatabase : fixture.database,
        );
        await begin(observer);
        const before = await evidence(observer);
        let ran = false;
        const child = async () => {
          ran = true;
        };
        await expect(holdSchemas(client, step(), child)).rejects.toThrow(
          RehearsalError,
        );
        expect(ran).toBe(false);
        expect(await evidence(observer)).toEqual(before);
        await close(observer);
      }
    });

    it("validates every field of the committed checkpoint", async () => {
      const { db } = fixture;
      await acquire(db);
      expect(await checkpoint(db, "0", step())).toBe("advanced");
      for (const expr of [
        "payload #- '{checkpoint,members}'",
        "jsonb_set(payload,'{checkpoint,extra}','true')",
        "jsonb_set(payload,'{checkpoint,role}','\"elsewhere\"')",
        "jsonb_set(payload,'{checkpoint,ledger}','\"x\"')",
        "jsonb_set(payload,'{checkpoint,artifact}','\"x\"')",
        "jsonb_set(payload,'{checkpoint,members}','[[\"a\",false]]')",
        "jsonb_set(payload,'{checkpoint,members}','[]')",
        "payload - 'splitLedgerOids'",
        "jsonb_set(payload,'{splitLedgerOids,preprod}','false')",
      ]) {
        await db.query("SAVEPOINT format");
        await db.query(`UPDATE ${table} SET payload=${expr}`);
        expect(await observed(db)).toEqual({
          state: "invalid",
          check: "record format",
        });
        await db.query("ROLLBACK TO format");
      }
    });

    it("requires the placement lock and catalog path at every operation", async () => {
      const { db } = fixture;
      const input = step();
      const state = await readPlacement(db, destination);
      if (state.state !== "pending") throw new Error("Expected pending.");
      await db.query("SET search_path = pg_catalog");
      const bindings = state.record.bindings;
      const check = async (db: Client) => {
        for (const run of [
          () => checkpoint(db, "0", input),
          () => stepEnd(db, "0", input),
          () => sealReceipt(db, "0", input),
          () => reseal(db, "0", { ...input, added: [], removed: [] }),
          () =>
            holdSchemas(db, input, async () => {
              throw new Error("Unexpected child.");
            }),
          () => preprodPaused(db, bindings),
        ]) {
          await refused(db, run, "Placement lock and catalog path required.");
        }
      };
      expect(
        await withPlacement(
          {
            ...destination,
            pgConfig: { ...destination.pgConfig, database: fixture.database },
          },
          async ({ db: holder }) => {
            await check(db);
            await begin(holder);
            await holder.query("SET search_path = public, pg_catalog");
            await check(holder);
            await holder.query("ROLLBACK");
            return true;
          },
        ),
      ).toEqual({ outcome: "done", value: true });
    });

    it("holds the record against index changes and requires only its primary index", async () => {
      const { db, database } = fixture;
      const peer = await connect(database);
      const pid = (await db.query("SELECT pg_backend_pid() AS pid")).rows[0]
        .pid;
      await acquire(db);
      await peer.query(`BEGIN; LOCK TABLE ${table} IN SHARE MODE`);
      const writing = checkpoint(db, "0", step());
      void writing.catch(() => {});
      try {
        const waiting = () =>
          admin.query(
            "SELECT mode FROM pg_catalog.pg_locks WHERE pid=$1 AND NOT granted",
            [pid],
          );
        await expect
          .poll(async () => (await waiting()).rowCount, { timeout })
          .toBe(1);
        expect((await waiting()).rows).toEqual([
          { mode: "ShareRowExclusiveLock" },
        ]);
      } finally {
        await peer.query("COMMIT");
        await writing;
      }
      expect(await writing).toBe("advanced");
      await db.query(`CREATE INDEX record_revision ON ${table} (revision)`);
      for (const run of [
        () => checkpoint(db, "1", step()),
        () => reseal(db, "1", { ...step(), added: [], removed: [] }),
        () => sealReceipt(db, "1", step()),
        () => stepEnd(db, "1", step()),
      ])
        await refused(db, run, "Placement record indexes differ.");
    });

    it("holds the recorded schemas read only through the child and releases them on return or throw", async () => {
      const { db: peer, database } = fixture;
      await peer.query("COMMIT");
      const renamer = await connect(database);
      const pid = (await renamer.query("SELECT pg_backend_pid() AS pid"))
        .rows[0].pid;
      const target = {
        ...destination,
        pgConfig: { ...destination.pgConfig, database },
      };
      expect(
        await withPlacement(target, async ({ db }) => {
          await begin(db);
          expect(await checkpoint(db, "0", step())).toBe("advanced");
          await db.query("CREATE TABLE mainnet.holder_dml (id int)");
          expect(
            await reseal(db, "1", {
              ...step(),
              added: ["holder_dml"],
              removed: [],
            }),
          ).toBe("advanced");
          await db.query(
            "COMMIT; SET idle_in_transaction_session_timeout='1s'; SET transaction_timeout='1s'",
          );
          await db.query("CREATE TEMP TABLE holder_writes (id int)");
          for (const fail of [false, true]) {
            let rename: Promise<unknown> | undefined;
            const error = new Error("Child failed.");
            try {
              const holding = holdSchemas(db, step(), async () => {
                const {
                  rows: [settings],
                } =
                  await db.query(`SELECT current_setting('transaction_read_only') AS ro,
                current_setting('idle_in_transaction_session_timeout') AS idle, current_setting('transaction_timeout') AS tx`);
                expect(settings).toEqual({ ro: "on", idle: "0", tx: "0" });
                await db.query("INSERT INTO pg_temp.holder_writes VALUES (1)");
                await peer.query(
                  "BEGIN; CREATE TABLE mainnet.h (id int); LOCK TABLE mainnet.holder_dml IN ROW EXCLUSIVE MODE NOWAIT; INSERT INTO mainnet.holder_dml VALUES (1); COMMIT",
                );
                expect(
                  (
                    await peer.query(
                      "SELECT count(*)::int AS n FROM mainnet.holder_dml",
                    )
                  ).rows,
                ).toEqual([{ n: 1 }]);
                rename = renamer.query(
                  "ALTER SCHEMA mainnet RENAME TO displaced",
                );
                await expect
                  .poll(
                    async () =>
                      (
                        await admin.query(
                          "SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND NOT granted AND locktype='object'",
                          [pid],
                        )
                      ).rowCount,
                    { timeout },
                  )
                  .toBe(1);
                if (fail) throw error;
                return "finished";
              });
              if (fail) await expect(holding).rejects.toBe(error);
              else await expect(holding).resolves.toBe("finished");
            } finally {
              await rename;
            }
            expect(db.getTransactionStatus()).toBe("I");
            expect(
              (await db.query("TABLE pg_temp.holder_writes")).rows,
            ).toEqual([]);
            expect(
              (
                await peer.query(
                  "SELECT to_regnamespace('displaced') IS NOT NULL AS renamed",
                )
              ).rows,
            ).toEqual([{ renamed: true }]);
            await peer.query(
              "ALTER SCHEMA displaced RENAME TO mainnet; DROP TABLE mainnet.h; DELETE FROM mainnet.holder_dml",
            );
          }
          return true;
        }),
      ).toEqual({ outcome: "done", value: true });
    });

    it("admits only a committed matching step and witnesses the same holder transaction", async () => {
      const { db, database } = fixture;
      const peer = await connect(database);
      await acquire(db);
      const input = step();
      let ran = false;
      const child = async () => {
        ran = true;
      };
      expect(await checkpoint(db, "0", input)).toBe("advanced");
      await refused(db, () => holdSchemas(db, input, child), "idle session");
      await db.query("ROLLBACK");
      // The session lock survives the rollback. Establish the catalog path at session scope.
      await db.query("SET search_path=pg_catalog");
      await begin(peer);
      await refused(
        peer,
        () => holdSchemas(db, input, child),
        "Matching open placement step",
      );
      await begin(db);
      expect(await checkpoint(db, "0", input)).toBe("advanced");
      await db.query("COMMIT");
      for (const wrong of [step("shared"), { ...input, runId: "another" }])
        await refused(
          peer,
          () => holdSchemas(db, wrong, child),
          "Matching open placement step",
        );
      const before = await evidence(peer);
      await expect(
        holdSchemas(db, input, () =>
          db.query("CREATE TABLE mainnet.read_only(id int)"),
        ),
      ).rejects.toMatchObject({ code: "25006" });
      expect(await evidence(peer)).toEqual(before);
      for (const end of ["COMMIT", "ROLLBACK; BEGIN READ ONLY"])
        await refused(
          peer,
          () => holdSchemas(db, input, () => db.query(end)),
          "Schema holder ended before the child.",
        );
      await peer.query(
        "COMMIT; CREATE TABLE mainnet.retry(id int); BEGIN; SET LOCAL row_security=off",
      );
      expect(await readPlacement(peer, destination)).toMatchObject({
        state: "step",
        role: "mainnet",
      });
      const drifted = await evidence(peer);
      expect(await holdSchemas(db, input, async () => true)).toBe(true);
      expect(await evidence(peer)).toEqual(drifted);
      await peer.query("COMMIT");
      await peer.query(
        "ALTER SCHEMA mainnet RENAME TO swapping; ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA swapping RENAME TO preprod",
      );
      await begin(peer);
      await refused(
        peer,
        () => holdSchemas(db, input, child),
        "namespaces.mainnet",
      );
      expect(ran).toBe(false);
      expect(db.getTransactionStatus()).toBe("I");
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
      await acquire(db);
      await refused(db, () => checkpoint(db, "0", step()), "record row count");
      expect(
        (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
      ).toBe(0);
    });

    it("checks the complete format and revision", async () => {
      const { db } = fixture;
      for (const expr of [
        `payload || '{"format":2}'`,
        `payload - 'runId'`,
        `payload - 'checkpoint'`,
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
      [
        "membership",
        "CREATE TABLE mainnet.late (id int)",
        "binding membership.mainnet",
      ],
      [
        "record grants",
        `GRANT SELECT ON ${table} TO PUBLIC`,
        "record table shape",
      ],
    ])(
      "rechecks %s changed after the checkpoint proof",
      async (_fact, change, reason) => {
        const { db, database } = fixture;
        await acquire(db);
        const peer = await connect(database);
        const barrier = afterRecordRead(db, () => peer.query(change));
        await expect(checkpoint(barrier, "0", step())).rejects.toThrow(reason);
        expect(
          (
            await db.query(
              `SELECT revision,payload->'checkpoint' AS checkpoint FROM ${table}`,
            )
          ).rows,
        ).toEqual([{ revision: "0", checkpoint: null }]);
      },
    );

    it.each([
      [
        "the record name stays bound while a transition runs",
        "ALTER SCHEMA public RENAME TO held_public",
        "object",
      ],
      [
        "a peer update waits and matches no row at the old revision",
        `UPDATE ${table} SET revision=revision WHERE revision=0`,
        "relation",
      ],
    ] as const)("%s", async (_rule, sql, locktype) => {
      const { db, database } = fixture;
      await db.query("COMMIT");
      await begin(db);
      await acquire(db);
      const peer = await connect(database);
      const pid = (await peer.query("SELECT pg_backend_pid() AS pid")).rows[0]
        .pid;
      const anchor = (await peer.query(`SELECT tableoid FROM ${table}`)).rows[0]
        .tableoid;
      await peer.query("BEGIN");
      let pending: Promise<QueryResult> | undefined;
      let finished = false;
      const barrier = afterRecordRead(db, async () => {
        if (locktype === "object") {
          expect(
            (
              await db.query(`SELECT FROM pg_catalog.pg_locks WHERE pid=pg_backend_pid()
            AND granted AND locktype='object' AND classid='pg_namespace'::regclass
            AND objid='public'::regnamespace`)
            ).rowCount,
          ).toBe(1);
        }
        pending = peer.query(sql).finally(() => {
          finished = true;
        });
        void pending.catch(() => {});
        await expect
          .poll(
            async () =>
              finished ||
              (
                await admin.query(
                  "SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND NOT granted AND locktype=$2",
                  [pid, locktype],
                )
              ).rowCount === 1,
            { timeout },
          )
          .toBe(true);
        expect(finished).toBe(false);
      });
      try {
        expect(await checkpoint(barrier, "0", step())).toBe("advanced");
        await db.query("COMMIT");
        const result = await pending;
        if (locktype === "relation") expect(result?.rowCount).toBe(0);
        else expect(result?.command).toBe("ALTER");
      } finally {
        if (db.getTransactionStatus() !== "I") await db.query("ROLLBACK");
        await pending;
        await peer.query("ROLLBACK");
      }
      expect(
        (
          await peer.query(
            `SELECT tableoid, revision, payload->'checkpoint'->>'runId' AS run FROM ${table}`,
          )
        ).rows,
      ).toEqual([{ tableoid: anchor, revision: "1", run: step().runId }]);
    });

    it.each([
      ["stepEnd", stepEnd],
      ["sealReceipt", sealReceipt],
      [
        "reseal",
        (db: Client, revision: string, input: ReturnType<typeof step>) =>
          reseal(db, revision, { ...input, added: [], removed: [] }),
      ],
    ] as const)(
      "%s refuses a membership change at the same revision",
      async (_operation, transition) => {
        const { db, database } = fixture;
        const peer = await connect(database);
        await acquire(db);
        expect(await checkpoint(db, "0", step())).toBe("advanced");
        await db.query("COMMIT");
        const before = (await peer.query(`TABLE ${table}`)).rows;
        await begin(db);
        const barrier = afterRecordRead(db, () =>
          peer.query("CREATE TABLE mainnet.late (id int)"),
        );
        await expect(transition(barrier, "1", step())).rejects.toThrow(
          "Placement state changed during advance.",
        );
        expect((await db.query(`TABLE ${table}`)).rows).toEqual(before);
      },
    );

    it.each(["maximum revision", "read-only transaction"])(
      "refuses an advance with a %s and keeps the transaction usable",
      async (condition) => {
        const { db } = fixture;
        await acquire(db);
        let revision = "0";
        if (condition === "maximum revision") {
          expect(await checkpoint(db, "0", step())).toBe("advanced");
          expect(await stepEnd(db, "1", step())).toBe("advanced");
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
        await expect(checkpoint(db, revision, step())).rejects.toThrow(
          RehearsalError,
        );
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
      await acquire(a);
      expect(await checkpoint(a, "0", step())).toBe("advanced");
      // Hand over the session lock while the winner still holds its record-table lock.
      await a.query("SELECT pg_catalog.pg_advisory_unlock(40,45)");
      await acquire(b);
      const loser = checkpoint(b, "0", step());
      void loser.catch(() => {});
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
        await loser;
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
        state: "pending",
        record: { revision: "1", checkpoint: { role: "mainnet" } },
      });
    });
  });

  describe("whole-empty bootstrap", () => {
    const bootstrapDbs = new Set<string>();

    async function emptyDatabase(tag: string) {
      const database = `empty_${tag}_${randomBytes(5).toString("hex")}`;
      await admin.query(
        `CREATE DATABASE ${quote(database)} TEMPLATE template0`,
      );
      databases.add(database);
      bootstrapDbs.add(database);
      return database;
    }

    async function dropNow(database: string) {
      await expect
        .poll(
          async () =>
            (
              await admin.query(
                "SELECT FROM pg_catalog.pg_stat_activity WHERE datname = $1",
                [database],
              )
            ).rowCount,
          { timeout },
        )
        .toBe(0);
      await admin.query(`DROP DATABASE IF EXISTS ${quote(database)}`);
      databases.delete(database);
      bootstrapDbs.delete(database);
    }

    afterEach(async () => {
      for (const db of sessions) await close(db);
      for (const database of [...bootstrapDbs]) await dropNow(database);
    }, hookTimeout);

    const endpoint = (
      database: string,
      endpointDigest = destination.endpointDigest,
    ) => ({
      endpointDigest,
      pgConfig: { ...destination.pgConfig, database },
    });

    async function assertUnchangedEmpty(database: string) {
      const observer = await connect(database);
      try {
        const { rows: schemas } = await observer.query<{ nspname: string }>(
          `SELECT nspname FROM pg_catalog.pg_namespace
           WHERE nspname = ANY(ARRAY['shared','mainnet','preprod']::pg_catalog.name[])`,
        );
        expect(schemas).toEqual([]);
        const { rows: records } = await observer.query(
          `SELECT FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relname = $1`,
          [name],
        );
        expect(records).toEqual([]);
      } finally {
        await close(observer);
      }
    }

    function afterRecordInsert(db: Client, change: () => Promise<unknown>) {
      let fired = false;
      return new Proxy(db, {
        get(target, key, receiver) {
          if (key !== "query") return Reflect.get(target, key, receiver);
          return async (query: string, values?: unknown[]) => {
            const result = await target.query(query, values);
            if (
              !fired &&
              typeof query === "string" &&
              query.includes(`INSERT INTO ${table}`)
            ) {
              fired = true;
              await change();
            }
            return result;
          };
        },
      });
    }

    it("bootstraps an empty database with canonical schemas and an empty-origin pending record", async () => {
      const targetDb = await emptyDatabase("pos");
      const templateDb = await emptyDatabase("tpl");
      const runId = randomUUID();
      const targetDest = endpoint(targetDb);
      const templateDest = endpoint(templateDb);

      const result = await withPlacement(targetDest, ({ db }) =>
        bootstrapEmpty(db, targetDest, templateDest, runId),
      );
      expect(result.outcome).toBe("done");
      if (result.outcome !== "done") throw new Error("Expected done.");

      const observer = await connect(targetDb);
      await begin(observer);
      await lockSchemas(observer);
      const read = await readPlacement(observer, targetDest);
      expect(read).toEqual({ state: "pending", record: result.value });
      if (read.state !== "pending") throw new Error("Expected pending.");
      expect(read.record).toMatchObject({
        format: 1,
        revision: "0",
        origin: "empty",
        runId,
        checkpoint: null,
        delta: null,
        bindings: {
          databaseName: targetDb,
          endpointDigest: destination.endpointDigest,
          ledgerOid: null,
        },
        receipts: {
          shared: "pending",
          mainnet: "pending",
          preprod: "pending",
        },
      });

      const schemaMetaSql = `SELECT nspname, nspowner::pg_catalog.text AS owner, nspacl::pg_catalog.text AS acl
        FROM pg_catalog.pg_namespace
        WHERE nspname = ANY(ARRAY['shared','mainnet','preprod']::pg_catalog.name[])
        ORDER BY nspname COLLATE pg_catalog."C"`;
      const bootstrappedSchemas = (await observer.query(schemaMetaSql)).rows;
      const moved = await recorded();
      const movedSchemas = (await moved.db.query(schemaMetaSql)).rows;
      expect(bootstrappedSchemas).toEqual(movedSchemas);

      await expect(
        checkPendingMove(observer, destination.endpointDigest, runId),
      ).rejects.toThrow("Check placement record: origin differs.");
    });

    it("refuses an old-public migrated database and a recorded split database without modifying them", async () => {
      const templateDb = await emptyDatabase("tpl");
      const templateDest = endpoint(templateDb);

      const oldTarget = endpoint(migrated);
      const beforeOld = await connect(migrated);
      const oldEvidence = await evidence(beforeOld);
      await close(beforeOld);
      expect(
        await withPlacement(oldTarget, async ({ db }) => {
          await expect(
            bootstrapEmpty(db, oldTarget, templateDest, randomUUID()),
          ).rejects.toThrow(/Database is not empty: pg_/);
          return true;
        }),
      ).toEqual({ outcome: "done", value: true });
      const afterOld = await connect(migrated);
      expect(await evidence(afterOld)).toEqual(oldEvidence);
      await close(afterOld);

      const moved = await recorded();
      await moved.db.query("COMMIT");
      const movedEvidence = await evidence(moved.db);
      await close(moved.db);
      expect(
        await withPlacement(oldTarget, async ({ db }) => {
          await expect(
            bootstrapEmpty(db, oldTarget, templateDest, randomUUID()),
          ).rejects.toThrow(/Database is not empty: pg_/);
          return true;
        }),
      ).toEqual({ outcome: "done", value: true });
      const afterMoved = await connect(migrated);
      expect(await evidence(afterMoved)).toEqual(movedEvidence);
      await close(afterMoved);
    });

    it("refuses a function-only database and creates nothing", async () => {
      const targetDb = await emptyDatabase("fn");
      const templateDb = await emptyDatabase("tpl");
      const setup = await connect(targetDb);
      await setup.query(
        "CREATE FUNCTION public.f() RETURNS int LANGUAGE sql AS 'SELECT 1'",
      );
      await close(setup);

      const targetDest = endpoint(targetDb);
      const templateDest = endpoint(templateDb);
      const result = await withPlacement(targetDest, async ({ db }) => {
        await expect(
          bootstrapEmpty(db, targetDest, templateDest, randomUUID()),
        ).rejects.toThrow(/pg_proc/);
        return true;
      });
      expect(result).toEqual({ outcome: "done", value: true });
      await assertUnchangedEmpty(targetDb);
    });

    it("refuses every non-empty user object, built-in change, public ACL change and shared catalog row", async () => {
      const templateDb = await emptyDatabase("tpl");
      const templateDest = endpoint(templateDb);

      const cases: [string, (dbName: string) => string, RegExp][] = [
        ["table in public", () => "CREATE TABLE public.t (id int)", /pg_class/],
        [
          "public._prisma_migrations",
          () => "CREATE TABLE public._prisma_migrations (id text PRIMARY KEY)",
          /pg_class/,
        ],
        ["type", () => "CREATE TYPE public.e AS ENUM ('a')", /pg_enum|pg_type/],
        [
          "operator",
          () =>
            "CREATE OPERATOR public.### (LEFTARG = pg_catalog.int4, RIGHTARG = pg_catalog.int4, FUNCTION = pg_catalog.int4pl)",
          /pg_operator/,
        ],
        [
          "cast between owner types",
          () =>
            "CREATE TYPE public.c1 AS (a int); CREATE TYPE public.c2 AS (a int); CREATE CAST (public.c1 AS public.c2) WITH INOUT",
          /pg_cast/,
        ],
        ["schema", () => "CREATE SCHEMA extra", /pg_namespace/],
        [
          "extension",
          () => "CREATE EXTENSION pg_trgm",
          /Database is not empty: pg_/,
        ],
        [
          "default privileges",
          () =>
            "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC",
          /pg_default_acl/,
        ],
        ["publication", () => "CREATE PUBLICATION my_pub", /pg_publication/],
        [
          "event trigger",
          () =>
            "CREATE FUNCTION public.evt_fn() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN RETURN; END; $$; CREATE EVENT TRIGGER my_evt ON ddl_command_start EXECUTE FUNCTION public.evt_fn()",
          /pg_event_trigger/,
        ],
        [
          "low-OID large object",
          () => "SELECT pg_catalog.lo_create(1000)",
          /pg_largeobject_metadata/,
        ],
        [
          "GRANT CREATE ON SCHEMA public TO PUBLIC",
          () => "GRANT CREATE ON SCHEMA public TO PUBLIC",
          /pg_namespace/,
        ],
        [
          "ALTER DATABASE SET work_mem",
          (dbName) => `ALTER DATABASE ${quote(dbName)} SET work_mem = '8MB'`,
          /pg_db_role_setting/,
        ],
        [
          "GRANT USAGE ON SCHEMA public TO role",
          () => `GRANT USAGE ON SCHEMA public TO ${quote(reader)}`,
          /pg_namespace|pg_shdepend/,
        ],
        [
          "GRANT EXECUTE on built-in function to role",
          () =>
            `GRANT EXECUTE ON FUNCTION pg_catalog.version() TO ${quote(reader)}`,
          /pg_shdepend/,
        ],
        [
          "COMMENT ON DATABASE",
          (dbName) =>
            `COMMENT ON DATABASE ${quote(dbName)} IS 'bootstrap-check'`,
          /pg_shdescription/,
        ],
      ];

      for (const [label, ddl, pattern] of cases) {
        const targetDb = await emptyDatabase("b3");
        try {
          const setup = await connect(targetDb);
          try {
            await setup.query(ddl(targetDb));
          } finally {
            await close(setup);
          }

          const targetDest = endpoint(targetDb);
          const result = await withPlacement(targetDest, async ({ db }) => {
            await expect(
              bootstrapEmpty(db, targetDest, templateDest, randomUUID()),
              label,
            ).rejects.toThrow(pattern);
            return true;
          });
          expect(result, label).toEqual({ outcome: "done", value: true });
          await assertUnchangedEmpty(targetDb);
        } finally {
          await dropNow(targetDb);
        }
      }
    });

    it("rolls back when another session commits a table between record insert and final check", async () => {
      const targetDb = await emptyDatabase("race");
      const templateDb = await emptyDatabase("tpl");
      const targetDest = endpoint(targetDb);
      const templateDest = endpoint(templateDb);
      const peer = await connect(targetDb);

      const result = await withPlacement(targetDest, async ({ db }) => {
        const wrapped = afterRecordInsert(db, () =>
          peer.query("CREATE TABLE public.late ()"),
        );
        await expect(
          bootstrapEmpty(wrapped, targetDest, templateDest, randomUUID()),
        ).rejects.toThrow(/pg_class/);
        return true;
      });
      expect(result).toEqual({ outcome: "done", value: true });
      await assertUnchangedEmpty(targetDb);
      expect(
        (
          await peer.query(
            "SELECT pg_catalog.to_regclass('public.late') IS NOT NULL AS present",
          )
        ).rows,
      ).toEqual([{ present: true }]);
    });

    it("refuses a dirty template, the target as its own template, and a template on another endpoint", async () => {
      const cleanTarget = await emptyDatabase("clean");
      const matchingTarget = await emptyDatabase("same_obj");
      const dirtyTemplate = await emptyDatabase("dirty_tpl");
      const cleanTemplate = await emptyDatabase("clean_tpl");

      for (const dbName of [matchingTarget, dirtyTemplate]) {
        const setup = await connect(dbName);
        await setup.query("CREATE TABLE public.seed (id int)");
        await close(setup);
      }

      const cleanTargetDest = endpoint(cleanTarget);
      const matchingTargetDest = endpoint(matchingTarget);
      const dirtyTemplateDest = endpoint(dirtyTemplate);
      const otherEndpointDest = endpoint(
        cleanTemplate,
        digest("another-endpoint"),
      );
      const otherHostSameDigest = {
        endpointDigest: cleanTargetDest.endpointDigest,
        pgConfig: {
          ...cleanTargetDest.pgConfig,
          database: cleanTemplate,
          host:
            cleanTargetDest.pgConfig.host === "127.0.0.1"
              ? "localhost"
              : "127.0.0.1",
        },
      };

      for (const [label, targetDest, templateDest] of [
        [
          "dirty template with clean target",
          cleanTargetDest,
          dirtyTemplateDest,
        ],
        [
          "dirty template with matching object in target",
          matchingTargetDest,
          dirtyTemplateDest,
        ],
        ["template is the target", cleanTargetDest, cleanTargetDest],
        ["template on another endpoint", cleanTargetDest, otherEndpointDest],
        [
          "template host differs with matching digest",
          cleanTargetDest,
          otherHostSameDigest,
        ],
      ] as const) {
        const result = await withPlacement(targetDest, async ({ db }) => {
          await expect(
            bootstrapEmpty(db, targetDest, templateDest, randomUUID()),
            label,
          ).rejects.toThrow(/Template is not a clean twin/);
          return true;
        });
        expect(result, label).toEqual({ outcome: "done", value: true });
        await assertUnchangedEmpty(targetDest.pgConfig.database);
      }
    });

    it("refuses without the placement lock, with a non-catalog path, in repeatable read, or inside a transaction", async () => {
      const targetDb = await emptyDatabase("lock");
      const templateDb = await emptyDatabase("tpl");
      const targetDest = endpoint(targetDb);
      const templateDest = endpoint(templateDb);

      const plain = await connect(targetDb);
      await plain.query("SET search_path = pg_catalog");
      await expect(
        bootstrapEmpty(plain, targetDest, templateDest, randomUUID()),
      ).rejects.toThrow("Placement lock and catalog path required.");
      await assertUnchangedEmpty(targetDb);

      const result = await withPlacement(targetDest, async ({ db }) => {
        await db.query("SET search_path = public, pg_catalog");
        await expect(
          bootstrapEmpty(db, targetDest, templateDest, randomUUID()),
        ).rejects.toThrow("Placement lock and catalog path required.");
        await db.query("SET search_path = pg_catalog");

        await db.query("SET default_transaction_isolation = 'repeatable read'");
        await expect(
          bootstrapEmpty(db, targetDest, templateDest, randomUUID()),
        ).rejects.toThrow("READ COMMITTED only");
        await db.query("SET default_transaction_isolation = 'read committed'");

        await db.query("BEGIN");
        await expect(
          bootstrapEmpty(db, targetDest, templateDest, randomUUID()),
        ).rejects.toThrow("Empty bootstrap requires an idle session.");
        await db.query("ROLLBACK");
        return true;
      });
      expect(result).toEqual({ outcome: "done", value: true });
      await assertUnchangedEmpty(targetDb);
    });

    it("keeps createRecord on origin move only and exposes no empty token outside bootstrapEmpty", async () => {
      const rejectExternalEmpty = () => {
        const externalToken = { state: "empty-bootstrap" as const };
        // @ts-expect-error createRecord accepts no empty token type from outside
        const badToken: Parameters<typeof createRecord>[2] = externalToken;
        // @ts-expect-error createRecord accepts no null delta from outside
        const badDelta: Parameters<typeof createRecord>[4] = null;
        return [badToken, badDelta];
      };
      void rejectExternalEmpty;

      const emptyDb = await emptyDatabase("tok_empty");
      const db = await connect(emptyDb);
      await begin(db);
      await lockSchemas(db, undefined, ["public"]);
      const previous = await readPlacement(db, endpoint(emptyDb));
      expect(previous).toEqual({ state: "old-public" });
      await db.query(
        "CREATE SCHEMA shared; CREATE SCHEMA mainnet; CREATE SCHEMA preprod",
      );
      await expect(
        createRecord(
          db,
          endpoint(emptyDb),
          previous,
          randomUUID(),
          fixtureDelta(),
        ),
      ).rejects.toThrow("Placement creation requires complete bindings.");
      await db.query("ROLLBACK");

      await db.query(
        "CREATE TABLE public._prisma_migrations (id text PRIMARY KEY)",
      );
      await begin(db);
      await lockSchemas(db, undefined, ["public"]);
      const withLedger = await readPlacement(db, endpoint(emptyDb));
      await db.query(
        "CREATE SCHEMA shared; CREATE SCHEMA mainnet; CREATE SCHEMA preprod",
      );
      const created = await createRecord(
        db,
        endpoint(emptyDb),
        withLedger,
        randomUUID(),
        fixtureDelta(),
      );
      expect(created.origin).toBe("move");
      await db.query("COMMIT");
    });

    it("enforces the empty-origin cross-field rule and binds a null ledgerOid", async () => {
      const targetDb = await emptyDatabase("fmt");
      const templateDb = await emptyDatabase("tpl");
      const targetDest = endpoint(targetDb);
      const templateDest = endpoint(templateDb);

      const booted = await withPlacement(targetDest, ({ db }) =>
        bootstrapEmpty(db, targetDest, templateDest, randomUUID()),
      );
      expect(booted.outcome).toBe("done");

      const db = await connect(targetDb);
      await begin(db);
      await lockSchemas(db);
      const deltaJson = JSON.stringify(fixtureDelta());
      for (const expr of [
        `jsonb_set(payload, '{delta}', '${deltaJson}'::jsonb)`,
        `jsonb_set(payload, '{bindings,ledgerOid}', '"16384"')`,
        `jsonb_set(payload, '{origin}', '"move"')`,
        `jsonb_set(jsonb_set(payload, '{origin}', '"move"'), '{delta}', '${deltaJson}'::jsonb)`,
      ]) {
        await db.query("SAVEPOINT fmt");
        await db.query(`UPDATE ${table} SET payload = ${expr}`);
        expect(await readPlacement(db, targetDest), expr).toEqual({
          state: "invalid",
          check: "record format",
        });
        await db.query("ROLLBACK TO fmt");
      }

      await db.query(
        "CREATE TABLE public._prisma_migrations (id text PRIMARY KEY)",
      );
      expect(await readPlacement(db, targetDest)).toEqual({
        state: "invalid",
        check: "binding ledgerOid",
      });
      await db.query("ROLLBACK");

      const sealed = await withPlacement(
        targetDest,
        async ({ db: session }) => {
          const runId = randomUUID();
          const step = {
            destination: targetDest,
            runId,
            role: "shared" as Role,
          };
          await begin(session);
          expect(
            await checkpoint(session, "0", {
              ...step,
              artifact: digest("empty-artifact"),
              ledger: digest("empty-ledger"),
            }),
          ).toBe("advanced");
          expect(await sealReceipt(session, "1", step)).toBe("advanced");
          expect(await stepEnd(session, "2", step)).toBe("advanced");
          await session.query("COMMIT");
          return true;
        },
      );
      expect(sealed).toEqual({ outcome: "done", value: true });

      const sealedDb = await connect(targetDb);
      await begin(sealedDb);
      await lockSchemas(sealedDb);
      expect(await readPlacement(sealedDb, targetDest)).toMatchObject({
        state: "pending",
        record: {
          revision: "3",
          origin: "empty",
          receipts: { shared: "applied on empty" },
        },
      });
      for (const expr of [
        `jsonb_set(payload, '{delta}', '${deltaJson}'::jsonb)`,
        `jsonb_set(payload, '{bindings,ledgerOid}', '"16384"')`,
        `jsonb_set(payload, '{origin}', '"move"')`,
      ]) {
        await sealedDb.query("SAVEPOINT fmt_sealed");
        await sealedDb.query(`UPDATE ${table} SET payload = ${expr}`);
        expect(await readPlacement(sealedDb, targetDest), expr).toEqual({
          state: "invalid",
          check: "record format",
        });
        await sealedDb.query("ROLLBACK TO fmt_sealed");
      }
      await sealedDb.query("ROLLBACK");
    });

    it("derives the shared catalogs referencing pg_database from pg_get_catalog_foreign_keys", async () => {
      const targetDb = await emptyDatabase("r2");
      const db = await connect(targetDb);
      const discovered = await listCatalogs(db);
      expect(discovered.shared).toEqual(
        expect.arrayContaining([
          { name: "pg_db_role_setting", column: "setdatabase" },
          { name: "pg_shdepend", column: "dbid" },
          { name: "pg_subscription", column: "subdbid" },
        ]),
      );
    });

    it("refuses an unreadable catalog by name for a non-superuser owner without pg_read_all_data and commits with it", async () => {
      const owner = `empty_owner_${randomBytes(5).toString("hex")}`;
      const ownerPass = randomBytes(16).toString("hex");
      const targetDb = `empty_own_t_${randomBytes(5).toString("hex")}`;
      const templateDb = `empty_own_r_${randomBytes(5).toString("hex")}`;
      await admin.query(
        `CREATE ROLE ${quote(owner)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${ownerPass}'`,
      );
      try {
        await admin.query(
          `CREATE DATABASE ${quote(targetDb)} OWNER ${quote(owner)} TEMPLATE template0`,
        );
        databases.add(targetDb);
        bootstrapDbs.add(targetDb);
        await admin.query(
          `CREATE DATABASE ${quote(templateDb)} OWNER ${quote(owner)} TEMPLATE template0`,
        );
        databases.add(templateDb);
        bootstrapDbs.add(templateDb);

        const ownerEndpoint = (database: string) => ({
          endpointDigest: destination.endpointDigest,
          pgConfig: {
            ...destination.pgConfig,
            user: owner,
            password: ownerPass,
            database,
          },
        });
        const targetDest = ownerEndpoint(targetDb);
        const templateDest = ownerEndpoint(templateDb);

        const refused = await withPlacement(targetDest, async ({ db }) => {
          const { rows } = await db.query<{ rolsuper: boolean }>(
            "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user",
          );
          expect(rows).toEqual([{ rolsuper: false }]);
          const err = await bootstrapEmpty(
            db,
            targetDest,
            templateDest,
            randomUUID(),
          ).catch((e: unknown) => e);
          expect(err).toBeInstanceOf(RehearsalError);
          expect((err as Error).message).toMatch(/cannot read pg_user_mapping/);
          expect((err as Error).message).not.toMatch(/not a clean twin/);
          return true;
        });
        expect(refused).toEqual({ outcome: "done", value: true });
        await assertUnchangedEmpty(targetDb);

        await admin.query(`GRANT pg_read_all_data TO ${quote(owner)}`);
        const runId = randomUUID();
        const booted = await withPlacement(targetDest, ({ db }) =>
          bootstrapEmpty(db, targetDest, templateDest, runId),
        );
        expect(booted.outcome).toBe("done");
        if (booted.outcome !== "done") throw new Error("Expected done.");

        const observer = await connect(targetDb);
        await begin(observer);
        await lockSchemas(observer);
        expect(await readPlacement(observer, targetDest)).toEqual({
          state: "pending",
          record: booted.value,
        });
        await observer.query("ROLLBACK");
      } finally {
        for (const db of sessions) await close(db);
        for (const dbName of [targetDb, templateDb])
          if (bootstrapDbs.has(dbName)) await dropNow(dbName);
        await admin.query(`DROP ROLE IF EXISTS ${quote(owner)}`);
      }
    });

    it("refuses matching non-empty state present in both the reference and the target", async () => {
      const cases: [
        string,
        (dbName: string) => string,
        (observer: Client, dbName: string) => Promise<void>,
      ][] = [
        [
          "low-OID large object",
          () => "SELECT pg_catalog.lo_create(1000)",
          async (observer) => {
            expect(
              (
                await observer.query(
                  "SELECT FROM pg_catalog.pg_largeobject_metadata WHERE oid = 1000",
                )
              ).rowCount,
            ).toBe(1);
          },
        ],
        [
          "ALTER DATABASE SET",
          (dbName) => `ALTER DATABASE ${quote(dbName)} SET work_mem = '8MB'`,
          async (observer) => {
            expect(
              (
                await observer.query(
                  `SELECT FROM pg_catalog.pg_db_role_setting r
                   JOIN pg_catalog.pg_database d ON d.oid = r.setdatabase
                   WHERE d.datname = pg_catalog.current_database() AND r.setrole = 0`,
                )
              ).rowCount,
            ).toBe(1);
          },
        ],
        [
          "COMMENT ON DATABASE",
          (dbName) =>
            `COMMENT ON DATABASE ${quote(dbName)} IS 'bootstrap-check'`,
          async (observer) => {
            expect(
              (
                await observer.query(
                  `SELECT FROM pg_catalog.pg_shdescription s
                   JOIN pg_catalog.pg_database d ON d.oid = s.objoid
                   WHERE s.classoid = 'pg_catalog.pg_database'::pg_catalog.regclass
                     AND d.datname = pg_catalog.current_database()`,
                )
              ).rowCount,
            ).toBe(1);
          },
        ],
        [
          "role setting in database",
          (dbName) =>
            `ALTER ROLE ${quote(reader)} IN DATABASE ${quote(dbName)} SET work_mem = '8MB'`,
          async (observer) => {
            expect(
              (
                await observer.query(
                  `SELECT FROM pg_catalog.pg_db_role_setting r
                   JOIN pg_catalog.pg_database d ON d.oid = r.setdatabase
                   JOIN pg_catalog.pg_roles u ON u.oid = r.setrole
                   WHERE d.datname = pg_catalog.current_database() AND u.rolname = $1`,
                  [reader],
                )
              ).rowCount,
            ).toBe(1);
          },
        ],
        [
          "grant on schema public",
          () => "GRANT CREATE ON SCHEMA public TO PUBLIC",
          async (observer) => {
            const { rows } = await observer.query<{ acl: string }>(
              "SELECT nspacl::pg_catalog.text AS acl FROM pg_catalog.pg_namespace WHERE nspname = 'public'",
            );
            expect(rows[0].acl).toContain("=UC/");
          },
        ],
        [
          "changed owner of schema public",
          () => `ALTER SCHEMA public OWNER TO ${quote(reader)}`,
          async (observer) => {
            const { rows } = await observer.query<{ owner: string }>(
              `SELECT r.rolname AS owner FROM pg_catalog.pg_namespace n
               JOIN pg_catalog.pg_roles r ON r.oid = n.nspowner
               WHERE n.nspname = 'public'`,
            );
            expect(rows).toEqual([{ owner: reader }]);
          },
        ],
      ];

      for (const [label, ddl, assertState] of cases) {
        const targetDb = await emptyDatabase("r4t");
        const templateDb = await emptyDatabase("r4r");
        try {
          for (const dbName of [targetDb, templateDb]) {
            const setup = await connect(dbName);
            try {
              await setup.query(ddl(dbName));
            } finally {
              await close(setup);
            }
          }
          const targetDest = endpoint(targetDb);
          const templateDest = endpoint(templateDb);
          const result = await withPlacement(targetDest, async ({ db }) => {
            await expect(
              bootstrapEmpty(db, targetDest, templateDest, randomUUID()),
              label,
            ).rejects.toThrow(/Template is not a clean twin/);
            return true;
          });
          expect(result, label).toEqual({ outcome: "done", value: true });
          await assertUnchangedEmpty(targetDb);
          const observer = await connect(targetDb);
          try {
            await assertState(observer, targetDb);
          } finally {
            await close(observer);
          }
        } finally {
          await dropNow(targetDb);
          await dropNow(templateDb);
        }
      }

      const subRole = `empty_sub_${randomBytes(5).toString("hex")}`;
      const subPass = randomBytes(16).toString("hex");
      const subTarget = `empty_r4st_${randomBytes(5).toString("hex")}`;
      const subTemplate = `empty_r4sr_${randomBytes(5).toString("hex")}`;
      const subNameTarget = `sub_t_${randomBytes(4).toString("hex")}`;
      const subNameTemplate = `sub_r_${randomBytes(4).toString("hex")}`;
      await admin.query(
        `CREATE ROLE ${quote(subRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${subPass}' IN ROLE pg_create_subscription`,
      );
      try {
        for (const dbName of [subTarget, subTemplate]) {
          await admin.query(
            `CREATE DATABASE ${quote(dbName)} OWNER ${quote(subRole)} TEMPLATE template0`,
          );
          databases.add(dbName);
          bootstrapDbs.add(dbName);
        }
        for (const [dbName, subName] of [
          [subTarget, subNameTarget],
          [subTemplate, subNameTemplate],
        ] as const) {
          const setup = new Client({
            ...destination.pgConfig,
            user: subRole,
            password: subPass,
            database: dbName,
          });
          await setup.connect();
          try {
            expect(
              (
                await setup.query<{ rolsuper: boolean }>(
                  "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user",
                )
              ).rows,
            ).toEqual([{ rolsuper: false }]);
            await setup.query(
              `CREATE SUBSCRIPTION ${quote(subName)}
               CONNECTION 'host=127.0.0.1 port=1 dbname=none user=none password=none'
               PUBLICATION p WITH (connect = false, create_slot = false, enabled = false, slot_name = NONE)`,
            );
          } finally {
            await setup.end();
          }
        }
        const targetDest = endpoint(subTarget);
        const templateDest = endpoint(subTemplate);
        const result = await withPlacement(targetDest, async ({ db }) => {
          await expect(
            bootstrapEmpty(db, targetDest, templateDest, randomUUID()),
            "disabled subscription",
          ).rejects.toThrow(/Template is not a clean twin: pg_subscription/);
          return true;
        });
        expect(result).toEqual({ outcome: "done", value: true });
        await assertUnchangedEmpty(subTarget);
        const observer = await connect(subTarget);
        try {
          expect(
            (
              await observer.query(
                `SELECT FROM pg_catalog.pg_subscription s
                 JOIN pg_catalog.pg_database d ON d.oid = s.subdbid
                 WHERE d.datname = pg_catalog.current_database()`,
              )
            ).rowCount,
          ).toBe(1);
        } finally {
          await close(observer);
        }
      } finally {
        for (const [dbName, subName] of [
          [subTarget, subNameTarget],
          [subTemplate, subNameTemplate],
        ] as const) {
          if (!bootstrapDbs.has(dbName)) continue;
          const cleanup = await connect(dbName);
          try {
            await cleanup.query(
              `DROP SUBSCRIPTION IF EXISTS ${quote(subName)}`,
            );
          } finally {
            await close(cleanup);
          }
          await dropNow(dbName);
        }
        await admin.query(`DROP ROLE IF EXISTS ${quote(subRole)}`);
      }
    });
  });

  it("validates outside witness shape, empty-origin absence, update immutability, and legacy pending readability in record.ts", async () => {
    const dbName = `outside_witness_${randomBytes(5).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${quote(dbName)} TEMPLATE template0`);
    databases.add(dbName);
    const parsed = new URL(databaseUrl!);
    parsed.pathname = `/${dbName}`;
    const dest = admitDestination(
      "rehearsal",
      "shared",
      {
        NETWORK_REHEARSAL_URL: parsed.href,
        DATABASE_SCHEMA_SHARED: "shared",
        DATABASE_SCHEMA_MAINNET: "mainnet",
        DATABASE_SCHEMA_PREPROD: "preprod",
      },
      [parsed.hostname, `${parsed.hostname}:${parsed.port || 5432}`],
    );
    const delta: MoveDelta = {
      keys: [],
      path: mainnetCatalogPath,
      quoting: "off",
      indexes: [],
      functions: [],
    };
    const witness = {
      format: OUTSIDE_SURFACE_FORMAT,
      root: "f".repeat(64),
    } as const;

    const db = await connect(dbName);
    await db.query(`
      CREATE TABLE public._prisma_migrations (
        id varchar(36) PRIMARY KEY,
        checksum varchar(64) NOT NULL,
        finished_at timestamptz,
        migration_name varchar(255) NOT NULL
      );
    `);

    for (const invalid of [
      { format: "other", root: "f".repeat(64) },
      { format: OUTSIDE_SURFACE_FORMAT, root: "F".repeat(64) },
      { format: OUTSIDE_SURFACE_FORMAT, root: "f".repeat(63) },
      { format: OUTSIDE_SURFACE_FORMAT, root: "f".repeat(64), extra: true },
    ]) {
      await db.query(
        "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
      );
      try {
        const previous = await readPlacement(db, dest);
        await db.query(
          "CREATE SCHEMA shared; CREATE SCHEMA mainnet; CREATE SCHEMA preprod",
        );
        await expect(
          createRecord(
            db,
            dest,
            previous,
            randomUUID(),
            delta,
            invalid as never,
          ),
        ).rejects.toThrow(RehearsalError);
      } finally {
        await db.query("ROLLBACK; SELECT pg_catalog.pg_advisory_unlock_all()");
      }
    }

    const moveRunId = randomUUID();
    await db.query(
      "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
    );
    const previous = await readPlacement(db, dest);
    await db.query(
      "CREATE SCHEMA shared; CREATE SCHEMA mainnet; CREATE SCHEMA preprod",
    );
    await createRecord(db, dest, previous, moveRunId, delta, witness);
    await db.query("COMMIT");

    await db.query("SET search_path=pg_catalog; SET row_security=off; BEGIN");
    await lockSchemas(db);
    const initial = await readPlacement(db, dest);
    expect(initial.state).toBe("pending");
    expect(
      initial.state === "pending" &&
        initial.record.origin === "move" &&
        initial.record.outside,
    ).toEqual(witness);

    const stepRunId = randomUUID();
    const baseStep = {
      destination: dest,
      runId: stepRunId,
      role: "shared" as Role,
    };
    const rev = initial.state === "pending" ? initial.record.revision : "1";
    await checkpoint(db, rev, {
      ...baseStep,
      artifact: "1".repeat(64),
      ledger: "2".repeat(64),
    });
    await db.query(
      "CREATE TABLE shared._prisma_migrations (id varchar(36) PRIMARY KEY)",
    );
    await reseal(db, String(BigInt(rev) + 1n), {
      ...baseStep,
      added: ["_prisma_migrations"],
      removed: [],
    });
    await sealReceipt(db, String(BigInt(rev) + 2n), baseStep);
    await stepEnd(db, String(BigInt(rev) + 3n), baseStep);
    const sealedPayload = (
      await db.query<{ payload: { outside: unknown } }>(
        "SELECT payload FROM public.sokosumi_network_placement",
      )
    ).rows[0].payload;
    expect(sealedPayload.outside).toEqual(witness);
    await db.query("ROLLBACK");

    await begin(db);
    await db.query(
      "UPDATE public.sokosumi_network_placement SET payload = pg_catalog.jsonb_set(pg_catalog.jsonb_set(pg_catalog.jsonb_set(payload, '{origin}', '\"empty\"'), '{delta}', 'null'), '{bindings,ledgerOid}', 'null')",
    );
    await lockSchemas(db);
    expect((await readPlacement(db, dest)).state).toBe("invalid");
    await db.query("ROLLBACK");

    await begin(db);
    await db.query(
      "UPDATE public.sokosumi_network_placement SET payload = payload - 'outside'",
    );
    await lockSchemas(db);
    const legacy = await readPlacement(db, dest);
    expect(legacy.state).toBe("pending");
    expect(
      legacy.state === "pending" &&
        legacy.record.origin === "move" &&
        legacy.record.outside,
    ).toBeUndefined();
    await db.query("ROLLBACK; SELECT pg_catalog.pg_advisory_unlock_all()");
  });
});
