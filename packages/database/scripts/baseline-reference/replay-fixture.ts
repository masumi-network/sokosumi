import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, escapeIdentifier as ident } from "pg";
import placement from "../../prisma/network-tables.json" with { type: "json" };

const databaseDir = fileURLToPath(new URL("../..", import.meta.url));

/** Keep Prisma and libpq diagnostics (which can include the connection URL) out of test output. */
function run(program: string, args: string[], url: URL, input?: Buffer) {
  const result = spawnSync(program, args, {
    cwd: databaseDir,
    env: {
      ...process.env,
      DATABASE_URL: url.href,
      DATABASE_URL_UNPOOLED: url.href,
      NETWORK_DEPLOY_TARGET: url.href,
      PGHOSTADDR: "127.0.0.1",
      PSQL: "psql",
      PG_DUMP: "pg_dump",
    },
    input,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 240_000,
  });
  assert.equal(
    result.status,
    0,
    `${program} failed (status ${result.status}, signal ${result.signal})`,
  );
  return result.stdout;
}

export function reviewedMigrations(
  inventory: string | URL = new URL("./inventory.tsv", import.meta.url),
) {
  return readFileSync(inventory, "utf8")
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => line.split("\t"));
}

const PLACEHOLDERS = [
  "<reviewed decision and effect>",
  "<reviewed statement locations or —>",
];

/** One keyed problem per migration input or row; no totals, so independent additions compose. */
export function migrationInventoryProblems(
  migrations: string,
  rows: string[][],
): string[] {
  const problems: string[] = [];
  const files = readdirSync(migrations, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      join(entry.parentPath, entry.name).slice(migrations.length + 1),
    );
  const byPath = new Map<string, string[]>();
  for (const row of rows) {
    const [path] = row;
    if (row.length !== 4) problems.push(`${path}: malformed row`);
    else if (byPath.has(path)) problems.push(`${path}: duplicate row`);
    else byPath.set(path, row);
  }
  for (const path of files) {
    const digest = createHash("sha256")
      .update(readFileSync(join(migrations, path)))
      .digest("hex");
    const row = byPath.get(path);
    byPath.delete(path);
    if (!row) {
      problems.push(
        `${path}: no reviewed row. Append this row to packages/database/scripts/baseline-reference/inventory.tsv after replacing both review fields:\n${[path, digest, ...PLACEHOLDERS].join("\t")}`,
      );
      continue;
    }
    if (row[1] !== digest)
      problems.push(
        `${path}: bytes changed (reviewed ${row[1]}, now ${digest})`,
      );
    for (const field of row.slice(2))
      if (!field.trim() || PLACEHOLDERS.includes(field))
        problems.push(`${path}: review field not filled`);
  }
  for (const path of byPath.keys())
    problems.push(`${path}: row for a missing file`);
  return problems;
}

export async function checkLegacyLedger(
  db: Pick<Client, "query">,
  rows = reviewedMigrations(),
) {
  const completed = await db.query<{ name: string; checksum: string }>(
    `SELECT migration_name AS name, checksum FROM public._prisma_migrations
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name COLLATE "C"`,
  );
  // Sorted copies: the inventory's row order is presentation, not authority.
  const byName = (left: { name: string }, right: { name: string }) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
  const expected = rows
    .filter(([path]) => path.endsWith("/migration.sql"))
    .map(([path, checksum]) => ({ name: path.split("/")[0], checksum }));
  assert.deepEqual([...completed.rows].sort(byName), expected.sort(byName));
}

export async function connect(url: URL) {
  const client = new Client({
    connectionString: url.href,
    statement_timeout: 30_000,
  });
  await client.connect();
  return client;
}

export async function instant(db: Client): Promise<Date> {
  return (await db.query("SELECT clock_timestamp()::timestamp(3) AS t")).rows[0]
    .t;
}

export class ReplayFixture {
  private readonly owned: string[] = [];
  constructor(
    private readonly admin: Client,
    private readonly endpoint: URL,
  ) {}

