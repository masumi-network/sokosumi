import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import type { Client } from "pg";
import {
  type CatalogObject,
  digest,
  objectKey,
  RehearsalError,
  readCatalog,
  readSplitCatalog,
  sqlState,
  userSchemas,
} from "../network-rehearsal/catalog.js";
import { matchesMoveMarker } from "../network-rehearsal/move.js";
import { readAssetOutcome } from "../network-rehearsal/outcome.js";
import {
  computeOutsideRoot,
  type DefaultAclItem,
  isValidOutsideWitness,
  type OutsideSectionSummary,
  type OutsideSurfaceProjection,
  type OutsideSurfaceWitness,
  type PublicArchiveCatalog,
  REQUIRED_PUBLIC_EXTENSIONS,
  type RequiredExtensionSummary,
  readAppNonmemberExtras,
  readOutsideSurface,
  readPublicArchiveCatalog,
} from "../network-rehearsal/outside-surface.js";
import { placementRecord } from "../network-rehearsal/record.js";
import recordedOutcome from "../network-rehearsal/split-outcome.json" with {
  type: "json",
};
import { compareNetworks } from "./baseline-generator.js";
import {
  ArchiveError,
  comparePublicReleaseArchives,
  runPublicCustomDump,
} from "./outside-archive.js";

const EXPECTED_SCHEMAS = ["mainnet", "preprod", "public", "shared"] as const;
const ROLE_DUMP_SCHEMAS = ["shared", "mainnet", "preprod"] as const;
const DEFAULT_RESTRICT_KEY = "NetworkThreeSchemaDrift";

export type DriftSource =
  | "schemas"
  | "catalog"
  | "symmetry"
  | "outcome"
  | "pg_dump"
  | "outside"
  | "boundary"
  | "hooks";

export interface DriftDifference {
  source: DriftSource;
  schema: string;
  key: string;
  reason: string;
}

export interface AssetOutcome {
  routines: Record<string, string>;
  triggers: Record<string, string>;
}

export interface ComparedSideProjection {
  schemas: string[];
  catalog: Record<string, CatalogObject>;
  outcome: AssetOutcome;
}

export interface ComparedOutsideSummary {
  expected: OutsideSurfaceWitness | null;
  actual: OutsideSurfaceWitness;
  sections: OutsideSectionSummary[];
}

export interface ComparedDriftProjection {
  target: ComparedSideProjection;
  expected: ComparedSideProjection;
  outside: ComparedOutsideSummary | null;
}

export interface ThreeSchemaDriftResult {
  ok: boolean;
  differences: DriftDifference[];
  compared: ComparedDriftProjection;
}

export interface ThreeSchemaDriftDumpOptions {
  targetUrl: string | URL;
  expectedUrl: string | URL;
  pgDump?: string;
  restrictKey?: string;
}

export type OutsideDriftInput = OutsideSurfaceWitness & {
  sections?: readonly OutsideSectionSummary[];
};

export interface CheckThreeSchemaDriftOptions {
  allowPlacementRecord?: boolean;
  allowMoveMarkerRunId?: string;
  outside?: OutsideDriftInput;
  expectedOutcome?: AssetOutcome;
  dump?: ThreeSchemaDriftDumpOptions;
}

class DriftError extends Error {}

function cmp(a: string, b: string): number {
  return a < b ? -1 : Number(a !== b);
}

function diff(
  source: DriftSource,
  schema: string,
  key: string,
  reason: string,
): DriftDifference {
  return { source, schema, key, reason };
}

function isTableObject(row: CatalogObject, table: string): boolean {
  return (row.kind === "table" && row.name === table) || row.table === table;
}

function isMainnetMarkerRow(row: CatalogObject): boolean {
  return row.kind === "schema comment" && row.schema === "mainnet";
}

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

function filterCatalog(
  rows: CatalogObject[],
  allowPlacementRecord: boolean,
): CatalogObject[] {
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
  allowOutsideSchemas: boolean,
): DriftDifference[] {
  const present = new Set(actual);
  const expectedSet = new Set<string>(EXPECTED_SCHEMAS);
  return [
    ...EXPECTED_SCHEMAS.filter((s) => !present.has(s)).map((s) =>
      diff("schemas", s, s, `missing on ${side}`),
    ),
    ...(allowOutsideSchemas
      ? []
      : actual
          .filter((s) => !expectedSet.has(s))
          .map((s) => diff("schemas", s, s, `extra on ${side}`))),
  ];
}

