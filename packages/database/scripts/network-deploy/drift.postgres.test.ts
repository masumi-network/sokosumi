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
  mainnetCatalogPath,
  objectKey,
  publicCatalog,
  quote,
  RehearsalError,
  readSplitCatalog,
} from "../network-rehearsal/catalog.js";
import { admitDestination } from "../network-rehearsal/destination.js";
import { matchesMoveMarker } from "../network-rehearsal/move.js";
import {
  OUTSIDE_SURFACE_FORMAT,
  readOutsideSurface,
  readPublicArchiveCatalog,
} from "../network-rehearsal/outside-surface.js";
import { lockSchemas } from "../network-rehearsal/placement.js";
import * as record from "../network-rehearsal/record.js";
import { placementRecord } from "../network-rehearsal/record.js";
import { packageRoot, roles } from "./artifact.js";
import { generateBaselines } from "./baseline-generator.js";
import { checkThreeSchemaDrift } from "./drift.js";
import {
  ArchiveError,
  attributePublicArchive,
  comparePublicReleaseArchives,
  parsePg17CustomArchive,
  runPublicCustomDump,
} from "./outside-archive.js";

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

    // A round trip: the reference is built from the committed baselines.
    ref = await create();
    deployAll(ref, join(packageRoot, "network-migrations"));
    // The split layout the generator reads has no ledger in its schemas.
    await withClient(ref, async (db) => {
      for (const role of roles)
        await db.query(`DROP TABLE ${quote(role)}._prisma_migrations`);
    });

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
    expect(result).toMatchObject({ ok: true, differences: [] });
    expect(result.compared.outside?.actual.format).toBe(OUTSIDE_SURFACE_FORMAT);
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
    expect(allowed).toMatchObject({ ok: true, differences: [] });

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
    expect(
      resExt.differences.some(
        (d) => d.source === "pg_dump" && d.schema === "public",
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
    expect(withoutDump).toMatchObject({ ok: true, differences: [] });

    const withDump = await withPair(replicaTarget, ref, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        dump: { targetUrl: replicaTarget, expectedUrl: ref },
      }),
    );
    expect(withDump).toMatchObject({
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
      expect(result).toMatchObject({ ok: true, differences: [] });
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
    expect(allowed).toMatchObject({ ok: true, differences: [] });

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

  it("T11 witnesses populated outside before/after continuity and detects outside, public-nonmember, and pre-move overlap mutations", async () => {
    const readerRole = `drift_out_reader_${randomUUID().slice(0, 8)}`;
    await admin.query(`CREATE ROLE ${quote(readerRole)} NOLOGIN`);
    try {
      const baseOutside = await create(fresh);
      const before = await withClient(baseOutside, async (db) => {
        await db.query(`
          CREATE SCHEMA aux_outside;
          CREATE SCHEMA aux_member_ns;
          CREATE EXTENSION hstore WITH SCHEMA public;
          ALTER EXTENSION hstore ADD SCHEMA aux_member_ns;
          COMMENT ON EXTENSION hstore IS 'reviewed extra extension';
          CREATE TYPE aux_outside.aux_kind AS ENUM ('alpha', 'beta');
          CREATE TABLE aux_outside.aux_items (
            id serial PRIMARY KEY,
            kind aux_outside.aux_kind NOT NULL DEFAULT 'alpha',
            note text NOT NULL DEFAULT 'seed',
            CONSTRAINT aux_items_note_chk CHECK (char_length(note) > 0)
          );
          CREATE TABLE aux_outside.swap_a (id int PRIMARY KEY);
          CREATE INDEX aux_items_note_idx ON aux_outside.aux_items (note);
          COMMENT ON TABLE aux_outside.aux_items IS 'outside inventory table';
          COMMENT ON COLUMN aux_outside.aux_items.note IS 'outside column note';
          ALTER TABLE aux_outside.aux_items ENABLE ROW LEVEL SECURITY;
          CREATE POLICY aux_items_pol ON aux_outside.aux_items FOR SELECT TO PUBLIC USING (true);
          CREATE RULE aux_items_noop AS ON DELETE TO aux_outside.aux_items DO NOTHING;
          CREATE STATISTICS aux_outside.aux_items_stats (dependencies) ON kind, note FROM aux_outside.aux_items;
          CREATE VIEW aux_outside.aux_items_v AS SELECT id, note FROM aux_outside.aux_items;
          CREATE FUNCTION aux_outside.aux_fn(v integer) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT v + 1 $$;
          CREATE FUNCTION aux_outside.aux_eq(integer, integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT $1 = $2 $$;
          CREATE OPERATOR aux_outside.#=# (LEFTARG = integer, RIGHTARG = integer, FUNCTION = aux_outside.aux_eq);
          CREATE TEXT SEARCH CONFIGURATION aux_outside.aux_tsc (COPY = pg_catalog.simple);
          GRANT USAGE ON SCHEMA aux_outside TO ${quote(readerRole)};
          GRANT SELECT ON aux_outside.aux_items TO ${quote(readerRole)};

          CREATE TABLE public.aux_ext_tbl (id int PRIMARY KEY, label text);
          CREATE VIEW public.aux_ext_view AS SELECT id, label FROM public.aux_ext_tbl;
          CREATE FUNCTION aux_outside.aux_ext_trg_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
          CREATE TRIGGER aux_ext_trg BEFORE INSERT ON public.aux_ext_tbl FOR EACH ROW EXECUTE FUNCTION aux_outside.aux_ext_trg_fn();
          ALTER EXTENSION hstore ADD TABLE public.aux_ext_tbl;
          ALTER EXTENSION hstore ADD VIEW public.aux_ext_view;

          ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${quote(readerRole)};
        `);
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try {
          return await readOutsideSurface(db, { layout: "split" });
        } finally {
          await db.query("ROLLBACK");
        }
      });

      const witnessInput = {
        ...before.witness,
        sections: before.sections,
      };

      // Pass control: populated outside surface passes with all sources empty and real pg_dump.
      const cleanPass = await withPair(baseOutside, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: baseOutside, expectedUrl: ref },
        }),
      );
      expect(cleanPass.ok).toBe(true);
      expect(cleanPass.differences).toEqual([]);

      // (a) Same-count drop + create in outside schema -> outside (namespaces) differs.
      const sameCountSwap = await create(baseOutside);
      await withClient(sameCountSwap, (db) =>
        db.query(
          "DROP TABLE aux_outside.swap_a; CREATE TABLE aux_outside.swap_b (id int PRIMARY KEY)",
        ),
      );
      const resSwap = await withPair(sameCountSwap, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: sameCountSwap, expectedUrl: ref },
        }),
      );
      expect(resSwap.ok).toBe(false);
      expect(resSwap.differences).toContainEqual(
        expect.objectContaining({
          source: "outside",
          schema: "outside",
          key: "namespaces",
        }),
      );

      // (b) Same-name drop + recreate (new OID) -> outside (namespaces) differs.
      const sameNameRecreate = await create(baseOutside);
      await withClient(sameNameRecreate, (db) =>
        db.query(
          "DROP TABLE aux_outside.swap_a; CREATE TABLE aux_outside.swap_a (id int PRIMARY KEY)",
        ),
      );
      const resRecreate = await withPair(sameNameRecreate, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: sameNameRecreate, expectedUrl: ref },
        }),
      );
      expect(resRecreate.ok).toBe(false);
      expect(
        resRecreate.differences.some(
          (d) => d.source === "outside" && d.key === "namespaces",
        ),
      ).toBe(true);

      // (c) Rename, replace routine body, and change grant in outside schema -> outside (namespaces) differs.
      for (const mutationSql of [
        "ALTER TABLE aux_outside.swap_a RENAME TO swap_renamed",
        "CREATE OR REPLACE FUNCTION aux_outside.aux_fn(v integer) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT v + 99 $$",
        `GRANT INSERT ON aux_outside.aux_items TO ${quote(readerRole)}`,
      ]) {
        const mutated = await create(baseOutside);
        await withClient(mutated, (db) => db.query(mutationSql));
        const res = await withPair(mutated, ref, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: witnessInput,
            dump: { targetUrl: mutated, expectedUrl: ref },
          }),
        );
        expect(res.ok).toBe(false);
        expect(
          res.differences.some(
            (d) => d.source === "outside" && d.key === "namespaces",
          ),
        ).toBe(true);
      }

      // (d) Add ordinary child inside an extension-member namespace -> outside (namespaces) differs (no member-namespace short circuit).
      const childInMemberNs = await create(baseOutside);
      await withClient(childInMemberNs, (db) =>
        db.query("CREATE TABLE aux_member_ns.ordinary_child (id int)"),
      );
      const resMemberNsChild = await withPair(childInMemberNs, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: childInMemberNs, expectedUrl: ref },
        }),
      );
      expect(resMemberNsChild.ok).toBe(false);
      expect(
        resMemberNsChild.differences.some(
          (d) => d.source === "outside" && d.key === "namespaces",
        ),
      ).toBe(true);

      // (e) Detach a public member view from extra extension -> outside (extensions) AND catalog (extra) AND pg_dump (public) refuse.
      const detachedView = await create(baseOutside);
      await withClient(detachedView, (db) =>
        db.query("ALTER EXTENSION hstore DROP VIEW public.aux_ext_view"),
      );
      const resDetached = await withPair(detachedView, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: detachedView, expectedUrl: ref },
        }),
      );
      expect(resDetached.ok).toBe(false);
      expect(resDetached.differences.map((d) => d.source)).toEqual(
        expect.arrayContaining(["outside", "catalog", "pg_dump"]),
      );

      // (f) Ordinary public table, view, function, and operator not in reference refuse on catalog and pg_dump.
      for (const ddl of [
        "CREATE TABLE public.untracked_pub_tbl (id int PRIMARY KEY)",
        "CREATE VIEW public.untracked_pub_view AS SELECT 1 AS n",
        "CREATE FUNCTION public.untracked_pub_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$",
        "CREATE FUNCTION public.pub_op_impl(int, int) RETURNS bool LANGUAGE sql IMMUTABLE AS $$ SELECT $1 = $2 $$; CREATE OPERATOR public.#?# (LEFTARG = int, RIGHTARG = int, FUNCTION = public.pub_op_impl)",
      ]) {
        const extraPub = await create(baseOutside);
        await withClient(extraPub, (db) => db.query(ddl));
        const resPub = await withPair(extraPub, ref, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: witnessInput,
            dump: { targetUrl: extraPub, expectedUrl: ref },
          }),
        );
        expect(resPub.ok).toBe(false);
        expect(
          resPub.differences.some(
            (d) => d.source === "catalog" && d.schema === "public",
          ),
        ).toBe(true);
        expect(
          resPub.differences.some(
            (d) => d.source === "pg_dump" && d.schema === "public",
          ),
        ).toBe(true);
      }

      // (g) Legacy application root hidden by extension membership at pre-move capture refuses with RehearsalError.
      const preMoveOverlap = await create();
      await withClient(preMoveOverlap, async (db) => {
        await db.query(`
          CREATE EXTENSION pg_trgm WITH SCHEMA public;
          CREATE EXTENSION unaccent WITH SCHEMA public;
          CREATE EXTENSION vector WITH SCHEMA public;
          CREATE EXTENSION hstore WITH SCHEMA public;
          CREATE TABLE public."Job" (id text PRIMARY KEY);
          ALTER EXTENSION hstore ADD TABLE public."Job";
        `);
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try {
          await expect(
            readOutsideSurface(db, { layout: "pre-move" }),
          ).rejects.toThrow(/attached to extension "hstore"/);
        } finally {
          await db.query("ROLLBACK");
        }
      });
    } finally {
      for (const name of owned.splice(2).toReversed()) {
        await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
      }
      await admin.query(`DROP ROLE IF EXISTS ${quote(readerRole)}`);
    }
  }, 120_000);

  it("T12 refuses boundary crossings, role-schema extension members/installations, global casts, enabled event triggers, and enabled subscriptions", async () => {
    const foreignOwner = `drift_foreign_owner_${randomUUID().slice(0, 8)}`;
    await admin.query(`CREATE ROLE ${quote(foreignOwner)} NOLOGIN`);
    try {
      const baseBoundary = await create(fresh);
      const before = await withClient(baseBoundary, async (db) => {
        await db.query(`
          CREATE SCHEMA aux_bound AUTHORIZATION ${quote(foreignOwner)};
          CREATE EXTENSION hstore WITH SCHEMA public;
          CREATE TABLE aux_bound.existing_tbl (LIKE shared.sync_metadata);
          ALTER TABLE aux_bound.existing_tbl OWNER TO ${quote(foreignOwner)};
          CREATE TABLE aux_bound.parent_stub (id text);
          CREATE TABLE aux_bound.fk_target (id uuid PRIMARY KEY);
          CREATE FUNCTION aux_bound.evt_noop() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
          CREATE EVENT TRIGGER drift_bound_evt ON ddl_command_end EXECUTE FUNCTION aux_bound.evt_noop();
          ALTER EVENT TRIGGER drift_bound_evt DISABLE;
        `);
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try {
          return await readOutsideSurface(db, { layout: "split" });
        } finally {
          await db.query("ROLLBACK");
        }
      });
      const witnessInput = { ...before.witness, sections: before.sections };

      // (a) Foreign-owned inherited child (new child AND existing child via ALTER TABLE INHERIT) + reverse inheritance.
      for (const inheritSql of [
        `CREATE TABLE aux_bound.new_child () INHERITS (mainnet."Job"); ALTER TABLE aux_bound.new_child OWNER TO ${quote(foreignOwner)}`,
        "ALTER TABLE aux_bound.existing_tbl INHERIT shared.sync_metadata",
        "CREATE TABLE shared.rev_child (id text) INHERITS (aux_bound.parent_stub)",
      ]) {
        const dbUrl = await create(baseBoundary);
        await withClient(dbUrl, (db) => db.query(inheritSql));
        const res = await withPair(dbUrl, ref, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: witnessInput,
            dump: { targetUrl: dbUrl, expectedUrl: ref },
          }),
        );
        expect(res.ok).toBe(false);
        expect(res.differences.some((d) => d.source === "boundary")).toBe(true);
      }

      // (b) Partition crossing, FK crossing (both directions), and dependent outside view via pg_rewrite (even while role-schema dumps still match!).
      const outsideViewDb = await create(baseBoundary);
      await withClient(outsideViewDb, (db) =>
        db.query(
          "CREATE VIEW aux_bound.z_view_on_vendor AS SELECT id, slug FROM shared.vendor",
        ),
      );
      const resView = await withPair(outsideViewDb, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: outsideViewDb, expectedUrl: ref },
        }),
      );
      expect(resView.ok).toBe(false);
      expect(resView.differences.map((d) => d.source)).toEqual(
        expect.arrayContaining(["boundary", "outside"]),
      );

      for (const crossSql of [
        "CREATE TABLE aux_bound.fk_from_outside (vendor_id uuid REFERENCES shared.vendor(id))",
        "ALTER TABLE shared.vendor ADD CONSTRAINT vendor_outside_fk FOREIGN KEY (id) REFERENCES aux_bound.fk_target(id) NOT VALID",
        "CREATE TABLE aux_bound.part_root (id text) PARTITION BY LIST (id); CREATE TABLE shared.part_leaf PARTITION OF aux_bound.part_root FOR VALUES IN ('a')",
      ]) {
        const dbUrl = await create(baseBoundary);
        await withClient(dbUrl, (db) => db.query(crossSql));
        const res = await withPair(dbUrl, ref, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: witnessInput,
            dump: { targetUrl: dbUrl, expectedUrl: ref },
          }),
        );
        expect(res.ok).toBe(false);
        expect(res.differences.some((d) => d.source === "boundary")).toBe(true);
      }

      // (c) Pre-existing crossing edge already present at pre-move capture refuses immediately.
      const preMoveCross = await create();
      await withClient(preMoveCross, async (db) => {
        await db.query(`
          CREATE EXTENSION pg_trgm WITH SCHEMA public;
          CREATE EXTENSION unaccent WITH SCHEMA public;
          CREATE EXTENSION vector WITH SCHEMA public;
          CREATE SCHEMA pre_cross;
          CREATE TABLE public."Job" (id text PRIMARY KEY);
          CREATE VIEW pre_cross.job_spy AS SELECT id FROM public."Job";
        `);
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try {
          await expect(
            readOutsideSurface(db, { layout: "pre-move" }),
          ).rejects.toThrow(/Crossing edge/);
        } finally {
          await db.query("ROLLBACK");
        }
      });

      // (d) Symmetric extension member function in role schemas (where all four schema dumps and catalog.ts agree!) + table/sequence + role extension.
      const symExtFnDb = await create(baseBoundary);
      await withClient(symExtFnDb, (db) =>
        db.query(`
          CREATE FUNCTION mainnet.hidden_ext_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
          CREATE FUNCTION preprod.hidden_ext_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
          ALTER EXTENSION hstore ADD FUNCTION mainnet.hidden_ext_fn();
          ALTER EXTENSION hstore ADD FUNCTION preprod.hidden_ext_fn();
        `),
      );
      const resSymFn = await withPair(symExtFnDb, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: symExtFnDb, expectedUrl: ref },
        }),
      );
      expect(resSymFn.ok).toBe(false);
      expect(
        resSymFn.differences.filter((d) => d.source === "pg_dump"),
      ).toEqual([]);
      expect(resSymFn.differences.map((d) => d.source)).toEqual(
        expect.arrayContaining(["boundary", "outside"]),
      );

      for (const roleMemberSql of [
        `CREATE TABLE shared.hidden_ext_tbl (id int);
         ALTER EXTENSION hstore ADD TABLE shared.hidden_ext_tbl;`,
        `CREATE SEQUENCE shared.hidden_ext_seq;
         ALTER EXTENSION hstore ADD SEQUENCE shared.hidden_ext_seq;`,
        "CREATE EXTENSION citext WITH SCHEMA shared",
      ]) {
        const dbUrl = await create(baseBoundary);
        await withClient(dbUrl, (db) => db.query(roleMemberSql));
        const res = await withPair(dbUrl, ref, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: witnessInput,
            dump: { targetUrl: dbUrl, expectedUrl: ref },
          }),
        );
        expect(res.ok).toBe(false);
        expect(res.differences.some((d) => d.source === "boundary")).toBe(true);
      }

      // (e) Global cast added after capture -> outside (database_wide) refuses even when four schema dumps agree.
      const castDb = await create(baseBoundary);
      await withClient(castDb, (db) =>
        db.query(`
          CREATE DOMAIN aux_bound.aux_num AS integer;
          CREATE FUNCTION aux_bound.num_to_bool(aux_bound.aux_num) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT ($1::integer) <> 0 $$;
          CREATE CAST (aux_bound.aux_num AS boolean) WITH FUNCTION aux_bound.num_to_bool(aux_bound.aux_num);
        `),
      );
      const resCast = await withPair(castDb, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: castDb, expectedUrl: ref },
        }),
      );
      expect(resCast.ok).toBe(false);
      expect(
        resCast.differences.some(
          (d) => d.source === "outside" && d.key === "database_wide",
        ),
      ).toBe(true);

      // (f) Enable a previously disabled event hook -> hooks AND outside refuse while all four dumps match.
      const enabledEvtDb = await create(baseBoundary);
      await withClient(enabledEvtDb, (db) =>
        db.query("ALTER EVENT TRIGGER drift_bound_evt ENABLE"),
      );
      const resEvt = await withPair(enabledEvtDb, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: enabledEvtDb, expectedUrl: ref },
        }),
      );
      expect(resEvt.ok).toBe(false);
      expect(resEvt.differences.some((d) => d.source === "pg_dump")).toBe(
        false,
      );
      expect(resEvt.differences).toContainEqual(
        expect.objectContaining({
          source: "hooks",
          key: "event_trigger:drift_bound_evt",
        }),
      );

      // (g) Enabled pg_subscription row refuses with zero other sessions connected to the database.
      const subDb = await create(baseBoundary);
      const subName = `drift_sub_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      try {
        await withClient(subDb, async (db) => {
          await db.query(`
            CREATE SUBSCRIPTION ${quote(subName)}
              CONNECTION 'host=127.0.0.1 port=1 dbname=none user=none password=none'
              PUBLICATION p
              WITH (connect = false, create_slot = false, enabled = false, slot_name = NONE)
          `);
          await db.query(
            "UPDATE pg_catalog.pg_subscription SET subenabled = true WHERE subname = $1",
            [subName],
          );
        });
        const resSub = await withPair(subDb, ref, async (t, e) => {
          const { rows } = await t.query<{ count: number }>(
            `SELECT count(*)::int AS count
             FROM pg_catalog.pg_stat_activity
             WHERE datname = pg_catalog.current_database()
               AND pid <> pg_catalog.pg_backend_pid()
               AND backend_type = 'client backend'`,
          );
          expect(rows[0].count).toBe(0);
          return checkThreeSchemaDrift(t, e, {
            outside: witnessInput,
            dump: { targetUrl: subDb, expectedUrl: ref },
          });
        });
        expect(resSub.ok).toBe(false);
        expect(resSub.differences).toContainEqual(
          expect.objectContaining({
            source: "hooks",
            key: `subscription:${subName}`,
          }),
        );
      } finally {
        await withClient(subDb, async (db) => {
          await db.query(
            "UPDATE pg_catalog.pg_subscription SET subenabled = false WHERE subname = $1",
            [subName],
          );
          await db.query(`DROP SUBSCRIPTION IF EXISTS ${quote(subName)}`);
        });
      }
    } finally {
      for (const name of owned.splice(2).toReversed()) {
        await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
      }
      await admin.query(`DROP ROLE IF EXISTS ${quote(foreignOwner)}`);
    }
  }, 120_000);

  it("T13 verifies required extensions, custom-archive TOC attribution, dangling-dep ACLs, version/probe checks, and full-archive SCHEMA public entries", async () => {
    const aclRole = `drift_ext_acl_${randomUUID().slice(0, 8)}`;
    const altOwner = `drift_ext_owner_${randomUUID().slice(0, 8)}`;
    await admin.query(
      `CREATE ROLE ${quote(aclRole)} NOLOGIN; CREATE ROLE ${quote(altOwner)} SUPERUSER NOLOGIN`,
    );
    try {
      // (a) Different DATABASE names (tableoid 1262) are ignored in custom-archive comparison.
      const dbA = await create(fresh);
      const snapPair = await withPair(dbA, ref, async (t, e) => {
        await t.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await e.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try {
          const sT = (
            await t.query<{ s: string }>(
              "SELECT pg_catalog.pg_export_snapshot() AS s",
            )
          ).rows[0].s;
          const sE = (
            await e.query<{ s: string }>(
              "SELECT pg_catalog.pg_export_snapshot() AS s",
            )
          ).rows[0].s;
          const catT = await readPublicArchiveCatalog(t);
          const catE = await readPublicArchiveCatalog(e);
          const dumpT = runPublicCustomDump({
            cmd: [process.env.PG_DUMP ?? "pg_dump"],
            urlHref: dbA.href,
            major: 17,
            allowPlacementRecord: false,
            snapshot: sT,
            side: "target",
          });
          const dumpE = runPublicCustomDump({
            cmd: [process.env.PG_DUMP ?? "pg_dump"],
            urlHref: ref.href,
            major: 17,
            allowPlacementRecord: false,
            snapshot: sE,
            side: "expected",
          });
          return { catT, catE, dumpT, dumpE };
        } finally {
          await t.query("ROLLBACK");
          await e.query("ROLLBACK");
        }
      });
      const parsedT = parsePg17CustomArchive(snapPair.dumpT, "target");
      const parsedE = parsePg17CustomArchive(snapPair.dumpE, "expected");
      const dbTagT = parsedT.entries.find((x) => x.tableoid === "1262")?.tag;
      const dbTagE = parsedE.entries.find((x) => x.tableoid === "1262")?.tag;
      expect(dbTagT).toBeTruthy();
      expect(dbTagT).not.toBe(dbTagE);
      expect(
        comparePublicReleaseArchives({
          targetDump: snapPair.dumpT,
          expectedDump: snapPair.dumpE,
          targetCatalog: snapPair.catT,
          expectedCatalog: snapPair.catE,
          allowVerifiedOutside: false,
        }),
      ).toEqual({ equal: true, reason: null });

      // (b) Remove required extension while extra extension exists (so --extension=* still matches), relocate, alter owner/comment.
      const missingReqWithExtra = await create(fresh);
      await withClient(missingReqWithExtra, (db) =>
        db.query(
          "CREATE EXTENSION hstore WITH SCHEMA public; DROP EXTENSION unaccent CASCADE",
        ),
      );
      const resMissingReq = await withPair(missingReqWithExtra, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          dump: { targetUrl: missingReqWithExtra, expectedUrl: ref },
        }),
      );
      expect(resMissingReq.ok).toBe(false);
      expect(resMissingReq.differences.map((d) => d.source)).toEqual(
        expect.arrayContaining(["catalog", "boundary", "pg_dump"]),
      );

      for (const extMutSql of [
        "CREATE SCHEMA ext_reloc; ALTER EXTENSION unaccent SET SCHEMA ext_reloc",
        `UPDATE pg_catalog.pg_extension SET extowner = '${altOwner}'::pg_catalog.regrole WHERE extname = 'unaccent'`,
        "COMMENT ON EXTENSION vector IS 'unexpected comment'",
      ]) {
        const dbUrl = await create(fresh);
        await withClient(dbUrl, (db) => db.query(extMutSql));
        const res = await withPair(dbUrl, ref, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            dump: { targetUrl: dbUrl, expectedUrl: ref },
          }),
        );
        expect(res.ok).toBe(false);
        expect(res.differences.some((d) => d.source === "catalog")).toBe(true);
      }

      // (c) Version-only change on required extension: catalog refuses even when pg_dump bytes remain identical.
      const verOnlyDb = await create(fresh);
      await withClient(verOnlyDb, (db) =>
        db.query(
          "UPDATE pg_catalog.pg_extension SET extversion = '0.0.0-drift' WHERE extname = 'vector'",
        ),
      );
      const resVerOnly = await withPair(verOnlyDb, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          dump: { targetUrl: verOnlyDb, expectedUrl: ref },
        }),
      );
      expect(resVerOnly.ok).toBe(false);
      expect(resVerOnly.differences.some((d) => d.source === "pg_dump")).toBe(
        false,
      );
      expect(
        resVerOnly.differences.some(
          (d) =>
            d.source === "catalog" &&
            d.key.includes("required extension metadata") &&
            d.key.includes("vector"),
        ),
      ).toBe(true);

      // (d) Overloaded routine ACL & relation/column ACL on required extension member (cat=(0,0) dangling deps): both catalog and pg_dump refuse.
      const overloadedAclDb = await create(fresh);
      await withClient(overloadedAclDb, (db) =>
        db.query(
          `GRANT EXECUTE ON FUNCTION public.unaccent(text) TO ${quote(aclRole)}`,
        ),
      );
      const resOverloadAcl = await withPair(overloadedAclDb, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          dump: { targetUrl: overloadedAclDb, expectedUrl: ref },
        }),
      );
      expect(resOverloadAcl.ok).toBe(false);
      expect(resOverloadAcl.differences.map((d) => d.source)).toEqual(
        expect.arrayContaining(["catalog", "pg_dump"]),
      );

      // (e) Remove pg_trgm word_similarity / <% and probe broken vector typmod / cosine operator.
      const dropTrgmMemberDb = await create(fresh);
      await withClient(dropTrgmMemberDb, (db) =>
        db.query(
          "ALTER EXTENSION pg_trgm DROP FUNCTION public.word_similarity(text, text); DROP FUNCTION public.word_similarity(text, text) CASCADE",
        ),
      );
      const resDropTrgm = await withPair(dropTrgmMemberDb, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          dump: { targetUrl: dropTrgmMemberDb, expectedUrl: ref },
        }),
      );
      expect(resDropTrgm.ok).toBe(false);
      expect(
        resDropTrgm.differences.some(
          (d) =>
            d.source === "boundary" &&
            (d.key.includes("word_similarity") ||
              d.key.includes("synthetic_probe")),
        ),
      ).toBe(true);

      const brokenCosineDb = await create(fresh);
      await withClient(brokenCosineDb, (db) =>
        db.query(`
          CREATE FUNCTION public.bad_cosine(public.vector, public.vector) RETURNS double precision LANGUAGE sql IMMUTABLE AS $$ SELECT 0.5::float8 $$;
          UPDATE pg_catalog.pg_operator
          SET oprcode = 'public.bad_cosine(public.vector, public.vector)'::pg_catalog.regprocedure
          WHERE oprname = '<=>' AND oprnamespace = 'public'::pg_catalog.regnamespace
            AND oprleft = 'public.vector'::pg_catalog.regtype;
        `),
      );
      const resBrokenCosine = await withPair(brokenCosineDb, ref, (t, e) =>
        checkThreeSchemaDrift(t, e),
      );
      expect(resBrokenCosine.ok).toBe(false);
      expect(
        resBrokenCosine.differences.some(
          (d) =>
            d.source === "boundary" &&
            d.key === "synthetic_probe:required_extensions",
        ),
      ).toBe(true);

      const brokenTypmodDb = await create(fresh);
      await withClient(brokenTypmodDb, (db) =>
        db.query(
          "UPDATE pg_catalog.pg_type SET typmodin = 0 WHERE typname = 'vector' AND typnamespace = 'public'::pg_catalog.regnamespace",
        ),
      );
      const resBrokenTypmod = await withPair(brokenTypmodDb, ref, (t, e) =>
        checkThreeSchemaDrift(t, e),
      );
      expect(resBrokenTypmod.ok).toBe(false);
      expect(
        resBrokenTypmod.differences.some(
          (d) =>
            d.source === "boundary" &&
            (d.key === "synthetic_probe:vector_typmod" ||
              d.key === "login_resolution:public.vector"),
        ),
      ).toBe(true);

      // (f) Extra extension comments, member ACLs (including relation + column ACL), and extconfig metadata in outside digest.
      const extraMetaBase = await create(fresh);
      const beforeExtraMeta = await withClient(extraMetaBase, async (db) => {
        await db.query(`
          CREATE EXTENSION hstore WITH SCHEMA public;
          CREATE TABLE public.hstore_cfg (k text PRIMARY KEY, v text);
          ALTER EXTENSION hstore ADD TABLE public.hstore_cfg;
          UPDATE pg_catalog.pg_extension
          SET extconfig = ARRAY['public.hstore_cfg'::pg_catalog.regclass::pg_catalog.oid],
              extcondition = ARRAY['WHERE k <> ''''']
          WHERE extname = 'hstore';
        `);
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try {
          return await readOutsideSurface(db, { layout: "split" });
        } finally {
          await db.query("ROLLBACK");
        }
      });
      const extraMetaWitness = {
        ...beforeExtraMeta.witness,
        sections: beforeExtraMeta.sections,
      };
      const passExtraMeta = await withPair(extraMetaBase, ref, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: extraMetaWitness,
          dump: { targetUrl: extraMetaBase, expectedUrl: ref },
        }),
      );
      expect(passExtraMeta.ok).toBe(true);

      for (const metaMut of [
        "COMMENT ON EXTENSION hstore IS 'changed extra ext comment'",
        "COMMENT ON TABLE public.hstore_cfg IS 'changed member comment'",
        `GRANT SELECT ON TABLE public.hstore_cfg TO ${quote(aclRole)}; GRANT SELECT (v) ON TABLE public.hstore_cfg TO ${quote(aclRole)}`,
        "UPDATE pg_catalog.pg_extension SET extcondition = ARRAY[''] WHERE extname = 'hstore'",
      ]) {
        const dbUrl = await create(extraMetaBase);
        await withClient(dbUrl, (db) => db.query(metaMut));
        const res = await withPair(dbUrl, ref, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: extraMetaWitness,
            dump: { targetUrl: dbUrl, expectedUrl: ref },
          }),
        );
        expect(res.ok).toBe(false);
        expect(
          res.differences.some(
            (d) => d.source === "outside" && d.key === "extensions",
          ),
        ).toBe(true);
      }

      // (g) Full-archive (no --schema=public) SCHEMA public ACL/COMMENT dangling resolution + 0 / >1 / duplicate refusals.
      const fullArchDb = await create(fresh);
      await withClient(fullArchDb, (db) =>
        db.query(`
          COMMENT ON SCHEMA public IS 'full archive schema comment';
          GRANT USAGE ON SCHEMA public TO ${quote(aclRole)};
        `),
      );
      await withClient(fullArchDb, async (db) => {
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try {
          const snap = (
            await db.query<{ s: string }>(
              "SELECT pg_catalog.pg_export_snapshot() AS s",
            )
          ).rows[0].s;
          const cat = await readPublicArchiveCatalog(db);
          const fullDump = command(process.env.PG_DUMP ?? "pg_dump", [
            "-Fc",
            "--schema-only",
            `--snapshot=${snap}`,
            fullArchDb.href,
          ]);
          expect(fullDump.status).toBe(0);
          const parsedFull = parsePg17CustomArchive(fullDump.stdout, "target");
          expect(
            parsedFull.entries.some(
              (e) =>
                e.tableoid === "0" &&
                e.oid === "0" &&
                e.tag === "SCHEMA public" &&
                e.desc === "COMMENT",
            ),
          ).toBe(true);
          expect(
            parsedFull.entries.some(
              (e) =>
                e.tableoid === "0" &&
                e.oid === "0" &&
                e.tag === "SCHEMA public" &&
                e.desc === "ACL",
            ),
          ).toBe(true);

          const attributed = attributePublicArchive(parsedFull, cat, {
            allowVerifiedOutside: true,
            side: "target",
          });
          expect(
            attributed.retained.some(
              (r) => r.subjectKey === "SCHEMA:public" && r.desc === "COMMENT",
            ),
          ).toBe(true);
          expect(
            attributed.retained.some(
              (r) => r.subjectKey === "SCHEMA:public" && r.desc === "ACL",
            ),
          ).toBe(true);

          // 0 matches -> ArchiveError
          const zeroMatchArchive = {
            ...parsedFull,
            entries: [
              ...parsedFull.entries,
              {
                ...parsedFull.entries[0],
                dumpId: 999_991,
                tableoid: "0",
                oid: "0",
                tag: "FUNCTION nonexistent_dangling_fn(integer)",
                desc: "ACL",
                namespace: "public",
                deps: ["888888"],
              },
            ],
          };
          expect(() =>
            attributePublicArchive(zeroMatchArchive, cat, {
              allowVerifiedOutside: true,
              side: "target",
            }),
          ).toThrow(ArchiveError);

          // >1 matches -> ArchiveError
          const ambigCatalog = {
            ...cat,
            danglingCandidates: [
              ...cat.danglingCandidates,
              {
                namespace: "",
                desc: "ACL" as const,
                tag: "SCHEMA public",
                logicalKey: "SCHEMA:public:dup",
                partition: "release" as const,
              },
            ],
          };
          expect(() =>
            attributePublicArchive(parsedFull, ambigCatalog, {
              allowVerifiedOutside: true,
              side: "target",
            }),
          ).toThrow(/Ambiguous dangling TOC attachment/);

          // Duplicate dangling claim -> ArchiveError
          const schemaAclEntry = parsedFull.entries.find(
            (e) =>
              e.tableoid === "0" &&
              e.oid === "0" &&
              e.tag === "SCHEMA public" &&
              e.desc === "ACL",
          )!;
          const dupClaimArchive = {
            ...parsedFull,
            entries: [
              ...parsedFull.entries,
              { ...schemaAclEntry, dumpId: 999_992 },
            ],
          };
          expect(() =>
            attributePublicArchive(dupClaimArchive, cat, {
              allowVerifiedOutside: true,
              side: "target",
            }),
          ).toThrow(/Duplicate dangling TOC attribution/);
        } finally {
          await db.query("ROLLBACK");
        }
      });
    } finally {
      for (const name of owned.splice(2).toReversed()) {
        await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
      }
      await admin.query(`DROP ROLE IF EXISTS ${quote(aclRole)}`);
      await admin.query(`DROP ROLE IF EXISTS ${quote(altOwner)}`);
    }
  }, 120_000);

  it("T14 witnesses default-privilege scopes, recursive non-superuser group access, and multi-login resolution shadowing", async () => {
    const suffix = randomUUID().slice(0, 8);
    const grpRoot = `drift_grp_root_${suffix}`;
    const grpMid = `drift_grp_mid_${suffix}`;
    const grpNoInh = `drift_grp_noinh_${suffix}`;
    const appLogin = `drift_app_login_${suffix}`;
    const secondLogin = `drift_second_login_${suffix}`;
    const creatorRole = `drift_creator_${suffix}`;

    await admin.query(`
      CREATE ROLE ${quote(grpRoot)} NOLOGIN;
      CREATE ROLE ${quote(grpMid)} NOLOGIN INHERIT;
      CREATE ROLE ${quote(grpNoInh)} NOLOGIN NOINHERIT;
      CREATE ROLE ${quote(appLogin)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
      CREATE ROLE ${quote(secondLogin)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
      CREATE ROLE ${quote(creatorRole)} NOLOGIN;
      GRANT ${quote(grpRoot)} TO ${quote(grpMid)} WITH INHERIT TRUE, SET TRUE;
      GRANT ${quote(grpMid)} TO ${quote(appLogin)} WITH INHERIT TRUE, SET TRUE;
      GRANT ${quote(grpNoInh)} TO ${quote(appLogin)} WITH INHERIT FALSE, SET TRUE, ADMIN TRUE;
    `);

    try {
      const accessRef = await create(ref);
      await withClient(accessRef, (db) =>
        db.query(`
          GRANT USAGE ON SCHEMA shared, mainnet, preprod TO ${quote(grpRoot)};
          GRANT SELECT ON ALL TABLES IN SCHEMA shared, mainnet, preprod TO ${quote(grpRoot)};
        `),
      );
      const accessBase = await create(fresh);
      const before = await withClient(accessBase, async (db) => {
        await db.query(`
          CREATE SCHEMA aux_acc;
          GRANT USAGE ON SCHEMA shared, mainnet, preprod TO ${quote(grpRoot)};
          GRANT SELECT ON ALL TABLES IN SCHEMA shared, mainnet, preprod TO ${quote(grpRoot)};
          ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${quote(grpRoot)} WITH GRANT OPTION;
          ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${quote(grpNoInh)};
          ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
          ALTER DEFAULT PRIVILEGES FOR ROLE ${quote(creatorRole)} IN SCHEMA aux_acc GRANT SELECT ON TABLES TO ${quote(grpRoot)};
          UPDATE pg_catalog.pg_default_acl
          SET defaclacl = '{}'::pg_catalog.aclitem[]
          WHERE defaclnamespace = 'aux_acc'::pg_catalog.regnamespace;
        `);

        // Validate effective access as non-superuser through recursive INHERIT membership.
        const { rows } = await db.query<{
          isSuper: boolean;
          canReadVendor: boolean;
          canUseVector: boolean;
          canExecUnaccent: boolean;
        }>(
          `SELECT
             (SELECT rolsuper FROM pg_catalog.pg_roles WHERE oid = $1::pg_catalog.regrole) AS "isSuper",
             pg_catalog.has_table_privilege($1::pg_catalog.regrole, 'shared.vendor'::pg_catalog.regclass, 'SELECT') AS "canReadVendor",
             pg_catalog.has_type_privilege($1::pg_catalog.regrole, 'public.vector'::pg_catalog.regtype, 'USAGE') AS "canUseVector",
             pg_catalog.has_function_privilege($1::pg_catalog.regrole, 'public.unaccent(text)'::pg_catalog.regprocedure, 'EXECUTE') AS "canExecUnaccent"`,
          [appLogin],
        );
        expect(rows[0]).toEqual({
          isSuper: false,
          canReadVendor: true,
          canUseVector: true,
          canExecUnaccent: true,
        });

        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try {
          return await readOutsideSurface(db, { layout: "split" });
        } finally {
          await db.query("ROLLBACK");
        }
      });

      const witnessInput = { ...before.witness, sections: before.sections };

      // Empty {} pg_default_acl tuple (in aux_acc) was captured alongside PUBLIC, WITH GRANT OPTION, and mixed recipients in public.
      expect(
        before.projection.defaultAclItems.some(
          (i) => i.schema === "aux_acc" && i.empty === true,
        ),
      ).toBe(true);
      expect(
        before.projection.defaultAclItems.some(
          (i) =>
            i.schema === "public" &&
            i.grantee === `role:${grpRoot}` &&
            i.grantable === true,
        ),
      ).toBe(true);
      expect(
        before.projection.defaultAclItems.some(
          (i) => i.schema === "public" && i.grantee === "PUBLIC",
        ),
      ).toBe(true);

      // Unchanged pre-existing public/outside default privileges & recursive roles pass with real pg_dump.
      const passAccess = await withPair(accessBase, accessRef, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: accessBase, expectedUrl: accessRef },
        }),
      );
      expect(passAccess.ok).toBe(true);
      expect(passAccess.differences).toEqual([]);

      // (a) Individual grant mutation, grant-option change, or empty-vs-absent pg_default_acl deletion -> outside (access) differs.
      for (const aclMut of [
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE GRANT OPTION FOR SELECT ON TABLES FROM ${quote(grpRoot)}`,
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM ${quote(grpNoInh)}`,
        "DELETE FROM pg_catalog.pg_default_acl WHERE defaclnamespace = 'aux_acc'::pg_catalog.regnamespace",
      ]) {
        const dbUrl = await create(accessBase);
        await withClient(dbUrl, (db) => db.query(aclMut));
        const res = await withPair(dbUrl, accessRef, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: witnessInput,
            dump: { targetUrl: dbUrl, expectedUrl: accessRef },
          }),
        );
        expect(res.ok).toBe(false);
        expect(
          res.differences.some(
            (d) => d.source === "outside" && d.key === "access",
          ),
        ).toBe(true);
      }

      // (b) Changed recursive group membership after capture -> outside (access) differs.
      await admin.query(
        `GRANT ${quote(grpNoInh)} TO ${quote(appLogin)} WITH INHERIT TRUE`,
      );
      try {
        const resMemberMut = await withPair(accessBase, accessRef, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: witnessInput,
            dump: { targetUrl: accessBase, expectedUrl: accessRef },
          }),
        );
        expect(resMemberMut.ok).toBe(false);
        expect(
          resMemberMut.differences.some(
            (d) => d.source === "outside" && d.key === "access",
          ),
        ).toBe(true);
      } finally {
        await admin.query(`REVOKE ${quote(grpNoInh)} FROM ${quote(appLogin)}`);
        await admin.query(
          `GRANT ${quote(grpNoInh)} TO ${quote(appLogin)} WITH INHERIT FALSE, SET TRUE, ADMIN TRUE`,
        );
      }

      // (c) Pre-existing global (defaclnamespace = 0) or role-schema (shared) default privilege is NOT projected away from reference comparison!
      for (const [scopeLabel, unexpectedAclSql, expectedSchema] of [
        [
          "global",
          `ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO ${quote(grpRoot)}`,
          "public",
        ],
        [
          "role",
          `ALTER DEFAULT PRIVILEGES IN SCHEMA shared GRANT SELECT ON TABLES TO ${quote(grpRoot)}`,
          "shared",
        ],
      ] as const) {
        const dbUrl = await create(fresh);
        const pre = await withClient(dbUrl, async (db) => {
          await db.query(unexpectedAclSql);
          await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
          try {
            return await readOutsideSurface(db, { layout: "split" });
          } finally {
            await db.query("ROLLBACK");
          }
        });
        const res = await withPair(dbUrl, ref, (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: { ...pre.witness, sections: pre.sections },
            dump: { targetUrl: dbUrl, expectedUrl: ref },
          }),
        );
        expect(res.ok, scopeLabel).toBe(false);
        expect(
          res.differences.some(
            (d) =>
              d.source === "catalog" &&
              d.schema === expectedSchema &&
              d.key.includes("default privileges"),
          ),
          scopeLabel,
        ).toBe(true);
      }

      // (d) Separate login role with its own "$user"-named outside schema ahead of public refuses even while checking login resolves public cleanly.
      const shadowDb = await create(accessBase);
      await withClient(shadowDb, (db) =>
        db.query(
          `CREATE SCHEMA ${quote(secondLogin)} AUTHORIZATION ${quote(secondLogin)}`,
        ),
      );
      const resShadow = await withPair(shadowDb, accessRef, (t, e) =>
        checkThreeSchemaDrift(t, e, {
          outside: witnessInput,
          dump: { targetUrl: shadowDb, expectedUrl: accessRef },
        }),
      );
      expect(resShadow.ok).toBe(false);
      expect(resShadow.differences).toContainEqual(
        expect.objectContaining({
          source: "boundary",
          schema: secondLogin,
          key: `login_shadow:$user:${secondLogin}`,
        }),
      );

      // (e) Separate login role with explicit search_path shadowing a required public function refuses without SET ROLE.
      const explicitShadowDb = await create(accessBase);
      await withClient(explicitShadowDb, (db) =>
        db.query(`
          CREATE SCHEMA aux_shadow_fn;
          GRANT USAGE ON SCHEMA aux_shadow_fn TO ${quote(secondLogin)};
          CREATE FUNCTION aux_shadow_fn.unaccent(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT $1 $$;
          GRANT EXECUTE ON FUNCTION aux_shadow_fn.unaccent(text) TO ${quote(secondLogin)};
          ALTER ROLE ${quote(secondLogin)} IN DATABASE ${quote(explicitShadowDb.pathname.slice(1))} SET search_path = aux_shadow_fn, public;
        `),
      );
      const resExplicitShadow = await withPair(
        explicitShadowDb,
        accessRef,
        (t, e) =>
          checkThreeSchemaDrift(t, e, {
            outside: witnessInput,
          }),
      );
      expect(resExplicitShadow.ok).toBe(false);
      expect(resExplicitShadow.differences).toContainEqual(
        expect.objectContaining({
          source: "boundary",
          schema: "public",
          key: "login_resolution:public.unaccent(text)",
        }),
      );
    } finally {
      for (const name of owned.splice(2).toReversed()) {
        await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
      }
      for (const r of [
        appLogin,
        secondLogin,
        grpMid,
        grpNoInh,
        grpRoot,
        creatorRole,
      ]) {
        await admin.query(`DROP ROLE IF EXISTS ${quote(r)}`);
      }
    }
  }, 120_000);

  it("T15 returns projected compared catalogs for one-sided and raw-both/projected-one rows and redacts outside difference text", async () => {
    const rawBothTarget = await create(fresh);
    const rawBothExpected = await create(ref);
    await withClient(rawBothExpected, (db) =>
      db.query("CREATE TABLE public.shared_release_tbl (id int PRIMARY KEY)"),
    );
    const before = await withClient(rawBothTarget, async (db) => {
      await db.query(`
        CREATE EXTENSION hstore WITH SCHEMA public;
        CREATE TABLE public.shared_release_tbl (id int PRIMARY KEY);
      `);
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      try {
        return await readOutsideSurface(db, { layout: "split" });
      } finally {
        await db.query("ROLLBACK");
      }
    });
    // Attach existing baseline public table on target to extra extension -> raw-both / projected-one!
    await withClient(rawBothTarget, (db) =>
      db.query("ALTER EXTENSION hstore ADD TABLE public.shared_release_tbl"),
    );
    const rawTargetRows = await withClient(rawBothTarget, async (db) => {
      await db.query("BEGIN READ ONLY");
      try {
        return await readSplitCatalog(db);
      } finally {
        await db.query("ROLLBACK");
      }
    });
    const tableKey = objectKey({
      kind: "table",
      schema: "public",
      table: "",
      name: "shared_release_tbl",
    });
    expect(rawTargetRows.some((r) => objectKey(r) === tableKey)).toBe(true);

    const resRawBoth = await withPair(rawBothTarget, rawBothExpected, (t, e) =>
      checkThreeSchemaDrift(t, e, {
        outside: { ...before.witness, sections: before.sections },
        dump: { targetUrl: rawBothTarget, expectedUrl: rawBothExpected },
      }),
    );
    expect(resRawBoth.ok).toBe(false);
    expect(resRawBoth.compared.target.catalog[tableKey]).toBeUndefined();
    expect(resRawBoth.compared.expected.catalog[tableKey]).toBeDefined();
    expect(resRawBoth.differences).toContainEqual({
      source: "catalog",
      schema: "public",
      key: tableKey,
      reason: "missing",
    });

    // Redaction check: outside differences expose only section, count, and sha256, never DEFAULT PRIVILEGES or SQL bodies.
    const outsideDiffs = resRawBoth.differences.filter(
      (d) => d.source === "outside",
    );
    expect(outsideDiffs.length).toBeGreaterThan(0);
    for (const d of outsideDiffs) {
      expect(d.reason).toMatch(/sha256=[0-9a-f]{64}/);
      expect(d.reason).not.toMatch(/DEFAULT PRIVILEGES|CREATE|hstore/i);
    }
  }, 60_000);

  it("T16 enforces record.ts outside witness format, empty-origin exclusion, update immutability, and legacy pending readability", async () => {
    const recDb = await create();
    const env = {
      NETWORK_REHEARSAL_URL: recDb.href,
      DATABASE_SCHEMA_SHARED: "shared",
      DATABASE_SCHEMA_MAINNET: "mainnet",
      DATABASE_SCHEMA_PREPROD: "preprod",
    };
    const dest = admitDestination("rehearsal", "shared", env, [
      recDb.hostname,
      `${recDb.hostname}:${recDb.port || 5432}`,
    ]);
    const delta = {
      keys: [],
      path: mainnetCatalogPath,
      quoting: "off" as const,
      indexes: [],
      functions: [],
    };
    const validOutside = {
      format: OUTSIDE_SURFACE_FORMAT,
      root: "a".repeat(64),
    } as const;

    await withClient(recDb, async (db) => {
      await db.query(`
        CREATE TABLE public._prisma_migrations (
          id varchar(36) PRIMARY KEY,
          checksum varchar(64) NOT NULL,
          finished_at timestamptz,
          migration_name varchar(255) NOT NULL
        )
      `);

      // Invalid witness formats rejected at createRecord.
      for (const bad of [
        { format: "wrong-format", root: "a".repeat(64) },
        { format: OUTSIDE_SURFACE_FORMAT, root: "A".repeat(64) },
        { format: OUTSIDE_SURFACE_FORMAT, root: "a".repeat(63) },
        { format: OUTSIDE_SURFACE_FORMAT, root: "a".repeat(64), extra: 1 },
      ]) {
        await db.query(
          "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
        );
        try {
          const prev = await record.readPlacement(db, dest);
          await record.createCanonicalSchemas(db);
          await expect(
            record.createRecord(
              db,
              dest,
              prev,
              randomUUID(),
              delta,
              bad as never,
            ),
          ).rejects.toThrow(RehearsalError);
        } finally {
          await db.query(
            "ROLLBACK; SELECT pg_catalog.pg_advisory_unlock_all()",
          );
        }
      }

      // Valid outside witness persists and stays immutable through checkpoint -> reseal -> sealReceipt -> stepEnd.
      const moveRunId = randomUUID();
      await db.query(
        "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
      );
      const prev = await record.readPlacement(db, dest);
      await record.createCanonicalSchemas(db);
      await record.createRecord(db, dest, prev, moveRunId, delta, validOutside);
      await db.query("COMMIT");

      await db.query("SET search_path=pg_catalog; SET row_security=off; BEGIN");
      await lockSchemas(db);
      const read1 = record.boundPlacement(await record.readPlacement(db, dest));
      expect(read1.state).toBe("pending");
      expect(read1.record.origin === "move" && read1.record.outside).toEqual(
        validOutside,
      );
      const stepRunId = randomUUID();
      const baseStep = {
        destination: dest,
        runId: stepRunId,
        role: "shared" as const,
      };
      await record.checkpoint(db, read1.record.revision, {
        ...baseStep,
        artifact: "b".repeat(64),
        ledger: "c".repeat(64),
      });
      await db.query(
        "CREATE TABLE shared._prisma_migrations (id varchar(36) PRIMARY KEY)",
      );
      await record.reseal(db, String(BigInt(read1.record.revision) + 1n), {
        ...baseStep,
        added: ["_prisma_migrations"],
        removed: [],
      });
      await record.sealReceipt(
        db,
        String(BigInt(read1.record.revision) + 2n),
        baseStep,
      );
      await record.stepEnd(
        db,
        String(BigInt(read1.record.revision) + 3n),
        baseStep,
      );
      const afterSealPayload = (
        await db.query<{ payload: { outside: unknown } }>(
          "SELECT payload FROM public.sokosumi_network_placement",
        )
      ).rows[0].payload;
      expect(afterSealPayload.outside).toEqual(validOutside);
      await db.query("ROLLBACK");

      // Empty-origin record containing an outside field is rejected on read as invalid-placement.
      await db.query("BEGIN; SET LOCAL row_security=off");
      await db.query(
        `UPDATE public.sokosumi_network_placement
         SET payload = pg_catalog.jsonb_set(pg_catalog.jsonb_set(pg_catalog.jsonb_set(payload, '{origin}', '"empty"'), '{delta}', 'null'), '{bindings,ledgerOid}', 'null')`,
      );
      await lockSchemas(db);
      const tamperedEmpty = await record.readPlacement(db, dest);
      expect(tamperedEmpty.state).toBe("invalid");
      await db.query("ROLLBACK");

      // Legacy pending move record lacking outside key remains readable as pending for rollback/inspection.
      await db.query("BEGIN; SET LOCAL row_security=off");
      await db.query(
        "UPDATE public.sokosumi_network_placement SET payload = payload - 'outside'",
      );
      await lockSchemas(db);
      const legacyPending = await record.readPlacement(db, dest);
      expect(legacyPending.state).toBe("pending");
      expect(
        legacyPending.state === "pending" &&
          legacyPending.record.origin === "move" &&
          legacyPending.record.outside,
      ).toBeUndefined();
      await db.query("ROLLBACK; SELECT pg_catalog.pg_advisory_unlock_all()");
    });
  }, 60_000);
});
