import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import placement from "../../prisma/network-tables.json" with { type: "json" };
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { networkTables, qualified } from "../network-rehearsal/catalog.js";
import { chargeNetworkCheck } from "../network-rehearsal/checks.js";
import { guardedUrl } from "../network-rehearsal/runner.js";

const URL_VARIABLE = "PREPROD_RESET_URL";
const USAGE =
  "Usage: preprod-reset.mts plan --allow-host HOST [--allow-host HOST] [--output-dir PATH]";
const DEFAULT_OUTPUT_DIR = "preprod-reset-plan";
/** The four Preprod tables of the reopening contract (ticket 23-3b, item 5c). */
const REOPENING_TABLES = [
  "task_payment_claim",
  "task_payment_claim_action",
  "Job",
  "jobPurchase",
] as const;
const CLAIM_TABLE = "task_payment_claim";
const CHARGE_TABLE = "task_event_charge";
const CHARGE_CHECK = "task_event_charge_network_check";
const SYNC_METADATA = placement.shared.SyncMetadata;
const LOCK = placement.shared.Lock;
const TURN = placement.shared.SokoBotTurn;
const GENERATION_TEXT = /^(?:0|[1-9][0-9]*)$/;
const COUNT_TEXT = /^[0-9]+$/;

/** Control characters as `\uXXXX`, so a catalog name cannot break a line. */
export function escapeControl(text: string) {
  return [...text]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 ||
        (code >= 0x7f && code <= 0x9f) ||
        code === 0x2028 ||
        code === 0x2029
        ? `\\u${code.toString(16).padStart(4, "0")}`
        : character;
    })
    .join("");
}

