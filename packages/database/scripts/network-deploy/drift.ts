import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import type { Client } from "pg";
import {
  type CatalogObject,
  objectKey,
  readCatalog,
  readSplitCatalog,
  sqlState,
  userSchemas,
} from "../network-rehearsal/catalog.js";
import { matchesMoveMarker } from "../network-rehearsal/move.js";
import { readAssetOutcome } from "../network-rehearsal/outcome.js";
import { placementRecord } from "../network-rehearsal/record.js";
import recordedOutcome from "../network-rehearsal/split-outcome.json" with {
  type: "json",
};
import { compareNetworks } from "./baseline-generator.js";

const EXPECTED_SCHEMAS = ["mainnet", "preprod", "public", "shared"] as const;
const DUMP_SCHEMAS = ["shared", "mainnet", "preprod", "public"] as const;
const DEFAULT_RESTRICT_KEY = "NetworkThreeSchemaDrift";

export type DriftSource =
  | "schemas"
  | "catalog"
  | "symmetry"
  | "outcome"
  | "pg_dump";

export interface DriftDifference {
  source: DriftSource;
  schema: string;
  key: string;
  reason: string;
}

export interface ThreeSchemaDriftResult {
  ok: boolean;
  differences: DriftDifference[];
}

export interface AssetOutcome {
  routines: Record<string, string>;
  triggers: Record<string, string>;
}

export interface ThreeSchemaDriftDumpOptions {
  targetUrl: string | URL;
  expectedUrl: string | URL;
  pgDump?: string;
  restrictKey?: string;
}

export interface CheckThreeSchemaDriftOptions {
  allowPlacementRecord?: boolean;
  allowMoveMarkerRunId?: string;
  expectedOutcome?: AssetOutcome;
  dump?: ThreeSchemaDriftDumpOptions;
}

class DriftError extends Error {}

const cmp = (a: string, b: string) => (a < b ? -1 : Number(a !== b));
const diff = (
  source: DriftSource,
  schema: string,
  key: string,
  reason: string,
): DriftDifference => ({ source, schema, key, reason });

const isTableObject = (row: CatalogObject, table: string) =>
  (row.kind === "table" && row.name === table) || row.table === table;
const isMainnetMarkerRow = (row: CatalogObject) =>
  row.kind === "schema comment" && row.schema === "mainnet";

function stripMainnetMarker(dump: Buffer, marker: string): Buffer {
  const literal = marker
    .replaceAll("'", "''")
    .replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = new RegExp(
    `^--\\n-- Name: SCHEMA mainnet; Type: COMMENT; Schema: -; Owner: [^\\n]+\\n--\\n\\nCOMMENT ON SCHEMA mainnet IS '${literal}';\\n\\n\\n`,
    "m",
  );
  return Buffer.from(dump.toString("utf8").replace(block, ""), "utf8");
}

function filterCatalog(rows: CatalogObject[], allowPlacementRecord: boolean) {
  return rows.filter(
    (row) =>
      !isTableObject(row, "_prisma_migrations") &&
      !(
        allowPlacementRecord &&
        row.schema === placementRecord.schema &&
        isTableObject(row, placementRecord.name)
      ),
  );
}

function compareSchemas(
  actual: readonly string[],
  side: "target" | "expected",
) {
  const present = new Set(actual);
  const expectedSet = new Set<string>(EXPECTED_SCHEMAS);
  return [
    ...EXPECTED_SCHEMAS.filter((s) => !present.has(s)).map((s) =>
      diff("schemas", s, s, `missing on ${side}`),
    ),
    ...actual
      .filter((s) => !expectedSet.has(s))
      .map((s) => diff("schemas", s, s, `extra on ${side}`)),
  ];
}

function compareCatalogs(
  targetRows: readonly CatalogObject[],
  expectedRows: readonly CatalogObject[],
) {
  const targetMap = new Map(targetRows.map((row) => [objectKey(row), row]));
  const expectedMap = new Map(expectedRows.map((row) => [objectKey(row), row]));
  const diffs: DriftDifference[] = [];
  for (const key of [
    ...new Set([...targetMap.keys(), ...expectedMap.keys()]),
  ].sort(cmp)) {
    const act = targetMap.get(key);
    const exp = expectedMap.get(key);
    if (!act && exp) diffs.push(diff("catalog", exp.schema, key, "missing"));
    else if (act && !exp) diffs.push(diff("catalog", act.schema, key, "extra"));
    else if (act && exp && !isDeepStrictEqual(act, exp))
      diffs.push(diff("catalog", act.schema, key, "changed"));
  }
  return diffs;
}

