/**
 * The guard of the three-step deploy (`network-deploy.ts`). Before each step it
 * reads the database and refuses the step unless migrating it cannot make a
 * second copy of the tables or put one set's migrations into another set's
 * schema. It only reads: every statement runs in one read-only transaction.
 *
 * Rows 1 and 2 need no connection; rows 3 to 6 read the database. A refusal
 * names its row of the state table in the 18-1 brief.
 */

import { quote } from "../../scripts/network-rehearsal/catalog.js";
import { type SqlTableLayout, sqlTableLayoutFromEnv } from "../sql-tables.js";
import {
  checkMigrateDeployEnv,
  type MigrateDeployPreflightEnv,
  parseNeonDatabaseUrl,
} from "./migrate-deploy-preflight.js";

export type NetworkDeployStepName = "shared" | "mainnet" | "preprod";

export type NetworkDeployRefusal = {
  ok: false;
  row: number;
  message: string;
};

export type NetworkDeployEnv = MigrateDeployPreflightEnv &
  Record<string, string | undefined>;

/** The part of a `pg` client the guard uses. */
export interface NetworkDeployGuardDb {
  query<Row extends Record<string, unknown>>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Row[] }>;
}

const refuse = (row: number, message: string): NetworkDeployRefusal => ({
  ok: false,
  row,
  message,
});

/** Row 1: the direct URL, and only it. No connection is made. */
export function checkNetworkDeployUrl(
  env: NetworkDeployEnv,
): { ok: true; url: string } | NetworkDeployRefusal {
  const value = env.DATABASE_URL_UNPOOLED?.trim();
  if (!value) {
    return refuse(1, "DATABASE_URL_UNPOOLED is not set");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse(1, "DATABASE_URL_UNPOOLED is not a URL");
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    return refuse(1, "DATABASE_URL_UNPOOLED is not a PostgreSQL URL");
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname.includes("-pooler.")) {
    return refuse(1, "DATABASE_URL_UNPOOLED names a pooled host");
  }
  if (hostname.endsWith(".neon.tech")) {
    const neon = parseNeonDatabaseUrl(value);
    if (!neon || "error" in neon || neon.hostname !== neon.endpointHost) {
      return refuse(1, "DATABASE_URL_UNPOOLED is not a direct Neon URL");
    }
  }
  if (url.searchParams.has("schema")) {
    return refuse(
      1,
      "DATABASE_URL_UNPOOLED already names a schema; each step sets its own",
    );
  }
  const preflight = checkMigrateDeployEnv(env);
  if (!preflight.ok) {
    return refuse(
      1,
      preflight.messages.map((message) => message.text).join(" "),
    );
  }
  return { ok: true, url: value };
}

/**
 * Row 2: the three schema names, read as Core reads them. Only the split
 * layout deploys here; today's layout deploys with `prisma:migrate:deploy`.
 */
export function checkNetworkDeployLayout(
  env: NetworkDeployEnv,
): { ok: true; layout: SqlTableLayout } | NetworkDeployRefusal {
  let layout: SqlTableLayout;
  try {
    layout = sqlTableLayoutFromEnv(env);
  } catch (error) {
    return refuse(2, error instanceof Error ? error.message : String(error));
  }
  const names = [layout.shared, layout.mainnet, layout.preprod];
  if (names.every((name) => name === "public")) {
    return refuse(
      2,
      "the schema names are today's layout (all public): deploy today's layout with `prisma:migrate:deploy`",
    );
  }
  if (
    new Set(names).size !== names.length ||
    names.some((name) => name === "public")
  ) {
    return refuse(
      2,
      "DATABASE_SCHEMA_SHARED, DATABASE_SCHEMA_MAINNET and DATABASE_SCHEMA_PREPROD must be all different and none public",
    );
  }
  return { ok: true, layout };
}

export interface NetworkDeployGuardInput {
  step: NetworkDeployStepName;
  layout: SqlTableLayout;
  /** The folder names of this step's migration directory. */
  migrationNames: readonly string[];
  /** The `shared` step of this run ended with exit code 0. */
  sharedDeployed: boolean;
}