/** A catalog name or key as literal Markdown text on one line. */
export function markdownText(text: string) {
  return escapeControl(text).replace(/[\\`*_[\]<>|~#&]/g, "\\$&");
}

/** Exit 1 with one line that names the row's check; no verdict, no file. */
export class PlanRefusal extends Error {
  constructor(
    readonly row: number,
    readonly check: string,
    detail: string,
  ) {
    super(
      `Refused at row ${row} (${escapeControl(check)}): ${escapeControl(detail)}`,
    );
  }
}

export interface Schemas {
  shared: string;
  mainnet: string;
  preprod: string;
}

/** A shared model with a `network` column, by its SQL name. */
export interface TaggedTable {
  table: string;
  generations: boolean;
}

export interface PlanConfig {
  schemas: Schemas;
  /** `networkKey("preprod", "")`. */
  keyPrefix: string;
  pauseKey: string;
  generationKey: string;
  /** `networkKey("preprod", PURCHASE_DIFF_SYNC_METADATA_KEY)`. */
  purchaseDiffKey: string;
  taggedTables: readonly TaggedTable[];
  /** Network tables with a `network` column, by SQL name. */
  networkTaggedTables: readonly string[];
  /** Every status not in this list counts as a live turn. */
  settledTurnStatuses: readonly string[];
  lockTimeoutMs: number;
}

export interface PlanInput extends PlanConfig {
  url: string;
  outputDir: string;
}

type Db = Pick<Client, "connect" | "query" | "end">;
export type Connect = (url: string) => Db;

interface Count {
  table: string;
  rows: number;
}

export interface Plan {
  /** The run's directory under the output directory. */
  run: string;
  schemas: Schemas;
  /** The snapshot transaction's start; its snapshot is taken at the first read after the locks. */
  transactionStartedAt: string;
  control: { state: "open" | "paused"; generation: number };
  preprodTables: Count[];
  taggedSharedRows: {
    table: string;
    rows: number;
    byGeneration?: { generation: number | null; rows: number }[];
  }[];
  syncMetadataKeys: string[];
  locks: { key: string; state: "held" | "expired" | "free" }[];
  reopening: {
    counts: Record<string, number>;
    pauseMayBeLifted: boolean;
  };
  switchOff: {
    claimsByStatus: { status: string; rows: number }[];
    claims: number;
    liveTurns: number;
    mayGoOff: boolean;
  };
}

function connection(url: string): Db {
  const client = new Client({
    connectionString: url,
    application_name: "preprod-reset-plan",
    connectionTimeoutMillis: 5_000,
    options:
      "-c timezone=UTC -c datestyle=ISO,YMD -c client_min_messages=error",
  });
  client.on("error", () => {
    // In-flight queries surface the SQLSTATE. Idle errors must not print server messages.
  });
  return client;
}

function sqlStateOf(error: unknown): string | undefined {
  const code =
    error && typeof error === "object" && "code" in error && error.code;
  return typeof code === "string" && /^[A-Z0-9]{5}$/.test(code)
    ? code
    : undefined;
}

async function step<T>(row: number, check: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PlanRefusal) throw error;
    const state = sqlStateOf(error);
    throw new PlanRefusal(
      row,
      check,
      state ? `statement failed [${state}]` : "no complete answer",
    );
  }
}

/** A count PostgreSQL returned as text; anything else is not a complete answer. */
function count(value: unknown) {
  if (typeof value !== "string" || !COUNT_TEXT.test(value))
    throw new Error("not a count");
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new Error("not a count");
  return result;
}

/** Row 2, the part that needs no statement. */
function checkSchemaNames({ shared, mainnet, preprod }: Schemas) {
  const names = [shared, mainnet, preprod];
  if (new Set(names).size !== names.length) {
    throw new PlanRefusal(
      2,
      "schema names",
      "DATABASE_SCHEMA_SHARED, DATABASE_SCHEMA_MAINNET and DATABASE_SCHEMA_PREPROD are not three different names: Preprod has no schema of its own",
    );
  }
}

/** Row 7: the rule of `controlOf` in `apps/core/src/helpers/preprod-control.ts`. */
export function controlOf(
  rows: { key: string; cursorId: string | null }[],
  pauseKey: string,
  generationKey: string,
): Plan["control"] {
  const stored = rows.find(({ key }) => key === generationKey);
  const generation = stored ? Number(stored.cursorId) : 0;
  if (
    stored &&
    !(
      GENERATION_TEXT.test(stored.cursorId ?? "") &&
      Number.isSafeInteger(generation)
    )
  ) {
    throw new PlanRefusal(
      7,
      "Preprod control",
      "the generation is not a count",
    );
  }
  return rows.find(({ key }) => key === pauseKey)?.cursorId === "open"
    ? { state: "open", generation }
    : { state: "paused", generation };
}

function difference(left: Iterable<string>, right: Set<string>) {
  return [...left].filter((name) => !right.has(name)).sort();
}

function refuseDifference(
  row: number,
  check: string,
  live: Set<string>,
  expected: Set<string>,
  expectedName: string,
) {
  const onlyInCatalog = difference(live, expected);
  const onlyInList = difference(expected, live);
  if (onlyInCatalog.length || onlyInList.length) {
    throw new PlanRefusal(
      row,
      check,
      `only in the catalog: ${onlyInCatalog.join(", ") || "none"}; only in ${expectedName}: ${onlyInList.join(", ") || "none"}`,
    );
  }
}

interface Relation {
  schema: string;
  table: string;
}

const relationName = ({ schema, table }: Relation) => `${schema}.${table}`;

/** Every relation the plan reads rows of, once, in one fixed order. */
export function countedRelations(config: PlanConfig): Relation[] {
  const { shared, mainnet, preprod } = config.schemas;
  const relations = new Map<string, Relation>();
  for (const relation of [
    ...[...networkTables].map((table) => ({ schema: preprod, table })),
    ...config.networkTaggedTables.map((table) => ({ schema: mainnet, table })),
    ...config.taggedTables.map(({ table }) => ({ schema: shared, table })),
    { schema: shared, table: SYNC_METADATA },
    { schema: shared, table: LOCK },
  ]) {
    relations.set(relationName(relation), relation);
  }
  return [...relations.values()].sort((left, right) =>
    relationName(left) < relationName(right) ? -1 : 1,
  );
}

interface Physical {
  oid: string | null;
  filenode: string | null;
}

/**
 * Each counted relation's OID and storage as PostgreSQL resolves its name
 * now (not as of the snapshot), so a relation dropped, replaced or rewritten
 * since the start differs.
 */
async function physical(db: Db, relations: Relation[]) {
  const { rows } = await db.query<Physical & { name: string }>(
    `SELECT format('%s.%s', r.schema, r.name) AS name, c.oid::oid::text AS oid,
        pg_catalog.pg_relation_filenode(c.oid)::text AS filenode
      FROM unnest($1::text[], $2::text[]) AS r(schema, name)
      LEFT JOIN LATERAL (SELECT pg_catalog.to_regclass(format('%I.%I', r.schema, r.name)) AS oid) c ON true`,
    [
      relations.map(({ schema }) => schema),
      relations.map(({ table }) => table),
    ],
  );
  return new Map(rows.map(({ name, ...rest }) => [name, rest]));
}

/**
 * Rows 3 and 4, from the catalog, side-effect free: the schema's
 * `task_event_charge` carries the one approved, validated, enforced CHECK
 * that admits only this Network's tag, and no table of the schema with a
 * physical `network` column holds a row tagged with the other Network.
 */
async function checkIdentity(
  db: Db,
  row: number,
  label: string,
  schema: string,
  namespace: string,
  charge: string,
  own: string,
  other: string,
  config: PlanConfig,
) {
  const check = `${label} identity`;
  await step(row, check, async () => {
    const { rows } = await db.query<{
      relation: string;
      type: string;
      validated: boolean;
      definition: string;
    }>(
      `SELECT c.conrelid::text AS relation, c.contype::text AS type, c.convalidated AS validated,
          pg_catalog.pg_get_constraintdef(c.oid, true) AS definition
        FROM pg_catalog.pg_constraint c
        WHERE c.connamespace = $1::oid AND c.conname = $2`,
      [namespace, CHARGE_CHECK],
    );
    const [constraint] = rows;
    const problem =
      rows.length !== 1
        ? `${rows.length} constraints named ${CHARGE_CHECK} in the schema`
        : constraint.relation !== charge
          ? `${CHARGE_CHECK} is not on ${schema}.${CHARGE_TABLE}`
          : constraint.type !== "c"
            ? `${CHARGE_CHECK} is not a CHECK`
            : !constraint.validated
              ? `${CHARGE_CHECK} is not validated`
              : // PostgreSQL 18 appends NOT ENFORCED to the definition.
                constraint.definition !== chargeNetworkCheck(own)
                ? `${CHARGE_CHECK} is not the approved definition for ${own}`
                : undefined;
    if (problem) throw new PlanRefusal(row, check, problem);

    const { rows: live } = await db.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
          AND a.attname = 'network' AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relnamespace = $1::oid AND c.relkind IN ('r', 'p')`,
      [namespace],
    );
    refuseDifference(
      row,
      check,
      new Set(live.map(({ name }) => name)),
      new Set(config.networkTaggedTables),
      "the Network models with a network field",
    );
  });
  for (const table of [...config.networkTaggedTables].sort()) {
    const tagged = await step(row, `${label} tags of ${table}`, async () => {
      const {
        rows: [result],
      } = await db.query<{ rows: string }>(
        `SELECT count(*)::text AS rows FROM ${qualified(schema, table)} WHERE "network" = $1`,
        [other],
      );
      return count(result?.rows);
    });
    if (tagged) {
      throw new PlanRefusal(
        row,
        `${label} tags of ${table}`,
        `${schema}.${table} holds ${tagged} rows tagged ${other}`,
      );
    }
  }
}