function requiredExtensionCatalogRows(
  requiredExtensions: Record<string, RequiredExtensionSummary>,
): CatalogObject[] {
  const rows: CatalogObject[] = [];
  for (const extName of REQUIRED_PUBLIC_EXTENSIONS) {
    const ext = requiredExtensions[extName];
    if (!ext) continue;
    rows.push({
      kind: "required extension metadata",
      schema: ext.schema,
      table: "",
      name: ext.name,
      definition: JSON.stringify({
        version: ext.version,
        relocatable: ext.relocatable,
        ownerIsDbOwner: ext.ownerIsDbOwner,
        seclabels: ext.seclabels,
        config: ext.config,
      }),
      details: {
        ...(ext.comment !== null && { comment: digest(ext.comment) }),
        owner: digest(ext.owner),
      },
    });
    for (const member of ext.members) {
      rows.push({
        kind: "extension member",
        schema: member.schema || "public",
        table: ext.name,
        name: `${member.kind}:${member.identity}`,
        definition: member.definition,
        details: {
          extension: ext.name,
          owner: digest(member.owner),
          ...(member.acl.length > 0 && {
            acl: digest(JSON.stringify(member.acl)),
          }),
          ...(member.comment !== null && {
            comment: digest(member.comment),
          }),
          ...(member.seclabels.length > 0 && {
            options: member.seclabels,
          }),
        },
      });
    }
  }
  return rows;
}

function defaultAclKey(item: DefaultAclItem): string {
  return JSON.stringify([
    item.scope,
    item.schema,
    item.creator,
    item.objtype,
    item.empty,
    item.grantor,
    item.grantee,
    item.privilege,
    item.grantable,
  ]);
}

function targetContainsExpectedPublicDefaults(
  targetItems: readonly DefaultAclItem[],
  expectedItems: readonly DefaultAclItem[],
): boolean {
  const targetPublic = new Set(
    targetItems
      .filter((i) => i.scope === "schema" && i.schema === "public")
      .map(defaultAclKey),
  );
  return expectedItems
    .filter((i) => i.scope === "schema" && i.schema === "public")
    .every((item) => targetPublic.has(defaultAclKey(item)));
}

function projectOutsideFromPublic(
  targetCatalog: readonly CatalogObject[],
  expectedCatalog: readonly CatalogObject[],
  targetOutcome: AssetOutcome,
  projection: OutsideSurfaceProjection,
  expectedDefaultAcls: readonly DefaultAclItem[],
): {
  targetCatalog: CatalogObject[];
  expectedCatalog: CatalogObject[];
  targetOutcome: AssetOutcome;
  publicDefaultsSatisfied: boolean;
} {
  const extraExtensions = new Set(projection.additionalPublicExtensions);
  const extraRelations = new Set(projection.additionalPublicRelations);
  const extraTriggerPairs = new Set(
    projection.additionalPublicTriggers.map((t) => `${t.table}\0${t.trigger}`),
  );
  const extraTriggerOutcomeKeys = new Set(
    projection.additionalPublicTriggers.map((t) => t.outcomeKey),
  );
  const publicDefaultsSatisfied = targetContainsExpectedPublicDefaults(
    projection.defaultAclItems,
    expectedDefaultAcls,
  );

  const isPublicSchemaDefaultPrivileges = (row: CatalogObject): boolean =>
    row.kind === "default privileges" &&
    row.schema === "public" &&
    row.name === "schema" &&
    row.details.schemaScoped === true;

  const filteredTargetCatalog = targetCatalog.filter((row) => {
    if (row.schema !== "public") return true;
    if (row.kind === "extension" && extraExtensions.has(row.name)) {
      return false;
    }
    if (
      !row.table &&
      extraRelations.has(row.name) &&
      [
        "table",
        "partitioned table",
        "view",
        "materialized view",
        "foreign table",
        "sequence",
      ].includes(row.kind)
    ) {
      return false;
    }
    if (row.table && extraRelations.has(row.table)) {
      if (row.kind === "trigger") {
        return !extraTriggerPairs.has(`${row.table}\0${row.name}`);
      }
      return false;
    }
    if (
      row.kind === "trigger" &&
      row.table &&
      extraTriggerPairs.has(`${row.table}\0${row.name}`)
    ) {
      return false;
    }
    if (publicDefaultsSatisfied && isPublicSchemaDefaultPrivileges(row)) {
      return false;
    }
    return true;
  });

  const filteredExpectedCatalog = publicDefaultsSatisfied
    ? expectedCatalog.filter((row) => !isPublicSchemaDefaultPrivileges(row))
    : [...expectedCatalog];

  const projectedTriggers = Object.fromEntries(
    Object.entries(targetOutcome.triggers).filter(
      ([key]) => !extraTriggerOutcomeKeys.has(key),
    ),
  );

  return {
    targetCatalog: filteredTargetCatalog,
    expectedCatalog: filteredExpectedCatalog,
    targetOutcome: {
      routines: { ...targetOutcome.routines },
      triggers: projectedTriggers,
    },
    publicDefaultsSatisfied,
  };
}

