import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../baseline-reference/replay-fixture.js";
import {
  digest,
  publicCatalog,
  quote,
  readSplitCatalog,
} from "../network-rehearsal/catalog.js";
import { matchesMoveMarker } from "../network-rehearsal/move.js";
import { placementRecord } from "../network-rehearsal/record.js";
import { packageRoot, roles } from "./artifact.js";
import { copyBaselines } from "./baseline-fixture.js";
import { generateBaselines } from "./baseline-generator.js";
import { checkThreeSchemaDrift } from "./drift.js";

const source = process.env.NETWORK_DEPLOY_TEST_DATABASE_URL;
const migration = "20261207000000_baseline";
const prisma = join(packageRoot, "node_modules/.bin/prisma");

async function withClient<T>(url: URL, run: (db: Client) => Promise<T>) {
  const db = await connect(url);
  try {
    return await run(db);
  } finally {
    await db.end();
  }
}

async function withPair<T>(
  targetUrl: URL,
  expectedUrl: URL,
  run: (target: Client, expected: Client) => Promise<T>,
) {
  return withClient(targetUrl, (target) =>
    withClient(expectedUrl, (expected) => run(target, expected)),
  );
}

function command(program: string, args: string[], env = process.env) {
  const result = spawnSync(program, args, {
    cwd: packageRoot,
    env,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 240_000,
  });
  if (result.error || result.signal || result.status === null) {
    throw Error(`Fixture command did not finish: ${program}`);
  }
  return result;
}

function deployAll(url: URL, dir: string) {
  for (const role of roles) {
    const target = new URL(url);
    target.searchParams.set("schema", role);
    const side = role === "shared" ? "shared" : "network";
    const result = command(
      prisma,
      ["migrate", "deploy", "--config", join(dir, side, "prisma.config.ts")],
      { ...process.env, NETWORK_DEPLOY_TARGET: target.href },
    );
    assert.equal(result.status, 0, `deploy ${role}`);
  }
}

// The split layout the generator reads: the committed baselines, without a
// ledger in their schemas.
async function deployReference(url: URL, work: string) {
  deployAll(url, copyBaselines(work));
  await withClient(url, async (db) => {
    for (const role of roles)
      await db.query(`DROP TABLE ${quote(role)}._prisma_migrations`);
  });
}

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  try {
    await once(listener, "listening");
    const a = listener.address();
    if (!a || typeof a === "string") throw Error("Missing listener.");
    return a.port;
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
}