type Snapshot = Omit<Plan, "run">;

/**
 * Rows 3 to 13 in one read-only transaction. Every counted relation is
 * locked ACCESS SHARE before the snapshot is taken, so a TRUNCATE or rewrite
 * waits for the COMMIT instead of emptying a table under the snapshot; the
 * OIDs resolved at the first read must still name the same storage at the end.
 */
async function snapshot(db: Db, config: PlanConfig): Promise<Snapshot> {
  const { schemas } = config;
  const { shared, mainnet, preprod } = schemas;
  const relations = countedRelations(config);
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await db.query("SET LOCAL statement_timeout = '5min'");
  await db.query("SET LOCAL lock_timeout = '5s'");
  await db.query("SET LOCAL idle_in_transaction_session_timeout = '10min'");
  // A policy-limited read fails (42501) instead of counting fewer rows.
  await db.query("SET LOCAL row_security = off");
  for (const relation of relations) {
    // Before any read: the snapshot is taken by the first SELECT below.
    await step(13, `lock of ${relationName(relation)}`, () =>
      db.query(
        `LOCK TABLE ${qualified(relation.schema, relation.table)} IN ACCESS SHARE MODE`,
      ),
    );
  }
  const {
    rows: [{ transactionStartedAt }],
  } = await db.query<{ transactionStartedAt: string }>(
    `SELECT to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "transactionStartedAt"`,
  );

  const start = await step(13, "counted relations", async () => {
    const found = await physical(db, relations);
    const missing = relations
      .map(relationName)
      .filter((name) => !found.get(name)?.oid);
    if (missing.length) {
      throw new PlanRefusal(
        13,
        "counted relations",
        `missing: ${missing.join(", ")}`,
      );
    }
    return found;
  });
  const oidOf = (schema: string, table: string) =>
    start.get(relationName({ schema, table }))?.oid as string;

  const namespaces = await step(2, "schema names", async () => {
    const { rows } = await db.query<{ name: string; oid: string }>(
      "SELECT nspname AS name, oid::text AS oid FROM pg_catalog.pg_namespace WHERE nspname = ANY($1::text[])",
      [[shared, mainnet, preprod]],
    );
    const byName = new Map(rows.map(({ name, oid }) => [name, oid]));
    const missing = [shared, mainnet, preprod].filter(
      (name) => !byName.has(name),
    );
    if (missing.length)
      throw new PlanRefusal(
        2,
        "schema names",
        `no schema named ${missing.join(", ")}`,
      );
    return byName as Map<string, string>;
  });
  const namespace = (name: string) => namespaces.get(name) as string;

  await step(5, "inheritance", async () => {
    const { rows } = await db.query<{ relation: string; other: string }>(
      `WITH RECURSIVE counted(root) AS (SELECT unnest($1::text[])::oid),
        down(root, rel) AS (SELECT root, root FROM counted
          UNION SELECT d.root, i.inhrelid FROM down d JOIN pg_catalog.pg_inherits i ON i.inhparent = d.rel),
        up(root, rel) AS (SELECT root, root FROM counted
          UNION SELECT u.root, i.inhparent FROM up u JOIN pg_catalog.pg_inherits i ON i.inhrelid = u.rel)
      SELECT DISTINCT format('%I.%I', rn.nspname, r.relname) AS relation,
          format('%I.%I', otn.nspname, ot.relname) AS other
        FROM (SELECT * FROM down UNION SELECT * FROM up) l
        JOIN pg_catalog.pg_class r ON r.oid = l.root
        JOIN pg_catalog.pg_namespace rn ON rn.oid = r.relnamespace
        JOIN pg_catalog.pg_class ot ON ot.oid = l.rel
        JOIN pg_catalog.pg_namespace otn ON otn.oid = ot.relnamespace
        WHERE ot.relnamespace <> r.relnamespace`,
      [[...start.values()].map(({ oid }) => oid)],
    );
    if (rows.length) {
      const links = rows
        .map(({ relation, other }) => `${relation} with ${other}`)
        .sort();
      throw new PlanRefusal(
        5,
        "inheritance",
        `a counted table inherits across schemas: ${links.join("; ")}`,
      );
    }
  });

  await checkIdentity(
    db,
    3,
    "Preprod schema",
    preprod,
    namespace(preprod),
    oidOf(preprod, CHARGE_TABLE),
    "preprod",
    "mainnet",
    config,
  );
  await checkIdentity(
    db,
    4,
    "Mainnet schema",
    mainnet,
    namespace(mainnet),
    oidOf(mainnet, CHARGE_TABLE),
    "mainnet",
    "preprod",
    config,
  );

  const tables = await step(5, "Preprod table list", async () => {
    const { rows } = await db.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_catalog.pg_class c
        WHERE c.relnamespace = $1::oid AND c.relkind IN ('r', 'p')`,
      [namespace(preprod)],
    );
    refuseDifference(
      5,
      "Preprod table list",
      new Set(rows.map(({ name }) => name)),
      networkTables,
      "network-tables.json",
    );
    return [...networkTables].sort();
  });

  await step(6, "keys", async () => {
    const { rows } = await db.query<{
      child: string;
      columns: string[];
      parent: string;
      childNamespace: string;
      parentNamespace: string;
    }>(
      `SELECT format('%I.%I', cn.nspname, child.relname) AS child,
          array(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(attnum, i)
            JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
            ORDER BY k.i) AS columns,
          format('%I.%I', pn.nspname, parent.relname) AS parent,
          cn.oid::text AS "childNamespace", pn.oid::text AS "parentNamespace"
        FROM pg_catalog.pg_constraint con
        JOIN pg_catalog.pg_class child ON child.oid = con.conrelid
        JOIN pg_catalog.pg_namespace cn ON cn.oid = child.relnamespace
        JOIN pg_catalog.pg_class parent ON parent.oid = con.confrelid
        JOIN pg_catalog.pg_namespace pn ON pn.oid = parent.relnamespace
        WHERE con.contype = 'f' AND cn.oid <> pn.oid
          AND (pn.oid = $1::oid OR cn.oid = ANY($2::text[]::oid[]))`,
      [namespace(preprod), [namespace(preprod), namespace(mainnet)]],
    );
    const key = ({ child, columns, parent }: (typeof rows)[number]) =>
      `${child} (${columns.join(", ")}) -> ${parent}`;
    const into = rows.filter(
      (row) => row.parentNamespace === namespace(preprod),
    );
    if (into.length) {
      throw new PlanRefusal(
        6,
        "keys into Preprod",
        `a key from outside Preprod references it: ${into.map(key).sort().join("; ")}`,
      );
    }
    // The Networks' keys out of their schema bind the configured shared
    // schema to the one they reference.
    const astray = rows.filter(
      (row) => row.parentNamespace !== namespace(shared),
    );
    if (astray.length) {
      throw new PlanRefusal(
        6,
        "keys into shared",
        `a Network's key references a schema other than ${shared}: ${astray.map(key).sort().join("; ")}`,
      );
    }
    for (const network of [preprod, mainnet]) {
      if (!rows.some((row) => row.childNamespace === namespace(network))) {
        throw new PlanRefusal(
          6,
          "keys into shared",
          `${network} has no key into ${shared}`,
        );
      }
    }
  });

  const control = await step(7, "Preprod control", async () => {
    const { rows } = await db.query<{ key: string; cursorId: string | null }>(
      `SELECT "key", "cursorId" FROM ${qualified(shared, SYNC_METADATA)} WHERE "key" = ANY($1::text[])`,
      [[config.pauseKey, config.generationKey]],
    );
    return controlOf(rows, config.pauseKey, config.generationKey);
  });

  const preprodTables: Count[] = [];
  for (const table of tables) {
    const rows = await step(8, `count of ${preprod}.${table}`, async () => {
      const {
        rows: [row],
      } = await db.query<{ rows: string }>(
        `SELECT count(*)::text AS rows FROM ${qualified(preprod, table)}`,
      );
      return count(row?.rows);
    });
    preprodTables.push({ table, rows });
  }

  await step(9, "tagged shared tables", async () => {
    const { rows } = await db.query<{ name: string; generations: boolean }>(
      `SELECT c.relname AS name, EXISTS (SELECT FROM pg_catalog.pg_attribute g
            WHERE g.attrelid = c.oid AND g.attname = 'preprodGeneration' AND g.attnum > 0 AND NOT g.attisdropped) AS generations
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
          AND a.attname = 'network' AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relnamespace = $1::oid AND c.relkind IN ('r', 'p')`,
      [namespace(shared)],
    );
    const entry = (table: string, generations: boolean) =>
      generations ? `${table} (by generation)` : table;
    refuseDifference(
      9,
      "tagged shared tables",
      new Set(rows.map(({ name, generations }) => entry(name, generations))),
      new Set(
        config.taggedTables.map(({ table, generations }) =>
          entry(table, generations),
        ),
      ),
      "the shared models with a network field",
    );
  });

  const taggedSharedRows: Plan["taggedSharedRows"] = [];
  for (const { table, generations } of config.taggedTables) {
    const check = `tagged rows of ${shared}.${table}`;
    if (generations) {
      const byGeneration = await step(9, check, async () => {
        const { rows } = await db.query<{
          generation: string | null;
          rows: string;
        }>(
          `SELECT "preprodGeneration"::text AS generation, count(*)::text AS rows
            FROM ${qualified(shared, table)} WHERE "network" = $1
            GROUP BY "preprodGeneration" ORDER BY "preprodGeneration" NULLS FIRST`,
          ["preprod"],
        );
        return rows.map((row) => ({
          generation: row.generation === null ? null : count(row.generation),
          rows: count(row.rows),
        }));
      });
      taggedSharedRows.push({
        table,
        rows: byGeneration.reduce((sum, { rows }) => sum + rows, 0),
        byGeneration,
      });
    } else {
      const rows = await step(9, check, async () => {
        const {
          rows: [row],
        } = await db.query<{ rows: string }>(
          `SELECT count(*)::text AS rows FROM ${qualified(shared, table)} WHERE "network" = $1`,
          ["preprod"],
        );
        return count(row?.rows);
      });
      taggedSharedRows.push({ table, rows });
    }
  }

  const syncMetadataKeys = await step(10, "preprod: keys", async () => {
    const { rows } = await db.query<{ key: string }>(
      `SELECT "key" FROM ${qualified(shared, SYNC_METADATA)}
        WHERE starts_with("key", $1) ORDER BY "key" COLLATE "C"`,
      [config.keyPrefix],
    );
    return rows.map(({ key }) => key);
  });
  const locks = await step(10, "preprod: locks", async () => {
    // As `sync-lock.service.ts`: a lock without a time, or older than
    // LOCK_TIMEOUT, may be taken.
    const { rows } = await db.query<Plan["locks"][number]>(
      `SELECT "key", CASE
          WHEN NOT "isLocked" THEN 'free'
          WHEN "lockedAt" >= (transaction_timestamp() AT TIME ZONE 'UTC') - $2::bigint * interval '1 millisecond' THEN 'held'
          ELSE 'expired' END AS state
        FROM ${qualified(shared, LOCK)}
        WHERE starts_with("key", $1) ORDER BY "key" COLLATE "C"`,
      [config.keyPrefix, config.lockTimeoutMs],
    );
    return rows;
  });

  const counts: Record<string, number> = {};
  for (const table of REOPENING_TABLES) {
    const found = preprodTables.find((entry) => entry.table === table);
    if (!found)
      throw new PlanRefusal(11, "reopening", `no count of ${preprod}.${table}`);
    counts[`${preprod}.${table}`] = found.rows;
  }
  counts[`${shared}.${SYNC_METADATA} ${config.purchaseDiffKey}`] = Number(
    syncMetadataKeys.includes(config.purchaseDiffKey),
  );

  const claimsByStatus = await step(12, "claims by status", async () => {
    const { rows } = await db.query<{ status: string; rows: string }>(
      `SELECT "status"::text AS status, count(*)::text AS rows
        FROM ${qualified(preprod, CLAIM_TABLE)} GROUP BY "status" ORDER BY "status"::text COLLATE "C"`,
    );
    return rows.map((row) => ({ status: row.status, rows: count(row.rows) }));
  });
  const liveTurns = await step(12, "live Preprod turns", async () => {
    const {
      rows: [row],
    } = await db.query<{ rows: string }>(
      `SELECT count(*)::text AS rows FROM ${qualified(shared, TURN)}
        WHERE "network" = $1 AND NOT ("status"::text = ANY($2::text[]))`,
      ["preprod", [...config.settledTurnStatuses]],
    );
    return count(row?.rows);
  });
  const claims = claimsByStatus.reduce((sum, { rows }) => sum + rows, 0);

  await step(13, "counted relations", async () => {
    const end = await physical(db, relations);
    const changed = relations.map(relationName).filter((name) => {
      const before = start.get(name);
      const after = end.get(name);
      return before?.oid !== after?.oid || before?.filenode !== after?.filenode;
    });
    if (changed.length) {
      throw new PlanRefusal(
        13,
        "counted relations",
        `replaced or rewritten during the snapshot: ${changed.join(", ")}`,
      );
    }
  });
  await step(13, "end of the snapshot", () => db.query("COMMIT"));

  return {
    schemas,
    transactionStartedAt,
    control,
    preprodTables,
    taggedSharedRows,
    syncMetadataKeys,
    locks,
    reopening: {
      counts,
      pauseMayBeLifted: Object.values(counts).every((value) => value === 0),
    },
    switchOff: {
      claimsByStatus,
      claims,
      liveTurns,
      mayGoOff: claims === 0 && liveTurns === 0,
    },
  };
}