/**
 * `unfinished` names the ledger rows neither finished nor rolled back (row 7).
 * Prisma refuses them with P3009; the guard only reports them.
 */
export type NetworkDeployGuardResult =
  | { ok: true; unfinished: string[] }
  | NetworkDeployRefusal;

interface CatalogRow extends Record<string, unknown> {
  target_ledger: boolean;
  public_ledger: boolean;
  shared_ledger: boolean;
  relations: number;
  types: number;
}

/** Rows 3 to 6, in one read-only transaction on the given connection. */
export async function guardNetworkDeployStep(
  db: NetworkDeployGuardDb,
  { step, layout, migrationNames, sharedDeployed }: NetworkDeployGuardInput,
): Promise<NetworkDeployGuardResult> {
  const target = layout[step];
  await db.query("BEGIN READ ONLY");
  try {
    const verdict = await readVerdict(db, {
      step,
      target,
      shared: layout.shared,
      migrationNames,
      sharedDeployed,
    });
    await db.query("COMMIT");
    return verdict;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

async function readVerdict(
  db: NetworkDeployGuardDb,
  input: {
    step: NetworkDeployStepName;
    target: string;
    shared: string;
    migrationNames: readonly string[];
    sharedDeployed: boolean;
  },
): Promise<NetworkDeployGuardResult> {
  const { step, target } = input;
  const [catalog] = (
    await db.query<CatalogRow>(
      `SELECT
         to_regclass($1) IS NOT NULL AS target_ledger,
         to_regclass('public._prisma_migrations') IS NOT NULL AS public_ledger,
         to_regclass($2) IS NOT NULL AS shared_ledger,
         (SELECT count(*)::int FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = $3) AS relations,
         (SELECT count(*)::int FROM pg_type t
            JOIN pg_namespace n ON n.oid = t.typnamespace
            WHERE n.nspname = $3
              -- A relation's row type is counted with its relation.
              AND t.typrelid = 0
              AND NOT EXISTS (SELECT FROM pg_type e WHERE e.typarray = t.oid)) AS types`,
      [
        `${quote(target)}._prisma_migrations`,
        `${quote(input.shared)}._prisma_migrations`,
        target,
      ],
    )
  ).rows;
  if (!catalog) throw new Error("the catalog read returned no row");

  if (!catalog.target_ledger && catalog.public_ledger) {
    return refuse(
      3,
      `schema "${target}" (${step}) has no ledger and public has one: this database is in today's layout: move it and run \`migrate resolve --applied\` first`,
    );
  }
  if (!catalog.target_ledger && (catalog.relations > 0 || catalog.types > 0)) {
    return refuse(
      4,
      `schema "${target}" (${step}) has no ledger but holds ${catalog.relations} relations and ${catalog.types} types`,
    );
  }
  if (step !== "shared" && (!catalog.shared_ledger || !input.sharedDeployed)) {
    return refuse(
      5,
      `schema "${target}" (${step}): a Network schema deploys only after \`shared\``,
    );
  }
  if (!catalog.target_ledger) return { ok: true, unfinished: [] };
  const { rows } = await db.query<{
    migration_name: string;
    finished: boolean;
  }>(
    `SELECT migration_name, finished_at IS NOT NULL AS finished
     FROM ${quote(target)}._prisma_migrations
     WHERE rolled_back_at IS NULL
     ORDER BY migration_name COLLATE "C"`,
  );
  const own = new Set(input.migrationNames);
  const foreign = rows
    .filter((row) => row.finished && !own.has(row.migration_name))
    .map((row) => row.migration_name);
  if (foreign.length > 0) {
    return refuse(
      6,
      `schema "${target}" (${step}) holds ${foreign.length} finished migrations of another set, the first ${foreign[0]}`,
    );
  }
  return {
    ok: true,
    unfinished: rows
      .filter((row) => !row.finished)
      .map((row) => row.migration_name),
  };
}
