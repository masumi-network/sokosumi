import { execFile } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Client } from "pg";
import { qualified } from "../../catalog.js";
import { type MoveDelta, placementRecord } from "../../record.js";

const table = qualified(placementRecord.schema, placementRecord.name);

export async function savedDelta(db: Client) {
  const { rows } = await db.query<{ delta: MoveDelta }>(
    `SELECT payload->'delta' AS delta FROM ONLY ${table}`,
  );
  if (rows.length !== 1) throw new Error("Expected one placement record.");
  return rows[0].delta;
}

export async function publicDefinitions(db: Client) {
  // A savepoint preserves the caller's deparse settings at the way-back barrier.
  const inside = db.getTransactionStatus() === "T";
  await db.query(inside ? "SAVEPOINT public_definitions" : "BEGIN");
  try {
    await db.query(
      "SET LOCAL search_path TO public; SET LOCAL quote_all_identifiers = off",
    );
    const functions = await db.query<{ oid: number; definition: string }>(
      `SELECT p.oid, pg_get_functiondef(p.oid) AS definition FROM pg_proc p
       WHERE p.pronamespace='public'::regnamespace AND p.prokind='f' ORDER BY p.oid`,
    );
    const indexes = await db.query(
      `SELECT c.relname, pg_get_indexdef(c.oid) AS definition, i.indisvalid, i.indisready,
         i.indisclustered, i.indisreplident, c.reloptions, c.reltablespace, c.relowner, obj_description(c.oid,'pg_class'),
         ARRAY(SELECT a.attstattarget FROM pg_attribute a WHERE a.attrelid=c.oid ORDER BY a.attnum) AS statistics
       FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
       WHERE c.relnamespace='public'::regnamespace ORDER BY c.relname COLLATE "C"`,
    );
    return { functions: functions.rows, indexes: indexes.rows };
  } finally {
    await db.query(
      inside
        ? "ROLLBACK TO public_definitions; RELEASE public_definitions"
        : "ROLLBACK",
    );
  }
}

// The legacy unique key is the suffix of its Network-qualified successor on the same table.
export async function legacyKeys(db: Client) {
  const { rows } = await db.query<{ name: string; table: string }>(`
    SELECT x.relname AS name, t.relname AS "table" FROM pg_index i
    JOIN pg_class x ON x.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid
    WHERE t.relnamespace='public'::regnamespace AND i.indisunique AND i.indpred IS NULL
      AND EXISTS (SELECT FROM pg_index successor JOIN pg_attribute a ON a.attrelid=i.indrelid
        AND a.attname='network' WHERE successor.indrelid=i.indrelid AND successor.indisunique
        AND successor.indkey[0]=a.attnum AND ARRAY(SELECT unnest(i.indkey)) =
          ARRAY(SELECT k FROM unnest(successor.indkey) WITH ORDINALITY keys(k, n) WHERE n>1))
    ORDER BY x.relname`);
  if (rows.length !== 2) throw new Error("Expected both legacy unique keys.");
  return rows;
}

export async function liveKeyNames(db: Client, names: string[]) {
  return (
    await db.query<{ name: string; schema: string }>(
      `
    SELECT c.relname AS name, n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind='i' AND c.relname=ANY($1) ORDER BY c.relname`,
      [names],
    )
  ).rows;
}

export async function splitFunctions(db: Client, schema: string) {
  // The caller supplies one transaction and can read each Network under its own path.
  const { rows } = await db.query<{ signature: string; definition: string }>(
    `
    SELECT p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS signature, pg_get_functiondef(p.oid) AS definition
    FROM pg_proc p WHERE p.pronamespace=$1::regnamespace AND p.prokind='f' ORDER BY p.oid`,
    [schema],
  );
  return rows;
}

export async function buildAssetSplit(url: string) {
  // The script reads the placement beside it. A database from before the move
  // has the frozen placement, not today's.
  const root = await mkdtemp(join(tmpdir(), "network-asset-split-"));
  const packageRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  const script = join(root, "scripts/split-network-layout.sh");
  try {
    await cp(join(packageRoot, "scripts/split-network-layout.sh"), script);
    await cp(
      join(packageRoot, "prisma/network-layout"),
      join(root, "prisma/network-layout"),
      { recursive: true },
    );
    await cp(
      join(packageRoot, "network-migrations/switch-placement.json"),
      join(root, "prisma/network-tables.json"),
    );
    await promisify(execFile)(
      "bash",
      [
        "-c",
        'exec "$1" "$NETWORK_REHEARSAL_TEST_DATABASE_URL"',
        "split",
        script,
      ],
      {
        env: {
          ...process.env,
          NETWORK_REHEARSAL_TEST_DATABASE_URL: url,
          ...(process.env.GITHUB_ACTIONS === "true" && {
            PSQL: "docker exec -i postgres psql",
            PG_DUMP: "docker exec postgres pg_dump",
          }),
        },
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