export function verdictLines({ reopening, switchOff }: Plan) {
  const reopeningCounts = Object.entries(reopening.counts)
    .map(([name, value]) => `${name} ${value}`)
    .join(", ");
  return [
    switchOff.mayGoOff
      ? "The switch may go off: yes"
      : `The switch may go off: no (${switchOff.claims} claims in task_payment_claim, ${switchOff.liveTurns} live Preprod turns)`,
    reopening.pauseMayBeLifted
      ? "The pause may be lifted after a reset: yes"
      : `The pause may be lifted after a reset: no (${reopeningCounts})`,
  ];
}

export function renderMarkdown(plan: Plan) {
  const md = markdownText;
  const lines = [
    "# Preprod reset plan",
    "",
    `Run: ${md(plan.run)}. Transaction started: ${md(plan.transactionStartedAt)}. Schemas: shared ${md(plan.schemas.shared)}, Mainnet ${md(plan.schemas.mainnet)}, Preprod ${md(plan.schemas.preprod)}.`,
    `Preprod control: ${plan.control.state}, generation ${plan.control.generation}.`,
    "",
    ...verdictLines(plan).map((line) => `- ${md(line)}`),
    "",
    "## Preprod tables",
    "",
    "| Table | Rows |",
    "| --- | --- |",
    ...plan.preprodTables.map(
      ({ table, rows }) => `| ${md(table)} | ${rows} |`,
    ),
    "",
    "## Shared rows tagged preprod",
    "",
    "| Table | Rows | By generation |",
    "| --- | --- | --- |",
    ...plan.taggedSharedRows.map(
      ({ table, rows, byGeneration }) =>
        `| ${md(table)} | ${rows} | ${
          byGeneration
            ? byGeneration
                .map(
                  ({ generation, rows }) => `${generation ?? "none"}: ${rows}`,
                )
                .join(", ") || "none"
            : "n/a"
        } |`,
    ),
    "",
    "## preprod: keys",
    "",
    `sync\\_metadata: ${plan.syncMetadataKeys.map(md).join(", ") || "none"}`,
    "",
    `Lock: ${plan.locks.map(({ key, state }) => `${md(key)} ${state}`).join(", ") || "none"}`,
    "",
    "## Claims by status",
    "",
    plan.switchOff.claimsByStatus
      .map(({ status, rows }) => `${md(status)} ${rows}`)
      .join(", ") || "none",
    "",
  ];
  return lines.join("\n");
}

