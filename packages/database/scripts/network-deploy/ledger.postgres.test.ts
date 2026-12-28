import { randomUUID } from "node:crypto";
import { join } from "node:path";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  digest,
  mainnetCatalogPath,
  qualified,
  quote,
} from "../network-rehearsal/catalog.js";
import { serverEndpoint } from "../network-rehearsal/empty-catalog.js";
import {
  bootstrapEmpty,
  boundPlacement,
  checkpoint,
  createRecord,
  placementRecord,
  readPlacement,
  sealReceipt,
  stepEnd,
} from "../network-rehearsal/record.js";
import { buildArtifact, type Role, roles } from "./artifact.js";
import { inspectLedger } from "./ledger.js";
import {
  closeRoleStep,
  liveMembershipDiff,
  openRoleStep,
  runHeldRoleStep,
} from "./supervisor.js";

const base = process.env.NETWORK_DEPLOY_TEST_DATABASE_URL;
const ledger = (role: Role | "public") => qualified(role, "_prisma_migrations");
const history = ["baseline", "next"].map((name) => ({
  name,
  checksum: digest(name),
}));
const destination = { endpointDigest: digest("ledger fixture") };
const deadline = 120_000;

describe.skipIf(!base)("bound migration ledger", () => {
  let admin: pg.Client, db: pg.Client, peer: pg.Client;
  let database: string | undefined;
  let record: ReturnType<typeof boundPlacement>["record"];
  const inspect = (role: Role = "mainnet") =>
    inspectLedger(db, record, role, history);
  const readLocks = async () =>
    (
      await peer.query(
        `SELECT
     bool_or(relation=$1::oid AND locktype='relation') AS relation,
     bool_or(objid=$2::oid AND classid='pg_catalog.pg_namespace'::regclass AND locktype='object') AS namespace
     FROM pg_catalog.pg_locks WHERE pid=$3 AND granted AND mode='AccessShareLock'`,
        [
          record.splitLedgerOids?.mainnet,
          record.bindings.namespaces.mainnet,
          (await db.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
        ],
      )
    ).rows[0];
  async function insert(
    role: Role,
    index: number,
    id: string,
    finished: boolean = true,
  ) {
    const { name, checksum } = history[index] ?? {
      name: "foreign",
      checksum: digest("foreign"),
    };
    await db.query(
      `INSERT INTO ${ledger(role)}(id,migration_name,checksum,started_at,finished_at)
      VALUES($1,$2,$3,'2026-01-01',CASE WHEN $4 THEN timestamptz '2026-01-02' END)`,
      [id, name, checksum, finished],
    );
  }
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: base });
    await admin.connect();
  }, deadline);
  beforeEach(async () => {
    const name = "ledger_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + quote(name));
    database = name;
    const url = new URL(base!);
    url.pathname = "/" + name;
    db = new pg.Client({ connectionString: url.href });
    peer = new pg.Client({ connectionString: url.href });
    await db.connect();
    await peer.connect();
    await db.query(
      "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN ISOLATION LEVEL READ COMMITTED",
    );
    const previous = await readPlacement(db, destination);
    await db.query(`CREATE TABLE ${ledger("public")}(id varchar(36) PRIMARY KEY,
      checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL,
      logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(),
      applied_steps_count integer NOT NULL DEFAULT 0)`);
    for (const role of roles) {
      await db.query(
        `CREATE SCHEMA ${quote(role)}; CREATE TABLE ${ledger(role)} (LIKE ${ledger("public")} INCLUDING ALL)`,
      );
    }
    const runId = randomUUID();
    await createRecord(db, destination, previous, runId, {
      keys: [],
      path: mainnetCatalogPath,
      quoting: "off",
      indexes: [],
      functions: [],
    });
    let revision = 0;
    for (const role of roles) {
      const step = { destination, runId, role };
      await checkpoint(db, String(revision++), {
        ...step,
        artifact: digest("artifact"),
        ledger: digest("ledger"),
      });
      await sealReceipt(db, String(revision++), step);
      await stepEnd(db, String(revision++), step);
    }
    await db.query("COMMIT; BEGIN ISOLATION LEVEL READ COMMITTED");
    const placed = await readPlacement(db, destination);
    if (placed.state !== "ready")
      throw new Error("Expected ready ledger fixture.");
    record = placed.record;
  }, deadline);
  afterEach(async () => {
    await peer?.end();
    await db?.end();
    if (database)
      await admin.query("DROP DATABASE " + quote(database) + " WITH (FORCE)");
    database = undefined;
  }, deadline);
  afterAll(async () => {
    await admin?.end();
  }, deadline);

  it.each(roles)(
    "classifies the finished prefix of %s in timestamp and id order",
    async (role) => {
      expect((await inspect(role)).state).toBe("L-EMPTY");
      await insert(role, 1, "b");
      expect((await inspect(role)).state).toBe("L-MISMATCH");
      await insert(role, 0, "a");
      expect((await inspect(role)).state).toBe("L-CURRENT");
      await db.query(
        `UPDATE ${ledger(role)} SET started_at='2025-01-01' WHERE id='b'`,
      );
      expect((await inspect(role)).state).toBe("L-MISMATCH");
      await db.query(`DELETE FROM ${ledger(role)} WHERE id='b'`);
      expect((await inspect(role)).state).toBe("L-PENDING");
    },
    deadline,
  );
  it(
    "refuses a finished checksum mismatch or a foreign migration on either side of the prefix",
    async () => {
      await insert("mainnet", 0, "b");
      await db.query(`UPDATE ${ledger("mainnet")} SET checksum=$1`, [
        digest("different bytes"),
      ]);
      expect((await inspect()).state).toBe("L-MISMATCH");
      await db.query(`UPDATE ${ledger("mainnet")} SET checksum=$1`, [
        history[0].checksum,
      ]);
      await insert("mainnet", 3, "a");
      expect((await inspect()).state).toBe("L-MISMATCH");
      await db.query(`UPDATE ${ledger("mainnet")} SET id='z' WHERE id='a'`);
      expect((await inspect()).state).toBe("L-MISMATCH");
    },
    deadline,
  );
  it(
    "counts foreign rolled-back attempts and refuses unfinished or contradictory attempts",
    async () => {
      await insert("mainnet", 0, "a");
      await insert("mainnet", 1, "b", false);
      expect((await inspect()).state).toBe("L-UNFINISHED");
      await db.query(
        `UPDATE ${ledger("mainnet")} SET rolled_back_at=now() WHERE id='b'`,
      );
      await insert("mainnet", 3, "c", false);
      await db.query(
        `UPDATE ${ledger("mainnet")} SET rolled_back_at=now() WHERE id='c'`,
      );
      expect(await inspect()).toMatchObject({
        state: "L-PENDING",
        rolledBackForeign: 1,
      });
      await db.query(
        `UPDATE ${ledger("mainnet")} SET finished_at=now() WHERE id='c'`,
      );
      expect((await inspect()).state).toBe("L-CORRUPT");
    },
    deadline,
  );
  it(
    "detects changed bytes in every inspected field of a rolled-back row",
    async () => {
      await insert("mainnet", 0, "a");
      await insert("mainnet", 3, "z", false);
      await db.query(
        `UPDATE ${ledger("mainnet")} SET rolled_back_at='2026-01-03' WHERE id='z'`,
      );
      const before = (await inspect()).digest;
      expect(before).toMatch(/^[a-f0-9]{64}$/);
      await db.query("SET LOCAL TIME ZONE 'America/New_York'");
      expect((await inspect()).digest).toBe(before);
      for (const change of [
        "id='y'",
        "migration_name='other'",
        "checksum=repeat('a',64)",
        "started_at=started_at+interval '1 microsecond'",
        "finished_at=started_at",
        "rolled_back_at=rolled_back_at+interval '1 microsecond'",
        "applied_steps_count=1",
      ]) {
        await db.query("SAVEPOINT edit");
        await db.query(
          `UPDATE ${ledger("mainnet")} SET ${change} WHERE id='z'`,
        );
        expect((await inspect()).digest).not.toBe(before);
        await db.query("ROLLBACK TO SAVEPOINT edit");
      }
    },
    deadline,
  );
  it(
    "refuses a replacement ledger even when its columns match",
    async () => {
      await db.query(
        `ALTER TABLE ${ledger("mainnet")} RENAME TO previous; CREATE TABLE ${ledger("mainnet")} (LIKE mainnet.previous INCLUDING ALL)`,
      );
      expect(await inspect()).toMatchObject({ state: "L-BAD", digest: null });
    },
    deadline,
  );
  it(
    "refuses a replacement namespace even when it contains the recorded table",
    async () => {
      await db.query(
        `ALTER SCHEMA mainnet RENAME TO previous; CREATE SCHEMA mainnet; ALTER TABLE previous._prisma_migrations SET SCHEMA mainnet`,
      );
      expect((await inspect()).state).toBe("L-BAD");
    },
    deadline,
  );
  it.each([
    ["different character type", "ALTER checksum TYPE text"],
    ["different timestamp type", "ALTER finished_at TYPE timestamp"],
    ["different step count type", "ALTER applied_steps_count TYPE bigint"],
    [
      "different collation",
      'ALTER migration_name TYPE varchar(255) COLLATE pg_catalog."C"',
    ],
    ["missing column", "DROP COLUMN rolled_back_at"],
    [
      "computed checksum",
      "DROP COLUMN checksum, ADD COLUMN checksum varchar(64) GENERATED ALWAYS AS ('computed') STORED",
    ],
    ["row security", "ENABLE ROW LEVEL SECURITY"],
  ])(
    "refuses a ledger with %s",
    async (_, alter) => {
      await db.query(`ALTER TABLE ${ledger("mainnet")} ${alter}`);
      expect((await inspect()).state).toBe("L-BAD");
    },
    deadline,
  );
  async function expectReleasedSavepoint() {
    await db.query("SAVEPOINT probe");
    await expect(
      db.query("RELEASE SAVEPOINT ledger_read"),
    ).rejects.toMatchObject({
      code: "3B001",
    });
    await db.query("ROLLBACK TO SAVEPOINT probe; RELEASE SAVEPOINT probe");
  }
  async function expectUsableRefusal() {
    expect((await inspect()).state).toBe("L-BAD");
    await expectReleasedSavepoint();
    expect(db.getTransactionStatus()).toBe("T");
    expect((await db.query("SELECT 1")).rowCount).toBe(1);
    const after = await readLocks();
    expect(after.relation).toBeFalsy();
    expect(after.namespace).toBeFalsy();
  }
  it(
    "returns a usable transaction after the table lock times out",
    async () => {
      await peer.query(
        `BEGIN; LOCK TABLE ${ledger("mainnet")} IN ACCESS EXCLUSIVE MODE`,
      );
      await db.query("SET LOCAL lock_timeout='100ms'");
      await expectUsableRefusal();
    },
    deadline,
  );
  it(
    "returns a usable transaction when a ledger column needs SELECT",
    async () => {
      await peer.query(`GRANT USAGE ON SCHEMA mainnet TO pg_read_all_settings;
      GRANT UPDATE, SELECT(id, migration_name, started_at, finished_at, rolled_back_at, applied_steps_count)
        ON ${ledger("mainnet")} TO pg_read_all_settings`);
      await db.query("SET LOCAL ROLE pg_read_all_settings");
      await expectUsableRefusal();
      await peer.query(
        `GRANT SELECT(checksum) ON ${ledger("mainnet")} TO pg_read_all_settings`,
      );
      expect((await inspect()).state).toBe("L-EMPTY");
    },
    deadline,
  );
  it(
    "requires UTF8 client encoding for a bound observation",
    async () => {
      await db.query("SET LOCAL client_encoding='LATIN1'");
      await expectUsableRefusal();
    },
    deadline,
  );
  it(
    "rejects a row decoding error on a live session",
    async () => {
      await insert("mainnet", 0, "a");
      db.setTypeParser(pg.types.builtins.VARCHAR, () => {
        throw new Error("Row decoding failed.");
      });
      await expect(inspect()).rejects.toThrow(
        "Migration ledger inspection failed.",
      );
      await expectReleasedSavepoint();
      expect((await db.query("SELECT 1")).rowCount).toBe(1);
    },
    deadline,
  );
  it(
    "rejects with the inspection error when the waiting reader session ends",
    async () => {
      const { pid } = (await db.query("SELECT pg_backend_pid() AS pid"))
        .rows[0];
      await peer.query(
        `BEGIN; LOCK TABLE ${ledger("mainnet")} IN ACCESS EXCLUSIVE MODE`,
      );
      db.once("error", () => {});
      const observation = Promise.allSettled([inspect()]);
      try {
        await expect
          .poll(
            async () =>
              (
                await admin.query(
                  "SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND relation=$2::oid AND locktype='relation' AND NOT granted",
                  [pid, record.splitLedgerOids?.mainnet],
                )
              ).rowCount,
            { timeout: deadline },
          )
          .toBe(1);
        expect(
          (
            await admin.query(
              "SELECT pg_terminate_backend($1, 5000) AS ended",
              [pid],
            )
          ).rows[0].ended,
        ).toBe(true);
      } finally {
        await peer.query("ROLLBACK");
        await observation;
      }
      expect(await observation).toEqual([
        {
          status: "rejected",
          reason: new Error("Migration ledger inspection failed."),
        },
      ]);
    },
    deadline,
  );
  it(
    "holds the recorded schema and table locks until transaction end",
    async () => {
      expect((await inspect()).state).toBe("L-EMPTY");
      await expectReleasedSavepoint();
      expect(await readLocks()).toMatchObject({
        relation: true,
        namespace: true,
      });
      await db.query("ROLLBACK");
      const after = await readLocks();
      expect(after.relation).toBeFalsy();
      expect(after.namespace).toBeFalsy();
    },
    deadline,
  );
  it(
    "requires the placement session and a settled transaction",
    async () => {
      await db.query("SET LOCAL search_path=public,pg_catalog");
      expect((await inspect()).state).toBe("L-BAD");
      await db.query(
        "SET LOCAL search_path=pg_catalog; SET LOCAL row_security=on",
      );
      expect((await inspect()).state).toBe("L-BAD");
      await db.query("ROLLBACK; BEGIN ISOLATION LEVEL REPEATABLE READ");
      expect((await inspect()).state).toBe("L-BAD");
      await db.query(
        "ROLLBACK; BEGIN; SELECT pg_catalog.pg_advisory_unlock(40,45)",
      );
      expect((await inspect()).state).toBe("L-BAD");
    },
    deadline,
  );
});

