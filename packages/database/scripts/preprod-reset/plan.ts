import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import placement from "../../prisma/network-tables.json" with { type: "json" };
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { networkTables, qualified } from "../network-rehearsal/catalog.js";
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

/** Exit 1 with one line that names the row's check; no verdict, no file. */
export class PlanRefusal extends Error {
  constructor(
    readonly row: number,
    readonly check: string,
    detail: string,
  ) {
    super(`Refused at row ${row} (${check}): ${detail}`);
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
  schemas: Schemas;
  snapshotAt: string;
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
      state ? `statement failed [${state}]` : "statement failed",
    );
  }
}

const count = (value: string | number) => Number(value);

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

/**
 * Rows 3 and 4: PostgreSQL says which schema accepts which Network's tag.
 * `task_event_charge`'s CHECK is the literal of its own Network and runs
 * before the keys, so the other Network's tag must fail with 23514 (the same
 * code on PostgreSQL 17 and 18) from that constraint. Always rolled back.
 */
async function probeIdentity(
  db: Db,
  row: number,
  schema: string,
  otherTag: string,
  label: string,
) {
  await step(row, `${label} identity`, async () => {
    await db.query("BEGIN");
    let failure: unknown;
    try {
      await db.query("SET LOCAL lock_timeout = '5s'");
      await db.query("SET LOCAL statement_timeout = '5min'");
      await db.query(
        `INSERT INTO ${qualified(schema, CHARGE_TABLE)} ("taskEventId", "network", "transactionId") VALUES ($1, $2, $3)`,
        [uuidv7(), otherTag, uuidv7()],
      );
    } catch (error) {
      failure = error;
    } finally {
      await db.query("ROLLBACK");
    }
    const constraint =
      failure && typeof failure === "object" && "constraint" in failure
        ? failure.constraint
        : undefined;
    if (sqlStateOf(failure) !== "23514" || constraint !== CHARGE_CHECK) {
      throw new PlanRefusal(
        row,
        `${label} identity`,
        `${schema}.${CHARGE_TABLE} did not refuse a row tagged ${otherTag} by ${CHARGE_CHECK} (${
          failure === undefined
            ? "the row was accepted"
            : `got ${sqlStateOf(failure) ?? "an error"}`
        })`,
      );
    }
  });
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

async function snapshot(db: Db, config: PlanConfig): Promise<Plan> {
  const { schemas } = config;
  const { shared, preprod } = schemas;
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await db.query("SET LOCAL statement_timeout = '5min'");
  await db.query("SET LOCAL lock_timeout = '5s'");
  await db.query("SET LOCAL idle_in_transaction_session_timeout = '10min'");
  const {
    rows: [{ snapshotAt }],
  } = await db.query<{ snapshotAt: string }>(
    `SELECT to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "snapshotAt"`,
  );

  const tables = await step(5, "Preprod table list", async () => {
    const { rows } = await db.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')`,
      [preprod],
    );
    const live = new Set(rows.map(({ name }) => name));
    const onlyInCatalog = difference(live, networkTables);
    const onlyInList = difference(networkTables, live);
    if (onlyInCatalog.length || onlyInList.length) {
      throw new PlanRefusal(
        5,
        "Preprod table list",
        `only in the catalog: ${onlyInCatalog.join(", ") || "none"}; only in network-tables.json: ${onlyInList.join(", ") || "none"}`,
      );
    }
    return [...networkTables].sort();
  });

  await step(6, "keys into Preprod", async () => {
    const { rows } = await db.query<{
      child: string;
      columns: string[];
      parent: string;
    }>(
      `SELECT format('%I.%I', cn.nspname, child.relname) AS child,
          array(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(attnum, i)
            JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
            ORDER BY k.i) AS columns,
          format('%I.%I', pn.nspname, parent.relname) AS parent
        FROM pg_catalog.pg_constraint con
        JOIN pg_catalog.pg_class child ON child.oid = con.conrelid
        JOIN pg_catalog.pg_namespace cn ON cn.oid = child.relnamespace
        JOIN pg_catalog.pg_class parent ON parent.oid = con.confrelid
        JOIN pg_catalog.pg_namespace pn ON pn.oid = parent.relnamespace
        WHERE con.contype = 'f' AND pn.nspname = $1 AND cn.nspname <> $1`,
      [preprod],
    );
    if (rows.length) {
      const keys = rows
        .map(
          ({ child, columns, parent }) =>
            `${child} (${columns.join(", ")}) -> ${parent}`,
        )
        .sort();
      throw new PlanRefusal(
        6,
        "keys into Preprod",
        `a key from outside Preprod references it: ${keys.join("; ")}`,
      );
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
    const {
      rows: [row],
    } = await step(8, `count of ${preprod}.${table}`, () =>
      db.query<{ rows: string }>(
        `SELECT count(*)::text AS rows FROM ${qualified(preprod, table)}`,
      ),
    );
    preprodTables.push({ table, rows: count(row.rows) });
  }

  const taggedSharedRows: Plan["taggedSharedRows"] = [];
  for (const { table, generations } of config.taggedTables) {
    const check = `tagged rows of ${shared}.${table}`;
    if (generations) {
      const { rows } = await step(9, check, () =>
        db.query<{ generation: string | null; rows: string }>(
          `SELECT "preprodGeneration"::text AS generation, count(*)::text AS rows
            FROM ${qualified(shared, table)} WHERE "network" = $1
            GROUP BY "preprodGeneration" ORDER BY "preprodGeneration" NULLS FIRST`,
          ["preprod"],
        ),
      );
      const byGeneration = rows.map((row) => ({
        generation: row.generation === null ? null : count(row.generation),
        rows: count(row.rows),
      }));
      taggedSharedRows.push({
        table,
        rows: byGeneration.reduce((sum, { rows }) => sum + rows, 0),
        byGeneration,
      });
    } else {
      const {
        rows: [row],
      } = await step(9, check, () =>
        db.query<{ rows: string }>(
          `SELECT count(*)::text AS rows FROM ${qualified(shared, table)} WHERE "network" = $1`,
          ["preprod"],
        ),
      );
      taggedSharedRows.push({ table, rows: count(row.rows) });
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

  const rowsOf = (table: string) =>
    preprodTables.find((entry) => entry.table === table)?.rows ?? Number.NaN;
  const counts: Record<string, number> = Object.fromEntries(
    REOPENING_TABLES.map((table) => [`${preprod}.${table}`, rowsOf(table)]),
  );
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
    return count(row.rows);
  });
  const claims = claimsByStatus.reduce((sum, { rows }) => sum + rows, 0);

  await step(13, "end of the snapshot", () => db.query("COMMIT"));

  return {
    schemas,
    snapshotAt,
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
  const lines = [
    "# Preprod reset plan",
    "",
    `Snapshot: ${plan.snapshotAt}. Schemas: shared \`${plan.schemas.shared}\`, Mainnet \`${plan.schemas.mainnet}\`, Preprod \`${plan.schemas.preprod}\`.`,
    `Preprod control: ${plan.control.state}, generation ${plan.control.generation}.`,
    "",
    ...verdictLines(plan).map((line) => `- ${line}`),
    "",
    "## Preprod tables",
    "",
    "| Table | Rows |",
    "| --- | --- |",
    ...plan.preprodTables.map(({ table, rows }) => `| ${table} | ${rows} |`),
    "",
    "## Shared rows tagged preprod",
    "",
    "| Table | Rows | By generation |",
    "| --- | --- | --- |",
    ...plan.taggedSharedRows.map(
      ({ table, rows, byGeneration }) =>
        `| ${table} | ${rows} | ${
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
    `sync_metadata: ${plan.syncMetadataKeys.map((key) => `\`${key}\``).join(", ") || "none"}`,
    "",
    `Lock: ${plan.locks.map(({ key, state }) => `\`${key}\` ${state}`).join(", ") || "none"}`,
    "",
    "## Claims by status",
    "",
    plan.switchOff.claimsByStatus
      .map(({ status, rows }) => `${status} ${rows}`)
      .join(", ") || "none",
    "",
  ];
  return lines.join("\n");
}

/** Rows 2 to 13. Writes the output only after the snapshot committed. */
export async function planPreprodReset(
  input: PlanInput,
  connect: Connect = connection,
): Promise<Plan> {
  checkSchemaNames(input.schemas);
  const db = connect(input.url);
  await step(1, "connection", () => db.connect());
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
    await probeIdentity(
      db,
      3,
      input.schemas.preprod,
      "mainnet",
      "Preprod schema",
    );
    await probeIdentity(
      db,
      4,
      input.schemas.mainnet,
      "preprod",
      "Mainnet schema",
    );
    let plan: Plan;
    try {
      plan = await step(13, "end of the snapshot", () => snapshot(db, input));
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
    await mkdir(input.outputDir, { recursive: true });
    await writeFile(
      join(input.outputDir, "plan.json"),
      `${JSON.stringify(plan, null, 2)}\n`,
    );
    await writeFile(join(input.outputDir, "plan.md"), renderMarkdown(plan));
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

/** Row 1, then the plan. Returns the exit code; prints one line on refusal. */
export async function runPreprodReset(
  args: string[],
  url: string | undefined,
  config: PlanConfig,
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
    const plan = await planPreprodReset(
      { ...config, url: guarded, outputDir },
      connect,
    );
    for (const line of verdictLines(plan)) log(line);
    log(`Plan written to ${join(outputDir, "plan.json")} and plan.md.`);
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
export function taggedSharedTables(
  models: Record<string, { fields: { name: string; kind: string }[] }>,
): TaggedTable[] {
  const shared: Record<string, string> = placement.shared;
  const network: Record<string, string> = placement.network;
  return Object.entries(models)
    .filter(
      ([model, { fields }]) =>
        !(model in network) &&
        fields.some(
          ({ name, kind }) => name === "network" && kind !== "object",
        ),
    )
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