describe.skipIf(!source)("Three-schema drift check", () => {
  let admin: Client;
  let work: string;
  let ref: URL;
  let fresh: URL;
  const owned: string[] = [];

  async function create(template?: URL) {
    const name = "drift_" + randomUUID().replaceAll("-", "");
    await admin.query(
      `CREATE DATABASE ${quote(name)} TEMPLATE ${quote(template?.pathname.slice(1) ?? "template0")}`,
    );
    owned.push(name);
    return new URL(name, source);
  }

  beforeAll(async () => {
    admin = await connect(new URL(source!));
    work = await mkdtemp(join(packageRoot, ".drift-"));
    const out = join(work, "baselines");

    // A round trip: the reference is built from the committed baselines.
    ref = await create();
    // The split layout the generator reads has no ledger in its schemas.
    await deployReference(ref, work);

    await withClient(ref, (db) => generateBaselines(db, out, migration));
    fresh = await create();
    deployAll(fresh, out);
  }, 300_000);

  afterAll(async () => {
    try {
      for (const name of owned.toReversed()) {
        await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
      }
    } finally {
      await admin?.end();
      if (work) await rm(work, { recursive: true, force: true });
    }
  }, 300_000);

  it("T1 passes clean baseline parity against the split reference with pg_dump", async () => {
    const result = await withPair(fresh, ref, (target, expected) =>
      checkThreeSchemaDrift(target, expected, {
        dump: { targetUrl: fresh, expectedUrl: ref },
      }),
    );
    expect(result).toEqual({ ok: true, differences: [] });
  }, 30_000);

  it("T2 gates public.sokosumi_network_placement behind allowPlacementRecord", async () => {
    const placed = await create(fresh);
    await withClient(placed, (db) =>
      db.query(`
        CREATE TABLE ${quote(placementRecord.schema)}.${quote(placementRecord.name)} (
          singleton pg_catalog.bool GENERATED ALWAYS AS (true) STORED PRIMARY KEY,
          revision pg_catalog.int8 NOT NULL,
          payload pg_catalog.jsonb NOT NULL
        )
      `),
    );

    const rejected = await withPair(placed, ref, (target, expected) =>
      checkThreeSchemaDrift(target, expected, {
        dump: { targetUrl: placed, expectedUrl: ref },
      }),
    );
    expect(rejected.ok).toBe(false);
    expect(
      rejected.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "public" &&
          d.reason === "extra" &&
          d.key.includes(placementRecord.name),
      ),
    ).toBe(true);
    expect(
      rejected.differences.some(
        (d) => d.source === "pg_dump" && d.schema === "public",
      ),
    ).toBe(true);

    const allowed = await withPair(placed, ref, (target, expected) =>
      checkThreeSchemaDrift(target, expected, {
        allowPlacementRecord: true,
        dump: { targetUrl: placed, expectedUrl: ref },
      }),
    );
    expect(allowed).toEqual({ ok: true, differences: [] });

    const sharedPlacement = await create(fresh);
    await withClient(sharedPlacement, (db) =>
      db.query(`
        CREATE TABLE shared.${quote(placementRecord.name)} (
          singleton pg_catalog.bool GENERATED ALWAYS AS (true) STORED PRIMARY KEY,
          revision pg_catalog.int8 NOT NULL,
          payload pg_catalog.jsonb NOT NULL
        )
      `),
    );
    const sharedRejected = await withPair(
      sharedPlacement,
      ref,
      (target, expected) =>
        checkThreeSchemaDrift(target, expected, {
          allowPlacementRecord: true,
        }),
    );
    expect(sharedRejected.ok).toBe(false);
    expect(
      sharedRejected.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "shared" &&
          d.reason === "extra" &&
          d.key.includes(placementRecord.name),
      ),
    ).toBe(true);
  }, 30_000);

  it("T3 detects a missing user schema and an extra one on the reference, and leaves an extra one on the target to the rules", async () => {
    const missingPreprod = await create(fresh);
    await withClient(missingPreprod, (db) =>
      db.query("DROP SCHEMA preprod CASCADE"),
    );
    const missingResult = await withPair(
      missingPreprod,
      ref,
      (target, expected) =>
        checkThreeSchemaDrift(target, expected, {
          dump: { targetUrl: missingPreprod, expectedUrl: ref },
        }),
    );
    expect(missingResult.ok).toBe(false);
    expect(missingResult.differences).toContainEqual({
      source: "schemas",
      schema: "preprod",
      key: "preprod",
      reason: "missing on target",
    });

    const extraSchema = await create(fresh);
    await withClient(extraSchema, (db) =>
      db.query("CREATE SCHEMA extra_schema"),
    );
    const extraResult = await withPair(extraSchema, ref, (target, expected) =>
      checkThreeSchemaDrift(target, expected, {
        dump: { targetUrl: extraSchema, expectedUrl: ref },
      }),
    );
    expect(extraResult).toEqual({ ok: true, differences: [] });

    const extraExpected = await create(ref);
    await withClient(extraExpected, (db) =>
      db.query("CREATE SCHEMA extra_schema"),
    );
    const extraExpectedResult = await withPair(
      fresh,
      extraExpected,
      (target, expected) => checkThreeSchemaDrift(target, expected),
    );
    expect(extraExpectedResult.ok).toBe(false);
    expect(extraExpectedResult.differences).toContainEqual({
      source: "schemas",
      schema: "extra_schema",
      key: "extra_schema",
      reason: "extra on expected",
    });

    const missingExpectedPreprod = await create(ref);
    await withClient(missingExpectedPreprod, (db) =>
      db.query("DROP SCHEMA preprod CASCADE"),
    );
    const missingExpectedResult = await withPair(
      fresh,
      missingExpectedPreprod,
      (target, expected) =>
        checkThreeSchemaDrift(target, expected, {
          dump: { targetUrl: fresh, expectedUrl: missingExpectedPreprod },
        }),
    );
    expect(missingExpectedResult.ok).toBe(false);
    expect(missingExpectedResult.differences).toContainEqual({
      source: "schemas",
      schema: "preprod",
      key: "preprod",
      reason: "missing on expected",
    });
  }, 30_000);

  it("T4 detects crossing-FK, default, public, link-check, and column-position drift", async () => {
    // (a) Drop one shared -> mainnet crossing FK
    const dropSharedFk = await create(fresh);
    const sharedFk = await withClient(dropSharedFk, async (db) => {
      const { rows } = await db.query<{ table: string; name: string }>(`
        SELECT c.relname AS "table", co.conname AS name
        FROM pg_catalog.pg_constraint co
        JOIN pg_catalog.pg_class c ON c.oid = co.conrelid
        JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
        JOIN pg_catalog.pg_class p ON p.oid = co.confrelid
        JOIN pg_catalog.pg_namespace pns ON pns.oid = p.relnamespace
        WHERE co.contype = 'f' AND ns.nspname = 'shared' AND pns.nspname = 'mainnet'
        ORDER BY c.relname, co.conname LIMIT 1
      `);
      assert.equal(rows.length, 1);
      await db.query(
        `ALTER TABLE shared.${quote(rows[0].table)} DROP CONSTRAINT ${quote(rows[0].name)}`,
      );
      return rows[0];
    });
    const resSharedFk = await withPair(dropSharedFk, ref, (t, e) =>
      checkThreeSchemaDrift(t, e),
    );
    expect(resSharedFk.ok).toBe(false);
    expect(
      resSharedFk.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "shared" &&
          d.reason === "missing" &&
          d.key.includes(sharedFk.name),
      ),
    ).toBe(true);

    // (b) Drop one mainnet -> shared crossing FK
    const dropMainnetFk = await create(fresh);
    const mainnetFk = await withClient(dropMainnetFk, async (db) => {
      const { rows } = await db.query<{ table: string; name: string }>(`
        SELECT c.relname AS "table", co.conname AS name
        FROM pg_catalog.pg_constraint co
        JOIN pg_catalog.pg_class c ON c.oid = co.conrelid
        JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
        JOIN pg_catalog.pg_class p ON p.oid = co.confrelid
        JOIN pg_catalog.pg_namespace pns ON pns.oid = p.relnamespace
        WHERE co.contype = 'f' AND ns.nspname = 'mainnet' AND pns.nspname = 'shared'
        ORDER BY c.relname, co.conname LIMIT 1
      `);
      assert.equal(rows.length, 1);
      await db.query(
        `ALTER TABLE mainnet.${quote(rows[0].table)} DROP CONSTRAINT ${quote(rows[0].name)}`,
      );
      return rows[0];
    });
    const resMainnetFk = await withPair(dropMainnetFk, ref, (t, e) =>
      checkThreeSchemaDrift(t, e),
    );
    expect(resMainnetFk.ok).toBe(false);
    expect(
      resMainnetFk.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "mainnet" &&
          d.reason === "missing" &&
          d.key.includes(mainnetFk.name),
      ),
    ).toBe(true);

    // (c) Alter a shared column default
    const alteredDefault = await create(fresh);
    await withClient(alteredDefault, (db) =>
      db.query(
        "ALTER TABLE shared.vendor ALTER COLUMN slug SET DEFAULT 'drift'",
      ),
    );
    const resDefault = await withPair(alteredDefault, ref, (t, e) =>
      checkThreeSchemaDrift(t, e),
    );
    expect(resDefault.ok).toBe(false);
    expect(
      resDefault.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "shared" &&
          d.reason === "changed" &&
          d.key.includes("vendor") &&
          d.key.includes("slug"),
      ),
    ).toBe(true);

    // (d) Drop public extension unaccent
    const droppedExt = await create(fresh);
    await withClient(droppedExt, (db) =>
      db.query("DROP EXTENSION unaccent CASCADE"),
    );
    const resExt = await withPair(droppedExt, ref, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        dump: { targetUrl: droppedExt, expectedUrl: ref },
      }),
    );
    expect(resExt.ok).toBe(false);
    expect(
      resExt.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "public" &&
          d.reason === "missing" &&
          d.key.includes("unaccent"),
      ),
    ).toBe(true);

    // (e) Change preprod link table CHECK literal to 'mainnet'
    const badLinkCheck = await create(fresh);
    await withClient(badLinkCheck, (db) =>
      db.query(`
        ALTER TABLE preprod.task_event_charge
          DROP CONSTRAINT task_event_charge_network_check,
          ADD CONSTRAINT task_event_charge_network_check CHECK (network = 'mainnet'::text)
      `),
    );
    const resLink = await withPair(badLinkCheck, ref, (t, e) =>
      checkThreeSchemaDrift(t, e),
    );
    expect(resLink.ok).toBe(false);
    expect(
      resLink.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "preprod" &&
          d.key.includes("task_event_charge_network_check"),
      ),
    ).toBe(true);
    expect(resLink.differences.some((d) => d.source === "symmetry")).toBe(true);

    // (f) Swapped column positions on otherwise-identical table
    const targetSwapped = await create(fresh);
    const expectedSwapped = await create(ref);
    await withClient(expectedSwapped, (db) =>
      db.query(
        "CREATE TABLE shared.drift_col_order (first_col int, second_col int)",
      ),
    );
    await withClient(targetSwapped, (db) =>
      db.query(
        "CREATE TABLE shared.drift_col_order (second_col int, first_col int)",
      ),
    );
    const resSwap = await withPair(targetSwapped, expectedSwapped, (t, e) =>
      checkThreeSchemaDrift(t, e),
    );
    expect(resSwap.ok).toBe(false);
    expect(
      resSwap.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "shared" &&
          d.reason === "changed" &&
          d.key.includes("drift_col_order") &&
          d.key.includes("first_col"),
      ),
    ).toBe(true);
    expect(
      resSwap.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "shared" &&
          d.reason === "changed" &&
          d.key.includes("drift_col_order") &&
          d.key.includes("second_col"),
      ),
    ).toBe(true);
  }, 60_000);

  it("T5 detects outcome drift against split-outcome.json even when both databases share the mutation", async () => {
    const mutatedTarget = await create(fresh);
    const mutatedExpected = await create(ref);
    const disable = "ALTER TABLE shared.task DISABLE TRIGGER history_task_sync";
    await withClient(mutatedTarget, (db) => db.query(disable));
    await withClient(mutatedExpected, (db) => db.query(disable));

    const result = await withPair(mutatedTarget, mutatedExpected, (t, e) =>
      checkThreeSchemaDrift(t, e),
    );
    expect(result.ok).toBe(false);
    expect(
      result.differences.some(
        (d) =>
          d.source === "outcome" &&
          d.schema === "shared" &&
          d.key.includes("history_task_sync"),
      ),
    ).toBe(true);
  }, 30_000);

  it("T6 detects mainnet/preprod asymmetry even when target and expected match each other", async () => {
    const asymTarget = await create(fresh);
    const asymExpected = await create(ref);
    const addIndex = 'CREATE INDEX drift_asym_idx ON preprod."Job"(id)';
    await withClient(asymTarget, (db) => db.query(addIndex));
    await withClient(asymExpected, (db) => db.query(addIndex));

    const result = await withPair(asymTarget, asymExpected, (t, e) =>
      checkThreeSchemaDrift(t, e),
    );
    expect(result.ok).toBe(false);
    expect(result.differences.some((d) => d.source === "catalog")).toBe(false);
    expect(
      result.differences.some(
        (d) => d.source === "symmetry" && d.key.includes("drift_asym_idx"),
      ),
    ).toBe(true);
  }, 30_000);

  it("T7 catches attributes absent from readCatalog when dump is provided", async () => {
    const replicaTarget = await create(fresh);
    await withClient(replicaTarget, (db) =>
      db.query('ALTER TABLE shared."user" REPLICA IDENTITY FULL'),
    );

    const withoutDump = await withPair(replicaTarget, ref, (t, e) =>
      checkThreeSchemaDrift(t, e),
    );
    expect(withoutDump).toEqual({ ok: true, differences: [] });

    const withDump = await withPair(replicaTarget, ref, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        dump: { targetUrl: replicaTarget, expectedUrl: ref },
      }),
    );
    expect(withDump).toEqual({
      ok: false,
      differences: [
        {
          source: "pg_dump",
          schema: "shared",
          key: "shared",
          reason: "schema dump differs",
        },
      ],
    });
  }, 30_000);

  it("T8 refuses non-idle connections, succeeds on read-only sessions, and fails closed on pg_dump error", async () => {
    await withPair(fresh, ref, async (target, expected) => {
      await target.query("BEGIN");
      await expect(checkThreeSchemaDrift(target, expected)).rejects.toThrow(
        /idle/,
      );
      expect(target.getTransactionStatus()).toBe("T");
      await target.query("ROLLBACK");

      await expected.query("BEGIN");
      await expect(checkThreeSchemaDrift(target, expected)).rejects.toThrow(
        /idle/,
      );
      expect(expected.getTransactionStatus()).toBe("T");
      await expected.query("ROLLBACK");

      await target.query(
        "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY",
      );
      await expected.query(
        "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY",
      );
      const before = await withClient(fresh, async (db) => {
        await db.query("BEGIN READ ONLY");
        return readSplitCatalog(db);
      });
      const result = await checkThreeSchemaDrift(target, expected);
      expect(result).toEqual({ ok: true, differences: [] });
      expect(target.getTransactionStatus()).toBe("I");
      expect(expected.getTransactionStatus()).toBe("I");
      const after = await withClient(fresh, async (db) => {
        await db.query("BEGIN READ ONLY");
        return readSplitCatalog(db);
      });
      assert.deepEqual(after, before);

      let dumpError: unknown;
      try {
        await checkThreeSchemaDrift(target, expected, {
          dump: { targetUrl: fresh, expectedUrl: ref, pgDump: "false" },
        });
      } catch (error) {
        dumpError = error;
      }
      expect(dumpError).toBeInstanceOf(Error);
      const message = (dumpError as Error).message;
      expect(message).toMatch(/pg_dump failed/);
      // A URL without a password has nothing to leak, and "" is in every text.
      if (fresh.password) expect(message).not.toContain(fresh.password);
      expect(message).not.toContain(fresh.host);
      // A failed dump leaves no transaction and no exported snapshot behind.
      expect(target.getTransactionStatus()).toBe("I");
      expect(expected.getTransactionStatus()).toBe("I");

      await expect(
        checkThreeSchemaDrift(target, expected, {
          dump: { targetUrl: fresh, expectedUrl: ref, pgDump: "true" },
        }),
      ).rejects.toThrow(/self-check failed/);
      expect(target.getTransactionStatus()).toBe("I");
      expect(expected.getTransactionStatus()).toBe("I");
      expect(
        await checkThreeSchemaDrift(target, expected, {
          dump: { targetUrl: fresh, expectedUrl: ref },
        }),
      ).toEqual({ ok: true, differences: [] });
    });

    const timedOutTarget = await create(fresh);
    await withClient(timedOutTarget, (db) =>
      db.query("CREATE SCHEMA drift_timeout_schema"),
    );
    await withPair(timedOutTarget, ref, async (target, expected) => {
      await target.query("SET statement_timeout = 1");
      await expect(checkThreeSchemaDrift(target, expected)).rejects.toThrow(
        /operation failed \[57014\]/,
      );
      expect(target.getTransactionStatus()).toBe("I");
      expect(expected.getTransactionStatus()).toBe("I");
    });
  }, 30_000);

  it("T9 reads the same result whatever the caller's session path is", async () => {
    const extraPath = await create(fresh);
    await withClient(extraPath, (db) =>
      db.query(`
        CREATE SCHEMA caller_path_schema;
        CREATE FUNCTION caller_path_schema.name_ne(
          pg_catalog.name,
          pg_catalog.name
        ) RETURNS pg_catalog.bool LANGUAGE SQL IMMUTABLE AS $$
          SELECT false
        $$;
        CREATE OPERATOR caller_path_schema.<> (
          LEFTARG = pg_catalog.name,
          RIGHTARG = pg_catalog.name,
          FUNCTION = caller_path_schema.name_ne
        );
      `),
    );

    const runWithPath = (path: string) =>
      withPair(extraPath, ref, async (target, expected) => {
        await target.query(`SET search_path TO ${path}`);
        return checkThreeSchemaDrift(target, expected, {
          dump: { targetUrl: extraPath, expectedUrl: ref },
        });
      });

    const catalogOnly = await runWithPath("pg_catalog");
    const extraPathFirst = await runWithPath("caller_path_schema, pg_catalog");

    expect(extraPathFirst).toEqual(catalogOnly);
    expect(catalogOnly).toEqual({ ok: true, differences: [] });

    // The same holds for a refusal: a role table gains an outside child.
    await withClient(extraPath, (db) =>
      db.query(
        "CREATE TABLE caller_path_schema.child () INHERITS (shared.vendor)",
      ),
    );
    const refused = await runWithPath("pg_catalog");
    expect(await runWithPath("caller_path_schema, pg_catalog")).toEqual(
      refused,
    );
    expect(refused.ok).toBe(false);
    expect(refused.differences.map((d) => d.source)).toContain("boundary");
  }, 30_000);

  it("T10 accepts only a matching mainnet move marker and keeps all other comments as drift", async () => {
    const computeMarker = async (targetUrl: URL, runId: string) =>
      withClient(targetUrl, async (db) => {
        await db.query("BEGIN READ ONLY");
        try {
          const rows = await readSplitCatalog(db);
          const checksum = digest(
            JSON.stringify(
              publicCatalog(
                rows.filter(
                  (row) =>
                    row.schema !== "public" &&
                    row.table !== "_prisma_migrations" &&
                    !(
                      row.kind === "table" && row.name === "_prisma_migrations"
                    ) &&
                    (row.kind !== "schema comment" || row.schema !== "mainnet"),
                ),
              ),
            ),
          );
          return `network-rehearsal-v1:${runId}:${checksum}`;
        } finally {
          await db.query("ROLLBACK");
        }
      });

    const runId = randomUUID();
    const withMarker = await create(fresh);
    const marker = await computeMarker(withMarker, runId);
    await withClient(withMarker, async (db) => {
      await db.query(`COMMENT ON SCHEMA mainnet IS '${marker}'`);
      await db.query("BEGIN READ ONLY");
      try {
        const rows = (await readSplitCatalog(db)).filter(
          (row) =>
            row.table !== "_prisma_migrations" &&
            !(row.kind === "table" && row.name === "_prisma_migrations"),
        );
        expect(matchesMoveMarker(rows, runId)).toBe(true);
      } finally {
        await db.query("ROLLBACK");
      }
    });

    const withoutOption = await withPair(withMarker, ref, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        dump: { targetUrl: withMarker, expectedUrl: ref },
      }),
    );
    expect(withoutOption.ok).toBe(false);
    expect(
      withoutOption.differences.map((d) => `${d.source}:${d.schema}`),
    ).toEqual(
      expect.arrayContaining([
        "catalog:mainnet",
        "symmetry:preprod",
        "pg_dump:mainnet",
      ]),
    );

    const wrongRunId = await withPair(withMarker, ref, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        allowMoveMarkerRunId: randomUUID(),
        dump: { targetUrl: withMarker, expectedUrl: ref },
      }),
    );
    expect(wrongRunId.ok).toBe(false);
    expect(
      wrongRunId.differences.map((d) => `${d.source}:${d.schema}`),
    ).toEqual(
      expect.arrayContaining([
        "catalog:mainnet",
        "symmetry:preprod",
        "pg_dump:mainnet",
      ]),
    );

    const allowed = await withPair(withMarker, ref, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        allowMoveMarkerRunId: runId,
        dump: { targetUrl: withMarker, expectedUrl: ref },
      }),
    );
    expect(allowed).toEqual({ ok: true, differences: [] });

    const preprodComment = await create(fresh);
    await withClient(preprodComment, (db) =>
      db.query("COMMENT ON SCHEMA preprod IS 'unexpected preprod comment'"),
    );
    const preprodResult = await withPair(preprodComment, ref, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        allowMoveMarkerRunId: runId,
        dump: { targetUrl: preprodComment, expectedUrl: ref },
      }),
    );
    expect(preprodResult.ok).toBe(false);
    expect(
      preprodResult.differences.map((d) => `${d.source}:${d.schema}`),
    ).toEqual(
      expect.arrayContaining([
        "catalog:preprod",
        "symmetry:mainnet",
        "pg_dump:preprod",
      ]),
    );

    const sharedComment = await create(fresh);
    await withClient(sharedComment, (db) =>
      db.query("COMMENT ON SCHEMA shared IS 'unexpected shared comment'"),
    );
    const sharedResult = await withPair(sharedComment, ref, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        allowMoveMarkerRunId: runId,
        dump: { targetUrl: sharedComment, expectedUrl: ref },
      }),
    );
    expect(sharedResult.ok).toBe(false);
    expect(
      sharedResult.differences.map((d) => `${d.source}:${d.schema}`),
    ).toEqual(expect.arrayContaining(["catalog:shared", "pg_dump:shared"]));

    for (const badComment of [
      "not a move marker",
      `network-rehearsal-v1:${runId}:${"0".repeat(64)}`,
    ]) {
      const badMainnet = await create(fresh);
      await withClient(badMainnet, (db) =>
        db.query(`COMMENT ON SCHEMA mainnet IS '${badComment}'`),
      );
      const badResult = await withPair(badMainnet, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          allowMoveMarkerRunId: runId,
          dump: { targetUrl: badMainnet, expectedUrl: ref },
        }),
      );
      expect(badResult.ok).toBe(false);
      expect(
        badResult.differences.map((d) => `${d.source}:${d.schema}`),
      ).toEqual(
        expect.arrayContaining([
          "catalog:mainnet",
          "symmetry:preprod",
          "pg_dump:mainnet",
        ]),
      );
    }

    const objectComment = await create(fresh);
    await withClient(objectComment, (db) =>
      db.query(
        "COMMENT ON TABLE mainnet.\"Job\" IS 'unexpected object comment'",
      ),
    );
    const objectMarker = await computeMarker(objectComment, runId);
    await withClient(objectComment, (db) =>
      db.query(`COMMENT ON SCHEMA mainnet IS '${objectMarker}'`),
    );
    const objectResult = await withPair(objectComment, ref, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        allowMoveMarkerRunId: runId,
        dump: { targetUrl: objectComment, expectedUrl: ref },
      }),
    );
    expect(objectResult.ok).toBe(false);
    expect(
      objectResult.differences.some(
        (d) =>
          d.source === "catalog" &&
          d.schema === "mainnet" &&
          d.reason === "changed" &&
          d.key.includes("Job"),
      ),
    ).toBe(true);
    expect(
      objectResult.differences.some(
        (d) => d.source === "catalog" && d.key.includes("schema comment"),
      ),
    ).toBe(false);
    expect(objectResult.differences.some((d) => d.source === "symmetry")).toBe(
      true,
    );
    expect(
      objectResult.differences.some(
        (d) => d.source === "pg_dump" && d.schema === "mainnet",
      ),
    ).toBe(true);
  }, 60_000);

  // Registration tolerates on the target only what nothing connects to the
  // application. Every case below runs with the real dump on.
  describe("registration rules", () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    // Synthetic cluster roles: `owner` owns an outside schema; `host` and `second`
    // create default privileges and have no member; `lead` has one; `login` can log in.
    // Their names are random and no other database holds an object, a schema or a
    // setting of theirs, so no check on another database of the cluster reads them.
    const owner = quote(`drift_owner_${suffix}`);
    const host = quote(`drift_host_${suffix}`);
    const second = quote(`drift_second_${suffix}`);
    const lead = quote(`drift_lead_${suffix}`);
    const group = quote(`drift_group_${suffix}`);
    const login = quote(`drift_login_${suffix}`);
    const everyRole = [owner, host, second, lead, group, login].join(", ");
    const createRoles = `
      CREATE ROLE ${owner} NOLOGIN; CREATE ROLE ${host} NOLOGIN;
      CREATE ROLE ${second} NOLOGIN; CREATE ROLE ${lead} NOLOGIN;
      CREATE ROLE ${group} NOLOGIN; CREATE ROLE ${login} LOGIN;
      GRANT ${lead} TO ${login};
    `;
    // What registration tolerates on the target, in one database.
    const tolerated = `
      CREATE EXTENSION pg_stat_statements WITH SCHEMA public;
      CREATE SCHEMA drift_types;
      CREATE EXTENSION hstore WITH SCHEMA drift_types;
      CREATE SCHEMA drift_outside AUTHORIZATION ${owner};
      CREATE TYPE drift_outside.kind AS ENUM ('a', 'b');
      CREATE TABLE drift_outside.item (id integer PRIMARY KEY, kind drift_outside.kind);
      CREATE FUNCTION drift_outside.one() RETURNS integer LANGUAGE sql AS 'SELECT 1';
      ALTER TYPE drift_outside.kind OWNER TO ${owner};
      ALTER TABLE drift_outside.item OWNER TO ${owner};
      ALTER FUNCTION drift_outside.one() OWNER TO ${owner};
      CREATE FUNCTION drift_outside.on_ddl() RETURNS event_trigger LANGUAGE plpgsql AS 'BEGIN NULL; END';
      CREATE EVENT TRIGGER drift_event ON ddl_command_start EXECUTE FUNCTION drift_outside.on_ddl();
      ALTER EVENT TRIGGER drift_event DISABLE;
      ALTER DEFAULT PRIVILEGES FOR ROLE ${host} IN SCHEMA public GRANT ALL ON TABLES TO ${group} WITH GRANT OPTION;
      ALTER DEFAULT PRIVILEGES FOR ROLE ${host} IN SCHEMA public GRANT ALL ON SEQUENCES TO ${group} WITH GRANT OPTION;
      UPDATE pg_catalog.pg_extension SET extowner = '${host}'::regrole WHERE oid < 16384;
    `;
    let moved: URL;
    let mark: number;

    type Result = Awaited<ReturnType<typeof checkThreeSchemaDrift>>;
    const check = (target: URL, expected: URL = ref, pgDump?: string) =>
      withPair(target, expected, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          dump: { targetUrl: target, expectedUrl: expected, pgDump },
        }),
      );
    const sources = (result: Result) =>
      [...new Set(result.differences.map((d) => d.source))].sort();
    const nameOf = (url: URL) => url.pathname.slice(1);

    // One clone per case, dropped when the case ends.
    async function cloned<T>(
      template: URL,
      statements: string,
      run: (url: URL) => Promise<T>,
    ) {
      const url = await create(template);
      try {
        if (statements) await withClient(url, (db) => db.query(statements));
        return await run(url);
      } finally {
        await admin.query(`DROP DATABASE ${quote(nameOf(url))} WITH (FORCE)`);
        owned.splice(owned.indexOf(nameOf(url)), 1);
      }
    }
    // The sources a changed clone of the tolerated target is refused with.
    const refused = (statements: string, expected: URL = ref) =>
      cloned(moved, statements, async (url) => {
        const result = await check(url, expected);
        expect(result.ok).toBe(false);
        return sources(result);
      });

    beforeAll(async () => {
      mark = owned.length;
      await admin.query(createRoles);
      moved = await create(fresh);
      await withClient(moved, (db) => db.query(tolerated));
    }, 60_000);

    afterAll(async () => {
      for (const name of owned.splice(mark).toReversed())
        await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS ${everyRole}`);
    }, 60_000);

    it("passes a target with an extra extension in public, one outside it, outside schemas, a disabled event trigger and tolerated default privileges", async () => {
      expect(await check(moved)).toEqual({ ok: true, differences: [] });
    }, 30_000);

    it("compares the members of a required extension by definition, not by OID", async () => {
      const oid = (url: URL) =>
        withClient(url, async (db) => {
          const { rows } = await db.query<{ oid: number }>(
            "SELECT 'public.unaccent(text)'::regprocedure::oid::int AS oid",
          );
          return rows[0].oid;
        });
      expect(await oid(fresh)).not.toBe(await oid(ref));
      expect(await check(fresh)).toEqual({ ok: true, differences: [] });
    }, 30_000);

    it.each<[string, string]>([
      [
        "an outside table that inherits a role table",
        "CREATE TABLE drift_outside.child () INHERITS (shared.vendor)",
      ],
      [
        "an outside table attached to a role table as its child",
        "CREATE TABLE drift_outside.child (LIKE shared.vendor); ALTER TABLE drift_outside.child INHERIT shared.vendor",
      ],
      [
        "a role table that inherits an outside table",
        "CREATE TABLE shared.drift_child () INHERITS (drift_outside.item)",
      ],
      [
        "an outside partition of a role table",
        "CREATE TABLE shared.drift_parted (id integer) PARTITION BY LIST (id); CREATE TABLE drift_outside.part PARTITION OF shared.drift_parted FOR VALUES IN (1)",
      ],
      [
        "a role table that is a partition of an outside table",
        "CREATE TABLE drift_outside.parted (id integer) PARTITION BY LIST (id); CREATE TABLE shared.drift_part PARTITION OF drift_outside.parted FOR VALUES IN (1)",
      ],
      [
        "an outside foreign key to a role table",
        "CREATE TABLE drift_outside.pointer AS SELECT id FROM shared.vendor WITH NO DATA; ALTER TABLE drift_outside.pointer ADD FOREIGN KEY (id) REFERENCES shared.vendor(id)",
      ],
      [
        "a foreign key of a role table to an outside table",
        "ALTER TABLE shared.vendor ADD COLUMN drift_item integer REFERENCES drift_outside.item(id)",
      ],
      [
        "an outside view over a role table",
        "CREATE VIEW drift_outside.vendors AS SELECT id FROM shared.vendor",
      ],
      [
        "outside statistics on a role table",
        "CREATE STATISTICS drift_outside.vendor_names ON name, slug FROM shared.vendor",
      ],
      [
        "a cast into a required type that is no member of its extension",
        "CREATE FUNCTION drift_outside.to_vector(text) RETURNS public.vector LANGUAGE sql AS 'SELECT ARRAY[1,2,3]::public.vector'; CREATE CAST (text AS public.vector) WITH FUNCTION drift_outside.to_vector(text)",
      ],
      [
        "a publication of a role table",
        "CREATE PUBLICATION drift_publication FOR TABLE shared.vendor",
      ],
      [
        "a publication of a role schema",
        "CREATE PUBLICATION drift_publication FOR TABLES IN SCHEMA mainnet",
      ],
      [
        "an outside child of a role table that is a member of an extra extension",
        "CREATE TABLE drift_outside.child () INHERITS (shared.vendor); ALTER EXTENSION pg_stat_statements ADD TABLE drift_outside.child",
      ],
      [
        "a role table that depends on an object of a class the rules do not classify",
        "CREATE FOREIGN DATA WRAPPER drift_wrapper; CREATE SERVER drift_server FOREIGN DATA WRAPPER drift_wrapper; CREATE FOREIGN TABLE shared.drift_foreign (id integer) SERVER drift_server",
      ],
      [
        "a table of the shared schema that is an extension member",
        "CREATE TABLE shared.drift_member (id integer); ALTER EXTENSION pg_trgm ADD TABLE shared.drift_member",
      ],
      [
        "an extension installed in a role schema",
        "CREATE EXTENSION citext WITH SCHEMA shared",
      ],
      [
        "a role schema that is an extension member",
        "ALTER EXTENSION pg_stat_statements ADD SCHEMA preprod",
      ],
      [
        "a function created in pg_catalog after initdb",
        "CREATE FUNCTION pg_catalog.drift_identity(text) RETURNS text LANGUAGE sql AS 'SELECT $1'",
      ],
      [
        "a view created in information_schema after initdb",
        "CREATE VIEW information_schema.drift_view AS SELECT 1 AS x",
      ],
      ["a schema named like a role that can log in", `CREATE SCHEMA ${login}`],
      [
        "an aggregate of an extra extension in public that takes a pg_catalog name",
        "CREATE FUNCTION drift_outside.collect(text[], text) RETURNS text[] LANGUAGE sql AS 'SELECT $1'; CREATE AGGREGATE public.array_agg(text) (SFUNC = drift_outside.collect, STYPE = text[], INITCOND = '{}'); ALTER EXTENSION pg_stat_statements ADD AGGREGATE public.array_agg(text)",
      ],
      [
        "a window function of an extra extension in public that takes a pg_catalog name",
        "CREATE FUNCTION public.rank() RETURNS bigint LANGUAGE internal WINDOW AS 'window_rank'; ALTER EXTENSION pg_stat_statements ADD FUNCTION public.rank()",
      ],
      [
        "a procedure of an extra extension in public named like a required member",
        "CREATE PROCEDURE public.similarity() LANGUAGE sql AS ''; ALTER EXTENSION pg_stat_statements ADD PROCEDURE public.similarity()",
      ],
      [
        "a function of an extra extension in public that takes a pg_catalog name",
        "CREATE FUNCTION public.lower(integer) RETURNS integer LANGUAGE sql AS 'SELECT 1'; ALTER EXTENSION pg_stat_statements ADD FUNCTION public.lower(integer)",
      ],
      [
        "a view of an extra extension in public named like a role table",
        'CREATE VIEW public."Job" AS SELECT 1 AS x; ALTER EXTENSION pg_stat_statements ADD VIEW public."Job"',
      ],
      [
        "a type of an extra extension in public named like a role enum",
        `CREATE TYPE public."AgentStatus" AS ENUM ('x'); ALTER EXTENSION pg_stat_statements ADD TYPE public."AgentStatus"`,
      ],
      [
        "an operator of an extra extension in public named like a required operator",
        "CREATE OPERATOR public.<-> (LEFTARG = integer, RIGHTARG = integer, FUNCTION = int4pl); ALTER EXTENSION pg_stat_statements ADD OPERATOR public.<-> (integer, integer)",
      ],
      [
        "an extra extension in public whose operators take pg_catalog names",
        "CREATE EXTENSION citext WITH SCHEMA public",
      ],
      [
        "a cast between two built-in types that is no extension member",
        "CREATE CAST (uuid AS text) WITH INOUT AS IMPLICIT",
      ],
      [
        "a cast that is a member of an extension holding neither of its types",
        "CREATE CAST (uuid AS text) WITH INOUT AS IMPLICIT; ALTER EXTENSION pg_stat_statements ADD CAST (uuid AS text)",
      ],
      [
        "an aggregate in public that takes a pg_catalog name and is a member of an initdb extension",
        "CREATE FUNCTION public.drift_collect(text[], text) RETURNS text[] LANGUAGE sql AS 'SELECT $1'; CREATE AGGREGATE public.array_agg(text) (SFUNC = public.drift_collect, STYPE = text[], INITCOND = '{}'); ALTER EXTENSION plpgsql ADD FUNCTION public.drift_collect(text[], text); ALTER EXTENSION plpgsql ADD AGGREGATE public.array_agg(text)",
      ],
    ])(
      "refuses %s",
      async (_rule, statements) => {
        expect(await refused(statements)).toContain("boundary");
      },
      30_000,
    );

    // Nothing else sees these: the catalog rows, the symmetry check and the four
    // dumps are equal, so the rule is the only source.
    it.each<[string, string, string?]>([
      [
        "an extension member in both Network schemas alike",
        `CREATE FUNCTION mainnet.drift_member() RETURNS integer LANGUAGE sql AS 'SELECT 1';
         CREATE FUNCTION preprod.drift_member() RETURNS integer LANGUAGE sql AS 'SELECT 1';
         ALTER EXTENSION pg_trgm ADD FUNCTION mainnet.drift_member();
         ALTER EXTENSION pg_trgm ADD FUNCTION preprod.drift_member()`,
      ],
      [
        "a member of an initdb extension outside pg_catalog",
        "CREATE FUNCTION public.drift_plain() RETURNS integer LANGUAGE sql AS 'SELECT 1'; ALTER EXTENSION plpgsql ADD FUNCTION public.drift_plain()",
      ],
      [
        "an aggregate of one Network schema that is a member of an initdb extension",
        "CREATE FUNCTION mainnet.drift_collect(text[], text) RETURNS text[] LANGUAGE sql AS 'SELECT $1'; CREATE AGGREGATE mainnet.array_agg(text) (SFUNC = mainnet.drift_collect, STYPE = text[], INITCOND = '{}'); ALTER EXTENSION plpgsql ADD FUNCTION mainnet.drift_collect(text[], text); ALTER EXTENSION plpgsql ADD AGGREGATE mainnet.array_agg(text)",
      ],
      [
        "a required dictionary recreated on another template",
        "ALTER EXTENSION unaccent DROP TEXT SEARCH DICTIONARY public.unaccent; DROP TEXT SEARCH DICTIONARY public.unaccent; CREATE TEXT SEARCH DICTIONARY public.unaccent (TEMPLATE = pg_catalog.simple); ALTER EXTENSION unaccent ADD TEXT SEARCH DICTIONARY public.unaccent",
      ],
      [
        "a required dictionary with another rules file",
        "SET client_min_messages = error; ALTER TEXT SEARCH DICTIONARY public.unaccent (RULES = 'xsyn_sample')",
      ],
      [
        "a required function with another cost",
        "ALTER FUNCTION public.word_similarity(text, text) COST 1000",
      ],
      [
        "a required function that gained an argument default",
        "CREATE OR REPLACE FUNCTION public.unaccent(text DEFAULT 'x') RETURNS text LANGUAGE c STABLE STRICT PARALLEL SAFE AS '$libdir/unaccent', 'unaccent_dict'",
      ],
      [
        "a required function with another volatility",
        "ALTER FUNCTION public.similarity(text, text) VOLATILE",
      ],
      [
        "a required function with another strictness",
        "ALTER FUNCTION public.similarity(text, text) CALLED ON NULL INPUT",
      ],
      [
        "a required function with another security attribute",
        "ALTER FUNCTION public.similarity(text, text) SECURITY DEFINER",
      ],
      [
        "a required function with a configuration parameter",
        "ALTER FUNCTION public.similarity(text, text) SET work_mem = '1MB'",
      ],
      [
        "a required function replaced in another language",
        "CREATE OR REPLACE FUNCTION public.word_similarity(text, text) RETURNS real LANGUAGE sql AS 'SELECT 1::real'",
      ],
      [
        "a required function whose SQL-standard body differs",
        "CREATE OR REPLACE FUNCTION public.word_similarity(text, text) RETURNS real LANGUAGE sql RETURN 1::real",
        "CREATE OR REPLACE FUNCTION public.word_similarity(text, text) RETURNS real LANGUAGE sql RETURN 2::real",
      ],
      [
        "a required function with another access list",
        "REVOKE EXECUTE ON FUNCTION public.unaccent(text) FROM PUBLIC",
      ],
      [
        "a required operator with another owner",
        `ALTER OPERATOR public.<-> (public.vector, public.vector) OWNER TO ${owner}`,
      ],
      [
        "a required operator family without one of its entries",
        "ALTER OPERATOR FAMILY public.gist_trgm_ops USING gist DROP FUNCTION 8 (text, text)",
      ],
      [
        "a member of a class the rules have no definition for, the same on both sides",
        "CREATE TEXT SEARCH CONFIGURATION public.drift_config (COPY = pg_catalog.simple); ALTER EXTENSION unaccent ADD TEXT SEARCH CONFIGURATION public.drift_config",
        "CREATE TEXT SEARCH CONFIGURATION public.drift_config (COPY = pg_catalog.simple); ALTER EXTENSION unaccent ADD TEXT SEARCH CONFIGURATION public.drift_config",
      ],
    ])(
      "refuses %s, and no other source sees it",
      async (_rule, statements, onReference) => {
        if (!onReference) {
          expect(await refused(statements)).toEqual(["boundary"]);
          return;
        }
        await cloned(ref, onReference, async (expected) => {
          expect(await refused(statements, expected)).toEqual(["boundary"]);
        });
      },
      30_000,
    );

    it("passes a required function with the same SQL-standard body on both sides", async () => {
      const body =
        "CREATE OR REPLACE FUNCTION public.word_similarity(text, text) RETURNS real LANGUAGE sql RETURN 2::real";
      await cloned(ref, body, (expected) =>
        cloned(moved, body, async (target) => {
          expect(await check(target, expected)).toEqual({
            ok: true,
            differences: [],
          });
        }),
      );
    }, 30_000);

    it("refuses another version of a required extension by its catalog row alone", async () => {
      expect(
        await refused(
          "UPDATE pg_catalog.pg_extension SET extversion = '0.0.0' WHERE extname = 'vector'",
        ),
      ).toEqual(["catalog"]);
    }, 30_000);

    it.each<[string, string]>([
      ["an enabled event trigger", "ALTER EVENT TRIGGER drift_event ENABLE"],
      [
        "a publication for all tables",
        "CREATE PUBLICATION drift_publication FOR ALL TABLES",
      ],
    ])(
      "refuses %s",
      async (_rule, statements) => {
        expect(await refused(statements)).toEqual(["hooks"]);
      },
      30_000,
    );

    it("refuses an enabled subscription of the database", async () => {
      await cloned(moved, "", async (url) => {
        try {
          await withClient(url, async (db) => {
            await db.query(`
              CREATE SUBSCRIPTION drift_subscription
                CONNECTION 'host=127.0.0.1 port=1 dbname=none user=none password=none'
                PUBLICATION drift_publication
                WITH (connect = false, create_slot = false, enabled = false, slot_name = NONE)
            `);
            await db.query(
              "UPDATE pg_catalog.pg_subscription SET subenabled = true WHERE subname = 'drift_subscription'",
            );
          });
          const result = await check(url);
          expect(result.ok).toBe(false);
          expect(sources(result)).toEqual(["hooks"]);
        } finally {
          // A database that holds a subscription cannot be dropped.
          await withClient(url, async (db) => {
            await db.query(
              "UPDATE pg_catalog.pg_subscription SET subenabled = false WHERE subname = 'drift_subscription'",
            );
            await db.query("DROP SUBSCRIPTION IF EXISTS drift_subscription");
          });
        }
      });
    }, 30_000);

    it.each<[string, (database: string) => string]>([
      [
        "a database setting of the path",
        (database) =>
          `ALTER DATABASE ${quote(database)} SET search_path = public`,
      ],
      [
        "a database setting of another parameter",
        (database) => `ALTER DATABASE ${quote(database)} SET work_mem = '8MB'`,
      ],
      [
        "a path setting of one role in the database",
        (database) =>
          `ALTER ROLE ${login} IN DATABASE ${quote(database)} SET search_path = public`,
      ],
      [
        "another setting of one role in the database",
        (database) =>
          `ALTER ROLE ${login} IN DATABASE ${quote(database)} SET work_mem = '8MB'`,
      ],
    ])(
      "refuses %s",
      async (_rule, setting) => {
        await cloned(moved, "", async (url) => {
          await admin.query(setting(nameOf(url)));
          const result = await check(url);
          expect(result.ok).toBe(false);
          // A path setting is also a catalog row of its own.
          expect(sources(result).filter((s) => s !== "catalog")).toEqual([
            "boundary",
          ]);
        });
      },
      30_000,
    );

    // A role setting without a database, a setting of every role and a login are
    // rows of the whole cluster: every database on it reads them. These cases run
    // on a cluster of their own, so no other test file sees them.
    describe("on a cluster of its own", () => {
      let server: ReturnType<typeof spawn> | undefined;
      let closed: Promise<unknown> | undefined;
      let own: Client | undefined;
      let target: URL;
      let expected: URL;
      let pgDump: string | undefined;

      beforeAll(async () => {
        const port = await freePort();
        server = spawn(
          "bash",
          [
            join(import.meta.dirname, "__fixtures__", "postgres.sh"),
            String(port),
          ],
          { stdio: ["pipe", "pipe", "pipe"] },
        );
        closed = once(server, "close");
        let stderr = "";
        server.stderr!.on("data", (chunk) => {
          stderr += String(chunk);
        });
        const output = createInterface({ input: server.stdout! })[
          Symbol.asyncIterator
        ]();
        if (!(await output.next()).value?.startsWith("CA "))
          throw Error("Fixture unavailable.");
        server.stdin!.write("plain\n");
        if ((await output.next()).value !== "READY")
          throw Error("Fixture unavailable.");
        if (process.platform === "linux") {
          // The fixture's cluster is reachable from its own container only.
          const container = /CONTAINER ([a-z0-9-]+)\r?\n/.exec(stderr)?.[1];
          if (!container) throw Error("Missing fixture container.");
          pgDump = `docker exec ${container} pg_dump`;
        }
        const base = `postgresql://canary_user:canary_pw@127.0.0.1:${port}/`;
        own = await connect(new URL("postgres", base));
        const make = async () => {
          const name = "drift_" + randomUUID().replaceAll("-", "");
          await own!.query(`CREATE DATABASE ${quote(name)} TEMPLATE template0`);
          return new URL(name, base);
        };
        expected = await make();
        await deployReference(expected, work);
        target = await make();
        deployAll(target, join(work, "baselines"));
        await own.query(createRoles);
        await withClient(target, (db) => db.query(tolerated));
        // Before any case changes the cluster, the tolerated target passes on it.
        expect(await check(target, expected, pgDump)).toEqual({
          ok: true,
          differences: [],
        });
      }, 300_000);

      afterAll(async () => {
        try {
          await own?.end();
        } finally {
          // The fixture stops its cluster and removes it when its input ends.
          server?.stdin!.end();
          await closed;
        }
      }, 60_000);

      it.each<[string, string, string]>([
        [
          "a path setting of one role in every database",
          `ALTER ROLE ${login} SET search_path = public`,
          `ALTER ROLE ${login} RESET search_path`,
        ],
        [
          "a setting of every role in every database",
          "ALTER ROLE ALL SET lock_timeout = 0",
          "ALTER ROLE ALL RESET lock_timeout",
        ],
      ])(
        "refuses %s",
        async (_rule, set, reset) => {
          await own!.query(set);
          try {
            const result = await check(target, expected, pgDump);
            expect(result.ok).toBe(false);
            expect(sources(result)).toEqual(["boundary"]);
          } finally {
            await own!.query(reset);
          }
        },
        30_000,
      );

      it("refuses a role schema named like a role that can log in", async () => {
        await own!.query("CREATE ROLE mainnet LOGIN");
        try {
          const result = await check(target, expected, pgDump);
          expect(result.ok).toBe(false);
          expect(sources(result)).toEqual(["boundary"]);
        } finally {
          await own!.query("DROP ROLE mainnet");
        }
      }, 30_000);
    });

    it("refuses a session whose default path is not the standard one", async () => {
      const target = new Client({
        connectionString: moved.href,
        options: "-c search_path=public",
      });
      await target.connect();
      try {
        const result = await withClient(ref, (expected) =>
          checkThreeSchemaDrift(target, expected, {
            dump: { targetUrl: moved, expectedUrl: ref },
          }),
        );
        expect(result.ok).toBe(false);
        expect(sources(result)).toEqual(["boundary"]);
      } finally {
        await target.end();
      }
    }, 30_000);

    it("reports a target without any required extension as differences, not as an error", async () => {
      const result = await cloned(
        moved,
        "DROP EXTENSION vector, pg_trgm, unaccent CASCADE",
        (url) => check(url),
      );
      expect(result.ok).toBe(false);
      expect(sources(result)).toEqual(
        expect.arrayContaining(["boundary", "catalog"]),
      );
    }, 30_000);

    it.each<[string, string, string]>([
      [
        "a plain table in public",
        "CREATE TABLE public.drift_plain (id integer)",
        "catalog",
      ],
      [
        "a plain view in public",
        "CREATE VIEW public.drift_plain AS SELECT 1 AS x",
        "catalog",
      ],
      [
        "a plain function in public",
        "CREATE FUNCTION public.drift_plain() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
        "catalog",
      ],
      [
        "a plain operator in public",
        "CREATE OPERATOR public.|+| (LEFTARG = integer, RIGHTARG = integer, FUNCTION = int4pl)",
        "pg_dump",
      ],
      [
        "a view detached from an extra extension",
        "ALTER EXTENSION pg_stat_statements DROP VIEW public.pg_stat_statements_info",
        "catalog",
      ],
    ])(
      "refuses %s",
      async (_rule, statements, source) => {
        expect(await refused(statements)).toContain(source);
      },
      30_000,
    );

    // Default privileges. Only whole entries of public that pass every condition
    // are left out; what stays is compared as a catalog row.
    const granted = `ALTER DEFAULT PRIVILEGES FOR ROLE ${second} IN SCHEMA public GRANT ALL ON TABLES TO ${group}`;
    it.each<[string, string]>([
      [
        "at global scope",
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${second} GRANT ALL ON TABLES TO ${group}`,
      ],
      [
        "in a role schema",
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${second} IN SCHEMA mainnet GRANT ALL ON TABLES TO ${group}`,
      ],
      [
        "granted to PUBLIC",
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${second} IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC`,
      ],
      [
        "granted to a role that can log in",
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${second} IN SCHEMA public GRANT SELECT ON TABLES TO ${login}`,
      ],
      [
        "with one grantee that passes and one that can log in",
        `${granted}; ALTER DEFAULT PRIVILEGES FOR ROLE ${second} IN SCHEMA public GRANT SELECT ON TABLES TO ${login}`,
      ],
      [
        "whose creator has a member",
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${lead} IN SCHEMA public GRANT ALL ON TABLES TO ${group}`,
      ],
      [
        "whose creator owns a role table",
        `${granted}; ALTER TABLE mainnet."Job" OWNER TO ${second}`,
      ],
      [
        "whose creator owns a role schema",
        `${granted}; ALTER SCHEMA preprod OWNER TO ${second}`,
      ],
      [
        "whose creator owns a required extension",
        `${granted}; UPDATE pg_catalog.pg_extension SET extowner = '${second}'::regrole WHERE extname = 'vector'`,
      ],
    ])(
      "keeps a default-privilege entry %s as a catalog difference",
      async (_rule, statements) => {
        const result = await cloned(moved, statements, (url) => check(url));
        expect(result.ok).toBe(false);
        expect(
          result.differences.some(
            (d) =>
              d.source === "catalog" && d.key.includes("default privileges"),
          ),
        ).toBe(true);
      },
      30_000,
    );

    it("passes a second tolerated default-privilege creator in public", async () => {
      await cloned(moved, granted, async (url) => {
        expect(await check(url)).toEqual({ ok: true, differences: [] });
      });
    }, 30_000);

    it("reads the catalog and all four dumps from one state", async () => {
      await cloned(moved, "", async (url) => {
        // Stands in for pg_dump: commits a change on the target, then runs the real one.
        const late = join(work, "late-dump.mjs");
        await writeFile(
          late,
          `import { spawnSync } from "node:child_process";
import pg from "pg";
const args = process.argv.slice(2);
if (!args.some((arg) => arg.startsWith("--snapshot="))) process.exit(3);
if (new URL(args.at(-1)).pathname === ${JSON.stringify(url.pathname)}) {
  const db = new pg.Client({ connectionString: args.at(-1) });
  await db.connect();
  await db.query("CREATE TABLE IF NOT EXISTS shared.drift_late (id integer)");
  await db.end();
}
const [program, ...prefix] = ${JSON.stringify((process.env.PG_DUMP ?? "pg_dump").trim().split(/\s+/))};
const result = spawnSync(program, [...prefix, ...args], { stdio: "inherit" });
process.exit(result.status ?? 1);
`,
        );
        const held = await withPair(url, ref, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            dump: {
              targetUrl: url,
              expectedUrl: ref,
              pgDump: `${process.execPath} ${late}`,
            },
          }),
        );
        expect(held).toEqual({ ok: true, differences: [] });
        // The change was committed: the next read reports it.
        const next = await check(url);
        expect(next.ok).toBe(false);
        expect(sources(next)).toEqual(["catalog", "pg_dump"]);
      });
    }, 60_000);
  });
});