function compareOutsideWitness(
  expected: OutsideDriftInput,
  actual: {
    witness: OutsideSurfaceWitness;
    sections: readonly OutsideSectionSummary[];
  },
): DriftDifference[] {
  if (
    !isValidOutsideWitness({
      format: expected.format,
      root: expected.root,
    })
  ) {
    return [
      diff("outside", "outside", "format", "invalid outside surface witness"),
    ];
  }
  if (actual.witness.format !== expected.format) {
    return [
      diff(
        "outside",
        "outside",
        "format",
        `format=${actual.witness.format} expected_format=${expected.format}`,
      ),
    ];
  }
  if (actual.witness.root === expected.root) {
    return [];
  }

  if (
    Array.isArray(expected.sections) &&
    expected.sections.length === actual.sections.length &&
    computeOutsideRoot(expected.sections) === expected.root
  ) {
    const expByName = new Map(expected.sections.map((s) => [s.section, s]));
    const sectionDiffs: DriftDifference[] = [];
    for (const sec of actual.sections) {
      const exp = expByName.get(sec.section);
      if (!exp || exp.digest !== sec.digest || exp.count !== sec.count) {
        sectionDiffs.push(
          diff(
            "outside",
            "outside",
            sec.section,
            `count=${String(sec.count)} sha256=${sec.digest} expected_count=${String(exp?.count ?? -1)} expected_sha256=${exp?.digest ?? "missing"}`,
          ),
        );
      }
    }
    if (sectionDiffs.length > 0) return sectionDiffs;
  }

  return [
    diff(
      "outside",
      "outside",
      "root",
      `sha256=${actual.witness.root} expected_sha256=${expected.root}`,
    ),
  ];
}