function compareOutcome(
  actual: AssetOutcome,
  reference: AssetOutcome,
  side: "target" | "expected",
) {
  const diffs: DriftDifference[] = [];
  for (const group of ["routines", "triggers"] as const) {
    const keys = [
      ...new Set([
        ...Object.keys(actual[group]),
        ...Object.keys(reference[group]),
      ]),
    ].sort(cmp);
    for (const key of keys) {
      const act = actual[group][key];
      const ref = reference[group][key];
      if (act === ref) continue;
      const dot = key.indexOf(".");
      const schema = (dot >= 0 ? key.slice(0, dot) : key).replaceAll('"', "");
      const reason =
        act === undefined
          ? `missing on ${side}`
          : ref === undefined
            ? `extra on ${side}`
            : `differs on ${side}`;
      diffs.push(diff("outcome", schema, `${group}:${key}`, reason));
    }
  }
  return diffs;
}

function parsePostgresUrl(value: string | URL, side: string): string {
  let url: URL;
  try {
    url = value instanceof URL ? value : new URL(value);
  } catch {
    throw new DriftError(`Invalid ${side} database URL`);
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new DriftError(`Unsupported ${side} database URL protocol`);
  }
  return url.href;
}

function runPgDump(
  cmd: readonly string[],
  urlHref: string,
  schema: (typeof DUMP_SCHEMAS)[number],
  major: number,
  allowPlacementRecord: boolean,
  restrictKey: string,
  side: "target" | "expected",
): Buffer {
  const [program, ...prefix] = cmd;
  const args = [
    ...prefix,
    "--schema-only",
    `--schema=${schema}`,
    `--exclude-table=${schema}._prisma_migrations`,
    `--restrict-key=${restrictKey}`,
  ];
  if (schema === "public") {
    args.push("--extension=*");
    if (allowPlacementRecord)
      args.push(
        `--exclude-table=${placementRecord.schema}.${placementRecord.name}`,
      );
  }
  if (major >= 18) args.push("--no-statistics");
  args.push(urlHref);

  const result = spawnSync(program, args, {
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  if (result.error || result.signal || result.status !== 0) {
    throw new DriftError(`pg_dump failed for schema ${schema} (${side})`);
  }
  const sentinel = schema === "public" ? "CREATE EXTENSION" : "CREATE TABLE";
  if (!result.stdout.includes(sentinel)) {
    throw new DriftError(
      `pg_dump self-check failed for schema ${schema} (${side})`,
    );
  }
  return result.stdout;
}

async function readServerMajor(db: Client): Promise<number> {
  const { rows } = await db.query<{ server_version_num: string }>(
    "SHOW server_version_num",
  );
  return Math.floor(Number(rows[0].server_version_num) / 10000);
}

export async function checkThreeSchemaDrift(
  target: Client,
  expected: Client,
  options?: CheckThreeSchemaDriftOptions,
): Promise<ThreeSchemaDriftResult> {
  if (target === expected)
    throw new DriftError("Expected distinct target and expected connections");
  if (
    target.getTransactionStatus() !== "I" ||
    expected.getTransactionStatus() !== "I"
  ) {
    throw new DriftError("Expected idle database connections");
  }

  const allowPlacementRecord = options?.allowPlacementRecord === true;
  const referenceOutcome = options?.expectedOutcome ?? recordedOutcome;
  const differences: DriftDifference[] = [];
  let targetMajor = 0;
  let expectedMajor = 0;
  let targetMoveMarker: string | null = null;
  let missingRequiredSchema = false;
  let targetTx = false;
  let expectedTx = false;
  let failed = false;

  try {
    await target.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    targetTx = true;
    await expected.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expectedTx = true;

    const targetSchemas = await userSchemas(target);
    const expectedSchemas = await userSchemas(expected);
    const schemaDiffs = [
      ...compareSchemas(targetSchemas, "target"),
      ...compareSchemas(expectedSchemas, "expected"),
    ];
    differences.push(...schemaDiffs);
    missingRequiredSchema = schemaDiffs.some(
      (d) =>
        d.reason === "missing on target" || d.reason === "missing on expected",
    );

    if (!missingRequiredSchema) {
      // readSplitCatalog leaves both sessions on the Preprod catalog path that
      // readAssetOutcome expects when deparsing triggers.
      const targetCatalog = filterCatalog(
        await readSplitCatalog(target),
        allowPlacementRecord,
      );
      if (
        options?.allowMoveMarkerRunId &&
        matchesMoveMarker(targetCatalog, options.allowMoveMarkerRunId)
      ) {
        const index = targetCatalog.findIndex(isMainnetMarkerRow);
        targetMoveMarker =
          targetCatalog.splice(index, 1)[0]?.definition ?? null;
      }
      const expectedCatalog = filterCatalog(
        await readSplitCatalog(expected),
        allowPlacementRecord,
      );
      differences.push(
        ...compareCatalogs(targetCatalog, expectedCatalog),
        ...compareOutcome(
          await readAssetOutcome(target),
          referenceOutcome,
          "target",
        ),
        ...compareOutcome(
          await readAssetOutcome(expected),
          referenceOutcome,
          "expected",
        ),
      );

      const targetMainnet = filterCatalog(
        await readCatalog(target, ["mainnet"]),
        false,
      ).filter((row) => !targetMoveMarker || !isMainnetMarkerRow(row));
      const targetPreprod = filterCatalog(
        await readCatalog(target, ["preprod"]),
        false,
      );
      try {
        compareNetworks(targetMainnet, targetPreprod);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Network definitions differ";
        const split = message.indexOf(": ");
        const reason = split >= 0 ? message.slice(0, split) : message;
        const key = split >= 0 ? message.slice(split + 2) : "";
        const schema = reason === "Missing in Preprod" ? "preprod" : "mainnet";
        differences.push(diff("symmetry", schema, key, reason));
      }

      if (options?.dump) {
        targetMajor = await readServerMajor(target);
        expectedMajor = await readServerMajor(expected);
      }
    }
  } catch (error) {
    failed = true;
    if (error instanceof DriftError) throw error;
    throw new DriftError(`Drift check ${sqlState(error)}`);
  } finally {
    let rollbackError: unknown;
    for (const [open, db] of [
      [targetTx, target],
      [expectedTx, expected],
    ] as const) {
      if (!open) continue;
      try {
        await db.query("ROLLBACK");
      } catch (error) {
        rollbackError ??= error;
      }
    }
    if (!failed && rollbackError)
      throw new DriftError(`Drift check rollback ${sqlState(rollbackError)}`);
  }

  if (!missingRequiredSchema && options?.dump) {
    const cmd = (options.dump.pgDump ?? process.env.PG_DUMP ?? "pg_dump")
      .trim()
      .split(/\s+/);
    if (!cmd[0]) throw new DriftError("pg_dump command is empty");
    const restrictKey = options.dump.restrictKey ?? DEFAULT_RESTRICT_KEY;
    if (!/^[A-Za-z0-9_-]+$/.test(restrictKey))
      throw new DriftError("Invalid pg_dump restrict key");
    const targetHref = parsePostgresUrl(options.dump.targetUrl, "target");
    const expectedHref = parsePostgresUrl(options.dump.expectedUrl, "expected");

    for (const schema of DUMP_SCHEMAS) {
      const a = runPgDump(
        cmd,
        targetHref,
        schema,
        targetMajor,
        allowPlacementRecord,
        restrictKey,
        "target",
      );
      const b = runPgDump(
        cmd,
        expectedHref,
        schema,
        expectedMajor,
        allowPlacementRecord,
        restrictKey,
        "expected",
      );
      const actual =
        schema === "mainnet" && targetMoveMarker
          ? stripMainnetMarker(a, targetMoveMarker)
          : a;
      if (!actual.equals(b))
        differences.push(
          diff("pg_dump", schema, schema, "schema dump differs"),
        );
    }
  }

  return { ok: differences.length === 0, differences };
}