/**
 * Writes the files into a hidden directory of the output directory and makes
 * them visible with one rename as `run`. On failure nothing new remains.
 */
export async function publish(
  outputDir: string,
  run: string,
  files: [name: string, content: string][],
  write: typeof writeFile = writeFile,
) {
  const created = await mkdir(outputDir, { recursive: true });
  const staging = await mkdtemp(join(outputDir, `.${run}-`));
  try {
    for (const [name, content] of files)
      await write(join(staging, name), content);
    await rename(staging, join(outputDir, run));
  } catch (error) {
    await rm(staging, { force: true, recursive: true });
    // Only directories this run created, and only while empty.
    for (let dir = resolve(outputDir); created; dir = dirname(dir)) {
      await rmdir(dir).catch(() => undefined);
      if (dir === created || dir === dirname(dir)) break;
    }
    throw error;
  }
  return join(outputDir, run);
}

/** Rows 2 to 13. Publishes the output only after the snapshot committed. */
export async function planPreprodReset(
  input: PlanInput,
  connect: Connect = connection,
  write: typeof writeFile = writeFile,
): Promise<Plan> {
  checkSchemaNames(input.schemas);
  const db = await step(1, "connection", async () => {
    const client = connect(input.url);
    try {
      await client.connect();
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    return client;
  });
  try {
    await step(2, "schema names", async () => {
      const names = Object.values(input.schemas);
      const { rows } = await db.query<{ name: string }>(
        "SELECT nspname AS name FROM pg_catalog.pg_namespace WHERE nspname = ANY($1::text[])",
        [names],
      );
      const found = new Set(rows.map(({ name }) => name));
      const missing = names.filter((name) => !found.has(name));
      if (missing.length) {
        throw new PlanRefusal(
          2,
          "schema names",
          `no schema named ${missing.join(", ")}`,
        );
      }
    });
    let result: Snapshot;
    try {
      result = await step(13, "end of the snapshot", () => snapshot(db, input));
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
    const run = `${result.transactionStartedAt.replace(/[-:.]/g, "")}-${randomBytes(4).toString("hex")}`;
    const plan: Plan = { run, ...result };
    await step(13, "publication", () =>
      publish(
        input.outputDir,
        run,
        [
          ["plan.json", `${JSON.stringify(plan, null, 2)}\n`],
          ["plan.md", renderMarkdown(plan)],
        ],
        write,
      ),
    );
    return plan;
  } finally {
    await db.end().catch(() => undefined);
  }
}

interface Arguments {
  hosts: string[];
  outputDir: string;
}

function parseArguments(args: string[]): Arguments {
  const [mode, ...values] = args;
  if (mode !== "plan") throw new PlanRefusal(1, "arguments", USAGE);
  const hosts: string[] = [];
  let outputDir = "";
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!value || value.startsWith("--"))
      throw new PlanRefusal(1, "arguments", USAGE);
    if (name === "--allow-host") hosts.push(value.toLowerCase());
    else if (name === "--output-dir" && !outputDir) outputDir = value;
    else throw new PlanRefusal(1, "arguments", USAGE);
  }
  if (!hosts.length) throw new PlanRefusal(1, "arguments", USAGE);
  return { hosts, outputDir: outputDir || DEFAULT_OUTPUT_DIR };
}