describe.skipIf(!base)("unbound migration ledger", () => {
  let admin: pg.Client, writer: pg.Client;
  let database: string, template: string, target: { endpointDigest: string };
  let config: Parameters<typeof bootstrapEmpty>[2]["pgConfig"];
  const runId = randomUUID();
  const connect = async () => {
    const db = new pg.Client(config);
    await db.connect();
    return db;
  };
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: base });
    await admin.connect();
  }, deadline);
  beforeEach(async () => {
    database = "unbound_" + randomUUID().replaceAll("-", "");
    template = "template_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + quote(database));
    await admin.query("CREATE DATABASE " + quote(template));
    const source = new URL(base!);
    config = {
      host: source.hostname,
      port: Number(source.port || 5432),
      user: decodeURIComponent(source.username),
      password: decodeURIComponent(source.password),
      database,
      ssl: false,
      enableChannelBinding: false,
    };
    target = {
      endpointDigest: serverEndpoint(config),
    };
    writer = await connect();
    await writer.query(
      "SET search_path=pg_catalog; SET row_security=off; SELECT pg_advisory_lock(40,45)",
    );
    await bootstrapEmpty(
      writer,
      target,
      { ...target, pgConfig: { ...config, database: template } },
      runId,
    );
    await writer.query("SELECT pg_advisory_unlock(40,45)");
  }, deadline);
  afterEach(async () => {
    await writer?.end();
    for (const name of [database, template])
      if (name)
        await admin.query("DROP DATABASE " + quote(name) + " WITH (FORCE)");
  }, deadline);
  afterAll(async () => {
    await admin?.end();
  }, deadline);
  async function observe(allow = false, encoding = "UTF8") {
    const db = await connect();
    try {
      await db.query(
        "SET search_path=pg_catalog; SET row_security=off; SELECT pg_advisory_lock(40,45); BEGIN",
      );
      await db.query("SET LOCAL client_encoding='" + encoding + "'");
      const {
        rows: [{ payload: record }],
      } = await db.query<{
        payload: ReturnType<typeof boundPlacement>["record"];
      }>(
        `SELECT payload FROM ${qualified(placementRecord.schema, placementRecord.name)}`,
      );
      const result = await inspectLedger(
        db,
        record,
        "mainnet",
        history,
        allow ? { allowUnbound: true } : {},
      );
      expect(db.getTransactionStatus()).toBe("T");
      return { result, record };
    } finally {
      await db.end();
    }
  }
  async function open(role: Role) {
    await writer.query("SELECT pg_advisory_lock(40,45); BEGIN");
    const placed = boundPlacement(await readPlacement(writer, target));
    await checkpoint(writer, placed.record.revision, {
      destination: target,
      runId,
      role,
      artifact: digest("artifact"),
      ledger: digest("[]"),
    });
    await writer.query("COMMIT; SELECT pg_advisory_unlock(40,45)");
  }
  async function createLedger(db = writer) {
    await db.query(`CREATE TABLE ${ledger("mainnet")}(id varchar(36) PRIMARY KEY,
      checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL,
      logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(),
      applied_steps_count integer NOT NULL DEFAULT 0)`);
  }
  it.each([false, true])(
    "observes an absent ledger with an open checkpoint %s only when opted in",
    async (opened) => {
      if (opened) await open("mainnet");
      const before = await observe();
      expect(before.result).toMatchObject({
        state: "L-BAD",
        digest: null,
        prefixMatches: false,
        applied: 0,
        unfinished: [],
      });
      expect((await observe(true)).result).toMatchObject({
        state: "L-ABSENT",
        digest: digest("[]"),
        prefixMatches: true,
        applied: 0,
        unfinished: [],
      });
      expect((await observe()).record).toEqual(before.record);
      expect(
        (
          await writer.query(
            "SELECT to_regclass('mainnet._prisma_migrations') AS ledger",
          )
        ).rows[0].ledger,
      ).toBeNull();
    },
    deadline,
  );
  it(
    "reads a new ledger only under this role's open checkpoint",
    async () => {
      await open("mainnet");
      await createLedger();
      await writer.query(
        `INSERT INTO ${ledger("mainnet")}(id,migration_name,checksum,finished_at) VALUES('baseline',$1,$2,now())`,
        [history[0].name, history[0].checksum],
      );
      expect((await observe()).result.state).toBe("L-BAD");
      const observed = await observe(true);
      expect(observed.result).toMatchObject({
        state: "L-PENDING",
        prefixMatches: true,
        applied: 1,
        unfinished: [],
      });
      expect(observed.record.checkpoint?.role).toBe("mainnet");
      expect(
        (
          await writer.query(`SELECT checksum FROM ${ledger("mainnet")}`)
        ).rows.map(({ checksum }) => checksum),
      ).toEqual([history[0].checksum]);
    },
    deadline,
  );
  it.each([undefined, "shared"] as const)(
    "refuses an existing unbound ledger without this role's checkpoint (%s)",
    async (role) => {
      if (role) await open(role);
      await createLedger();
      const before = await observe(true);
      expect(before.result.state).toBe("L-BAD");
      expect((await observe()).result.state).toBe("L-BAD");
      expect((await observe(true)).record).toEqual(before.record);
      expect(
        (await writer.query(`SELECT FROM ${ledger("mainnet")}`)).rows,
      ).toEqual([]);
    },
    deadline,
  );
  it(
    "retains column and encoding pins when reading an unbound ledger",
    async () => {
      await open("mainnet");
      await createLedger();
      await writer.query(
        `ALTER TABLE ${ledger("mainnet")} ALTER checksum TYPE text`,
      );
      expect((await observe(true)).result.state).toBe("L-BAD");
      await writer.query(
        `ALTER TABLE ${ledger("mainnet")} ALTER checksum TYPE varchar(64)`,
      );
      expect((await observe(true, "LATIN1")).result.state).toBe("L-BAD");
      expect((await observe(true)).result.state).toBe("L-EMPTY");
    },
    deadline,
  );
  it(
    "reports a changed finished prefix even when an unfinished row follows",
    async () => {
      await open("mainnet");
      await createLedger();
      await writer.query(
        `INSERT INTO ${ledger("mainnet")}(id,migration_name,checksum,started_at,finished_at)
      VALUES('a',$1,$2,'2026-01-01','2026-01-02'),('b',$3,$4,'2026-01-03',NULL)`,
        [
          history[0].name,
          digest("changed"),
          history[1].name,
          history[1].checksum,
        ],
      );
      expect((await observe(true)).result).toMatchObject({
        state: "L-UNFINISHED",
        prefixMatches: false,
        applied: 1,
        unfinished: [history[1]],
      });
      expect(
        (
          await writer.query(
            `SELECT migration_name,finished_at IS NULL AS unfinished FROM ${ledger("mainnet")} ORDER BY id`,
          )
        ).rows,
      ).toEqual([
        { migration_name: history[0].name, unfinished: false },
        { migration_name: history[1].name, unfinished: true },
      ]);
    },
    deadline,
  );
  it.each(["live", "fixed", "callback fails"])(
    "retries an unchanged unbound ledger, seals %s membership and keeps the callback atomic",
    async (kind) => {
      const fixtures = join(import.meta.dirname, "__fixtures__");
      const artifact = buildArtifact(
        join(fixtures, "shared"),
        join(fixtures, "network"),
      );
      const context = {
        db: writer,
        step: { destination: target, runId, role: "mainnet" as const },
        artifact,
      };
      await writer.query("SELECT pg_advisory_lock(40,45)");
      const before = await openRoleStep(
        context,
        {
          placement: async (state) => boundPlacement(state).record,
          ledger: (observation) =>
            observation.state === "L-ABSENT" ? "pending" : false,
        },
        { allowUnbound: true },
      );
      expect(before.kind).toBe("pending");
      if (before.kind !== "pending") throw new Error("Expected pending step.");
      let first = true;
      const code = await runHeldRoleStep(
        context,
        before.digest,
        async () => {
          if (first) {
            first = false;
            return { code: 1, signal: null, output: "", retryable: true };
          }
          const peer = await connect();
          try {
            await createLedger(peer);
            for (const migration of artifact.roles.mainnet.migrations)
              await peer.query(
                `INSERT INTO ${ledger("mainnet")}(id,migration_name,checksum,finished_at) VALUES($1,$1,$2,now())`,
                [migration.name, migration.checksum],
              );
            if (kind !== "fixed")
              await peer.query(
                "CREATE TABLE mainnet.callback_marker(id integer)",
              );
          } finally {
            await peer.end();
          }
          return { code: 0, signal: null, output: "", retryable: false };
        },
        { delaysMs: [0], wait: async () => {}, log: () => {} },
        { allowUnbound: true },
      );
      expect(code).toBe(0);
      const closing = closeRoleStep(
        context,
        kind === "fixed"
          ? async () => ({ added: ["_prisma_migrations"], removed: [] })
          : liveMembershipDiff,
        {
          seal: true,
          allowUnbound: true,
          afterSeal: async () => {
            if (kind !== "fixed")
              await writer.query(
                "INSERT INTO mainnet.callback_marker VALUES(1)",
              );
            if (kind === "callback fails") throw new Error("Callback failed.");
          },
        },
      );
      if (kind === "callback fails")
        await expect(closing).rejects.toThrow("Callback failed.");
      else expect((await closing).record?.checkpoint).toBeNull();
      await writer.query("SELECT pg_advisory_unlock(40,45)");
      const peer = await connect();
      try {
        const { payload } = (
          await peer.query(
            `SELECT payload FROM ${qualified(placementRecord.schema, placementRecord.name)}`,
          )
        ).rows[0];
        expect(payload.receipts.mainnet).toBe(
          kind === "callback fails" ? "pending" : "applied on empty",
        );
        expect(payload.checkpoint?.role ?? null).toBe(
          kind === "callback fails" ? "mainnet" : null,
        );
        if (kind !== "fixed")
          expect(
            (
              await peer.query(
                "SELECT count(*)::int AS count FROM mainnet.callback_marker",
              )
            ).rows[0].count,
          ).toBe(kind === "callback fails" ? 0 : 1);
      } finally {
        await peer.end();
      }
    },
    deadline,
  );
});
