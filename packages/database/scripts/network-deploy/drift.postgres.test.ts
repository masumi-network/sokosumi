import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";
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

    ref = await create();
    assert.equal(
      command(prisma, ["migrate", "deploy", "--config", "prisma.config.ts"], {
        ...process.env,
        DATABASE_URL: ref.href,
        DATABASE_URL_UNPOOLED: ref.href,
      }).status,
      0,
      "legacy history",
    );
    assert.equal(
      command("bash", ["scripts/split-network-layout.sh", ref.href]).status,
      0,
      "split reference",
    );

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

  it("T3 detects missing and extra user schemas", async () => {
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
      checkThreeSchemaDrift(target, expected),
    );
    expect(extraResult.ok).toBe(false);
    expect(extraResult.differences).toContainEqual({
      source: "schemas",
      schema: "extra_schema",
      key: "extra_schema",
      reason: "extra on target",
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
      checkThreeSchemaDrift(t, e),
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
      expect(message).not.toContain(fresh.password);
      expect(message).not.toContain(fresh.host);

      await expect(
        checkThreeSchemaDrift(target, expected, {
          dump: { targetUrl: fresh, expectedUrl: ref, pgDump: "true" },
        }),
      ).rejects.toThrow(/self-check failed/);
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

  it("T9 reports a fifth user schema independently of the caller's session settings", async () => {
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
    expect(catalogOnly.ok).toBe(false);
    expect(catalogOnly.differences).toContainEqual({
      source: "schemas",
      schema: "caller_path_schema",
      key: "caller_path_schema",
      reason: "extra on target",
    });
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
});