/**
 * Row 1, then Core's settings, then the plan. `loadConfig` runs only after
 * row 1 passed. Returns the exit code; prints one line on refusal.
 */
export async function runPreprodReset(
  args: string[],
  url: string | undefined,
  loadConfig: () => PlanConfig | Promise<PlanConfig>,
  {
    connect = connection,
    log = console.log,
    error = console.error,
  }: {
    connect?: Connect;
    log?: (line: string) => void;
    error?: (line: string) => void;
  } = {},
) {
  try {
    const { hosts, outputDir } = parseArguments(args);
    let guarded: string;
    try {
      guarded = guardedUrl(url, hosts, URL_VARIABLE);
    } catch (refusal) {
      throw new PlanRefusal(
        1,
        "database URL",
        refusal instanceof Error ? refusal.message : "refused",
      );
    }
    // The driver decodes the host; admission compared it undecoded.
    if (new URL(guarded).hostname.includes("%")) {
      throw new PlanRefusal(
        1,
        "database URL",
        "Spell the database host without percent-encoding.",
      );
    }
    let config: PlanConfig;
    try {
      config = await loadConfig();
    } catch (refusal) {
      if (refusal instanceof PlanRefusal) throw refusal;
      throw new PlanRefusal(2, "Core's settings", "they could not be read");
    }
    const plan = await planPreprodReset(
      { ...config, url: guarded, outputDir },
      connect,
    );
    for (const line of verdictLines(plan)) log(line);
    log(`Plan written to ${escapeControl(join(outputDir, plan.run))}`);
    return 0;
  } catch (refusal) {
    error(
      refusal instanceof PlanRefusal
        ? refusal.message
        : "Refused: the plan failed outside a named check.",
    );
    return 1;
  }
}