function compareCatalogs(
  targetRows: readonly CatalogObject[],
  expectedRows: readonly CatalogObject[],
): DriftDifference[] {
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
): DriftDifference[] {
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

function runRolePgDump(
  cmd: readonly string[],
  urlHref: string,
  schema: (typeof ROLE_DUMP_SCHEMAS)[number],
  major: number,
  restrictKey: string,
  snapshot: string,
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
  if (major >= 18) args.push("--no-statistics");
  args.push(`--snapshot=${snapshot}`, urlHref);

  const result = spawnSync(program, args, {
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  if (result.error || result.signal || result.status !== 0) {
    throw new DriftError(`pg_dump failed for schema ${schema} (${side})`);
  }
  if (!result.stdout.includes("CREATE TABLE")) {
    throw new DriftError(
      `pg_dump self-check failed for schema ${schema} (${side})`,
    );
  }
  return result.stdout;
}

async function readServerMajor(db: Client): Promise<number> {
  const { rows } = await db.query<{ server_version_num: string }>(
    "SELECT pg_catalog.current_setting('server_version_num') AS server_version_num",
  );
  return Math.floor(Number(rows[0].server_version_num) / 10000);
}

async function exportSnapshot(db: Client): Promise<string> {
  const { rows } = await db.query<{ snapshot: string }>(
    "SELECT pg_catalog.pg_export_snapshot() AS snapshot",
  );
  return rows[0].snapshot;
}

function toCatalogRecord(
  rows: readonly CatalogObject[],
): Record<string, CatalogObject> {
  return Object.fromEntries(
    [...rows]
      .sort((a, b) => cmp(objectKey(a), objectKey(b)))
      .map((row) => [objectKey(row), row]),
  );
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

  let dumpConfig: {
    cmd: string[];
    restrictKey: string;
    targetHref: string;
    expectedHref: string;
  } | null = null;

  if (options?.dump) {
    const cmd = (options.dump.pgDump ?? process.env.PG_DUMP ?? "pg_dump")
      .trim()
      .split(/\s+/);
    if (!cmd[0]) throw new DriftError("pg_dump command is empty");
    const restrictKey = options.dump.restrictKey ?? DEFAULT_RESTRICT_KEY;
    if (!/^[A-Za-z0-9_-]+$/.test(restrictKey))
      throw new DriftError("Invalid pg_dump restrict key");
    const targetHref = parsePostgresUrl(options.dump.targetUrl, "target");
    const expectedHref = parsePostgresUrl(options.dump.expectedUrl, "expected");
    dumpConfig = { cmd, restrictKey, targetHref, expectedHref };
  }

  const allowPlacementRecord = options?.allowPlacementRecord === true;
  const referenceOutcome = options?.expectedOutcome ?? recordedOutcome;
  const hasValidOutsideInput =
    options?.outside !== undefined &&
    isValidOutsideWitness({
      format: options.outside.format,
      root: options.outside.root,
    });
  const differences: DriftDifference[] = [];
  let targetMoveMarker: string | null = null;
  let missingRequiredSchema = false;
  let targetTx = false;
  let expectedTx = false;
  let failed = false;

  let comparedTargetSchemas: string[] = [];
  let comparedExpectedSchemas: string[] = [];
  let comparedTargetCatalog: Record<string, CatalogObject> = {};
  let comparedExpectedCatalog: Record<string, CatalogObject> = {};
  let comparedTargetOutcome: AssetOutcome = { routines: {}, triggers: {} };
  let comparedExpectedOutcome: AssetOutcome = { routines: {}, triggers: {} };
  let comparedOutside: ComparedOutsideSummary | null = null;

  try {
    await target.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    targetTx = true;
    await expected.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expectedTx = true;

    const targetSchemas = await userSchemas(target);
    const expectedSchemas = await userSchemas(expected);
    comparedTargetSchemas = targetSchemas;
    comparedExpectedSchemas = expectedSchemas;

    const schemaDiffs = [
      ...compareSchemas(
        targetSchemas,
        "target",
        options?.outside !== undefined,
      ),
      ...compareSchemas(expectedSchemas, "expected", false),
    ];
    differences.push(...schemaDiffs);
    missingRequiredSchema = schemaDiffs.some(
      (d) =>
        d.reason === "missing on target" || d.reason === "missing on expected",
    );

    if (!missingRequiredSchema) {
      const targetOutside = await readOutsideSurface(target, {
        layout: "split",
        mode: "collect",
      });
      const expectedOutside = await readOutsideSurface(expected, {
        layout: "split",
        mode: "collect",
      });

      comparedOutside = {
        expected: options?.outside
          ? { format: options.outside.format, root: options.outside.root }
          : null,
        actual: targetOutside.witness,
        sections: targetOutside.sections,
      };

      if (options?.outside !== undefined) {
        differences.push(
          ...compareOutsideWitness(options.outside, targetOutside),
        );
      }

      for (const v of targetOutside.violations) {
        differences.push(diff(v.source, v.schema, v.key, v.reason));
      }
      for (const v of expectedOutside.violations) {
        differences.push(
          diff(
            v.source,
            v.schema,
            `expected:${v.key}`,
            `expected: ${v.reason}`,
          ),
        );
      }

      // readSplitCatalog leaves both sessions on the Preprod catalog path that
      // readAssetOutcome expects when deparsing triggers.
      const targetCatalogRaw = filterCatalog(
        await readSplitCatalog(target),
        allowPlacementRecord,
      );
      if (
        options?.allowMoveMarkerRunId &&
        matchesMoveMarker(targetCatalogRaw, options.allowMoveMarkerRunId)
      ) {
        const index = targetCatalogRaw.findIndex(isMainnetMarkerRow);
        targetMoveMarker =
          targetCatalogRaw.splice(index, 1)[0]?.definition ?? null;
      }
      const expectedCatalogRaw = filterCatalog(
        await readSplitCatalog(expected),
        allowPlacementRecord,
      );

      const rawTargetOutcome = await readAssetOutcome(target);
      const rawExpectedOutcome = await readAssetOutcome(expected);

      const targetExtras = await readAppNonmemberExtras(target);
      const expectedExtras = await readAppNonmemberExtras(expected);
      const targetReqRows = requiredExtensionCatalogRows(
        targetOutside.projection.requiredExtensions,
      );
      const expectedReqRows = requiredExtensionCatalogRows(
        expectedOutside.projection.requiredExtensions,
      );

      const mergedTarget = [
        ...targetCatalogRaw,
        ...targetExtras,
        ...targetReqRows,
      ];
      const mergedExpected = [
        ...expectedCatalogRaw,
        ...expectedExtras,
        ...expectedReqRows,
      ];

      let projectedTargetCatalog = mergedTarget;
      let projectedExpectedCatalog = mergedExpected;
      let projectedTargetOutcome = rawTargetOutcome;
      let publicDefaultsSatisfied = false;

      if (hasValidOutsideInput) {
        const projected = projectOutsideFromPublic(
          mergedTarget,
          mergedExpected,
          rawTargetOutcome,
          targetOutside.projection,
          expectedOutside.projection.defaultAclItems,
        );
        projectedTargetCatalog = projected.targetCatalog;
        projectedExpectedCatalog = projected.expectedCatalog;
        projectedTargetOutcome = projected.targetOutcome;
        publicDefaultsSatisfied = projected.publicDefaultsSatisfied;
      }

      comparedTargetCatalog = toCatalogRecord(projectedTargetCatalog);
      comparedExpectedCatalog = toCatalogRecord(projectedExpectedCatalog);
      comparedTargetOutcome = projectedTargetOutcome;
      comparedExpectedOutcome = rawExpectedOutcome;

      differences.push(
        ...compareCatalogs(projectedTargetCatalog, projectedExpectedCatalog),
        ...compareOutcome(projectedTargetOutcome, referenceOutcome, "target"),
        ...compareOutcome(rawExpectedOutcome, referenceOutcome, "expected"),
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

      if (dumpConfig) {
        const targetMajor = await readServerMajor(target);
        const expectedMajor = await readServerMajor(expected);
        const targetSnapshot = await exportSnapshot(target);
        const expectedSnapshot = await exportSnapshot(expected);
        const targetArchiveCatalog: PublicArchiveCatalog =
          await readPublicArchiveCatalog(target, { allowPlacementRecord });
        const expectedArchiveCatalog: PublicArchiveCatalog =
          await readPublicArchiveCatalog(expected, { allowPlacementRecord });

        for (const schema of ROLE_DUMP_SCHEMAS) {
          const a = runRolePgDump(
            dumpConfig.cmd,
            dumpConfig.targetHref,
            schema,
            targetMajor,
            dumpConfig.restrictKey,
            targetSnapshot,
            "target",
          );
          const b = runRolePgDump(
            dumpConfig.cmd,
            dumpConfig.expectedHref,
            schema,
            expectedMajor,
            dumpConfig.restrictKey,
            expectedSnapshot,
            "expected",
          );
          const actual =
            schema === "mainnet" && targetMoveMarker
              ? stripMainnetMarker(a, targetMoveMarker)
              : a;
          if (!actual.equals(b)) {
            differences.push(
              diff("pg_dump", schema, schema, "schema dump differs"),
            );
          }
        }

        const targetPublicDump = runPublicCustomDump({
          cmd: dumpConfig.cmd,
          urlHref: dumpConfig.targetHref,
          major: targetMajor,
          allowPlacementRecord,
          snapshot: targetSnapshot,
          side: "target",
        });
        const expectedPublicDump = runPublicCustomDump({
          cmd: dumpConfig.cmd,
          urlHref: dumpConfig.expectedHref,
          major: expectedMajor,
          allowPlacementRecord,
          snapshot: expectedSnapshot,
          side: "expected",
        });

        const publicArchiveResult = comparePublicReleaseArchives({
          targetDump: targetPublicDump,
          expectedDump: expectedPublicDump,
          targetCatalog: targetArchiveCatalog,
          expectedCatalog: expectedArchiveCatalog,
          allowVerifiedOutside: hasValidOutsideInput && publicDefaultsSatisfied,
        });
        if (!publicArchiveResult.equal) {
          differences.push(
            diff(
              "pg_dump",
              "public",
              "public",
              publicArchiveResult.reason ?? "schema dump differs",
            ),
          );
        }
      }
    }
  } catch (error) {
    failed = true;
    if (error instanceof DriftError) throw error;
    if (error instanceof ArchiveError) throw new DriftError(error.message);
    if (error instanceof RehearsalError)
      throw new DriftError(`Drift check ${error.message}`);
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

  return {
    ok: differences.length === 0,
    differences,
    compared: {
      target: {
        schemas: comparedTargetSchemas,
        catalog: comparedTargetCatalog,
        outcome: comparedTargetOutcome,
      },
      expected: {
        schemas: comparedExpectedSchemas,
        catalog: comparedExpectedCatalog,
        outcome: comparedExpectedOutcome,
      },
      outside: comparedOutside,
    },
  };
}
