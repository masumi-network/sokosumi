import { randomUUID } from "node:crypto";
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
import {
  boundPlacement,
  checkpoint,
  createRecord,
  readPlacement,
  sealReceipt,
  stepEnd,
} from "../network-rehearsal/record.js";
import { type Role, roles } from "./artifact.js";
import { inspectLedger } from "./ledger.js";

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
  );
  it("refuses a finished checksum mismatch or a foreign migration on either side of the prefix", async () => {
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
  });
  it("counts foreign rolled-back attempts and refuses unfinished or contradictory attempts", async () => {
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
  });
  it("detects changed bytes in every inspected field of a rolled-back row", async () => {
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
      await db.query(`UPDATE ${ledger("mainnet")} SET ${change} WHERE id='z'`);
      expect((await inspect()).digest).not.toBe(before);
      await db.query("ROLLBACK TO SAVEPOINT edit");
    }
  });
  it("refuses a replacement ledger even when its columns match", async () => {
    await db.query(
      `ALTER TABLE ${ledger("mainnet")} RENAME TO previous; CREATE TABLE ${ledger("mainnet")} (LIKE mainnet.previous INCLUDING ALL)`,
    );
    expect(await inspect()).toMatchObject({ state: "L-BAD", digest: null });
  });
  it("refuses a replacement namespace even when it contains the recorded table", async () => {
    await db.query(
      `ALTER SCHEMA mainnet RENAME TO previous; CREATE SCHEMA mainnet; ALTER TABLE previous._prisma_migrations SET SCHEMA mainnet`,
    );
    expect((await inspect()).state).toBe("L-BAD");
  });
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
  ])("refuses a ledger with %s", async (_, alter) => {
    await db.query(`ALTER TABLE ${ledger("mainnet")} ${alter}`);
    expect((await inspect()).state).toBe("L-BAD");
  });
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
  it("returns a usable transaction after the table lock times out", async () => {
    await peer.query(
      `BEGIN; LOCK TABLE ${ledger("mainnet")} IN ACCESS EXCLUSIVE MODE`,
    );
    await db.query("SET LOCAL lock_timeout='100ms'");
    await expectUsableRefusal();
  });
  it("returns a usable transaction when a ledger column needs SELECT", async () => {
    await peer.query(`GRANT USAGE ON SCHEMA mainnet TO pg_read_all_settings;
      GRANT UPDATE, SELECT(id, migration_name, started_at, finished_at, rolled_back_at, applied_steps_count)
        ON ${ledger("mainnet")} TO pg_read_all_settings`);
    await db.query("SET LOCAL ROLE pg_read_all_settings");
    await expectUsableRefusal();
    await peer.query(
      `GRANT SELECT(checksum) ON ${ledger("mainnet")} TO pg_read_all_settings`,
    );
    expect((await inspect()).state).toBe("L-EMPTY");
  });
  it("requires UTF8 client encoding for a bound observation", async () => {
    await db.query("SET LOCAL client_encoding='LATIN1'");
    await expectUsableRefusal();
  });
  it("rejects a row decoding error on a live session", async () => {
    await insert("mainnet", 0, "a");
    db.setTypeParser(pg.types.builtins.VARCHAR, () => {
      throw new Error("Row decoding failed.");
    });
    await expect(inspect()).rejects.toThrow(
      "Migration ledger inspection failed.",
    );
    await expectReleasedSavepoint();
    expect((await db.query("SELECT 1")).rowCount).toBe(1);
  });
  it("rejects with the inspection error when the waiting reader session ends", async () => {
    const { pid } = (await db.query("SELECT pg_backend_pid() AS pid")).rows[0];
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
          await admin.query("SELECT pg_terminate_backend($1, 5000) AS ended", [
            pid,
          ])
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
  });
  it("holds the recorded schema and table locks until transaction end", async () => {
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
  });
  it("requires the placement session and a settled transaction", async () => {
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
  });
});