type Models = Record<string, { fields: { name: string; kind: string }[] }>;

const hasNetwork = (fields: Models[string]["fields"]) =>
  fields.some(({ name, kind }) => name === "network" && kind !== "object");

/** Rows 3 and 4's tables: every Network model with a `network` field, by SQL name. */
export function taggedNetworkTables(models: Models): string[] {
  const network: Record<string, string> = placement.network;
  return Object.entries(models)
    .filter(([model, { fields }]) => model in network && hasNetwork(fields))
    .map(([model]) => network[model])
    .sort();
}

/** Prisma's own model list; building the client opens no connection. */
export function prismaModels() {
  return (
    new PrismaClient({
      adapter: new PrismaPg({
        connectionString: "postgresql://127.0.0.1:1/none",
      }),
    }) as unknown as {
      _runtimeDataModel: {
        models: Record<string, { fields: { name: string; kind: string }[] }>;
      };
    }
  )._runtimeDataModel.models;
}

/** Row 9's tables: every shared model with a `network` field, by SQL name. */
export function taggedSharedTables(models: Models): TaggedTable[] {
  const shared: Record<string, string> = placement.shared;
  const network: Record<string, string> = placement.network;
  return Object.entries(models)
    .filter(([model, { fields }]) => !(model in network) && hasNetwork(fields))
    .map(([model, { fields }]) => {
      const table = shared[model];
      if (!table)
        throw new Error(`${model} is not placed in network-tables.json`);
      return {
        table,
        generations: fields.some(({ name }) => name === "preprodGeneration"),
      };
    })
    .sort((left, right) => (left.table < right.table ? -1 : 1));
}