  static async open(direct: string) {
    assert.ok(
      URL.canParse(direct),
      "expected a direct loopback maintenance database",
    );
    const url = new URL(direct);
    assert.ok(
      url.protocol === "postgresql:" &&
        url.hostname === "127.0.0.1" &&
        url.pathname === "/postgres" &&
        !url.search &&
        !url.hash,
      "expected a direct loopback postgres maintenance database",
    );
    return new ReplayFixture(await connect(url), url);
  }

  private async create(template = "template0") {
    const name = `seed_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    await this.admin.query(
      `CREATE DATABASE ${ident(name)} TEMPLATE ${ident(template)}`,
    );
    this.owned.push(name);
    return new URL(name, this.endpoint);
  }

  async setup() {
    const legacy = await this.create();
    const target = await this.create();
    const start = await instant(this.admin);
    run(
      "pnpm",
      ["exec", "prisma", "migrate", "deploy", "--config", "prisma.config.ts"],
      legacy,
    );
    const end = await instant(this.admin);
    const shared = process.env.BASELINE_SHARED_CONFIG;
    const network = process.env.BASELINE_NETWORK_CONFIG;
    if (
      shared !== undefined ||
      network !== undefined ||
      process.env.BASELINE_REPLAY === "real"
    ) {
      assert.ok(shared && network, "both real baseline configs are required");
      for (const [schema, config] of [
        ["shared", shared],
        ["mainnet", network],
        ["preprod", network],
      ]) {
        const url = new URL(target);
        url.searchParams.set("schema", schema);
        run(
          "pnpm",
          ["exec", "prisma", "migrate", "deploy", "--config", config],
          url,
        );
      }
    } else {
      const split = await this.create(legacy.pathname.slice(1));
      run("bash", ["scripts/split-network-layout.sh", split.href], split);
      const schema = run(
        "pg_dump",
        ["--schema-only", "--no-owner", "--no-privileges", split.href],
        split,
      );
      run(
        "psql",
        [
          "-X",
          "--quiet",
          "-v",
          "ON_ERROR_STOP=1",
          "--single-transaction",
          target.href,
        ],
        target,
        schema,
      );
    }
    return { legacy, target, start, end };
  }

  async close() {
    try {
      for (const name of this.owned.toReversed()) {
        await this.admin.query(`DROP DATABASE ${ident(name)} WITH (FORCE)`);
      }
    } finally {
      await this.admin.end();
    }
  }
}

export async function rows(db: Client, schema: string, table: string) {
  // The driver preserves bigint and numeric columns as decimal strings.
  return (
    await db.query<Record<string, unknown>>(
      `SELECT t.* FROM ${ident(schema)}.${ident(table)} t ORDER BY to_jsonb(t)`,
    )
  ).rows;
}

/** Check the entire physical inventory, including unexpected schemas and empty tables. */
export async function contents(db: Client, split: boolean) {
  const shared = Object.values(placement.shared);
  const network = [
    ...Object.values(placement.network),
    ...placement.networkJoinTables,
  ];
  const expected = split
    ? [
        ...shared.map((name) => ["shared", name]),
        ...["mainnet", "preprod"].flatMap((schema) =>
          network.map((name) => [schema, name]),
        ),
      ]
    : [...shared, ...network].map((name) => ["public", name]);
  const catalog = await db.query<{
    schema: string;
    name: string;
    kind: string;
  }>(`
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname <> 'information_schema' AND left(n.nspname,3) <> 'pg_'
      AND c.relkind IN ('r','p','v','m')
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid='pg_class'::regclass
        AND d.objid=c.oid AND d.deptype='e')
  `);
  const tables = catalog.rows.filter(
    ({ schema, name }) =>
      !(
        name === "_prisma_migrations" &&
        ["public", "shared", "mainnet", "preprod"].includes(schema)
      ) && !(schema === "public" && name === "sokosumi_network_placement"),
  );
  assert.deepEqual(
    tables.map((t) => [t.schema, t.name].join(".")).sort(),
    expected.map((pair) => pair.join(".")).sort(),
  );
  const populated: Record<string, Record<string, unknown>[]> = {};
  for (const { schema, name, kind } of tables) {
    if (kind === "v") continue;
    const records = await rows(db, schema, name);
    if (records.length) populated[`${schema}.${name}`] = records;
  }
  return populated;
}
