import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MigrateDeployRun } from "./migrate-deploy-retry.js";
import {
  deployNetworkLayout,
  type NetworkDeployStep,
} from "./network-deploy.js";
import type { NetworkDeployEnv } from "./network-deploy-guard.js";

// Each test creates its own database inside this cluster and drops it.
// Run with NETWORK_DEPLOY_TEST_DATABASE_URL pointing at a disposable
// PostgreSQL database; the user must be allowed to create databases.
const adminUrl = process.env.NETWORK_DEPLOY_TEST_DATABASE_URL;
// A database migrated with `prisma:migrate:deploy` and split by
// `scripts/split-network-layout.sh`. It is only read: the test works in a copy.
const splitLayoutUrl =
  process.env.NETWORK_DEPLOY_SPLIT_LAYOUT_TEST_DATABASE_URL;

const packageDir = fileURLToPath(new URL("../../", import.meta.url));
const fixtures = `${packageDir}src/helpers/__fixtures__/network-deploy/`;
const sharedConfig = `${fixtures}shared/prisma.config.ts`;
const networkConfig = `${fixtures}network/prisma.config.ts`;
const bin = `${packageDir}node_modules/.bin`;

const SHARED_NAMES = [
  "20260101000000_shared_enum",
  "20260101000100_shared_table",
];
const NETWORK_NAMES = [
  "20260101000000_network_table",
  "20260101000100_network_column",
];
/** The fixture migration that waits while this lock is held. */
const STEP_LOCK = 1801;

const splitNames = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};

const steps: NetworkDeployStep[] = [
  {
    step: "shared",
    config: sharedConfig,
    migrationsDir: `${fixtures}shared/migrations`,
  },
  {
    step: "mainnet",
    config: networkConfig,
    migrationsDir: `${fixtures}network/migrations`,
  },
  {
    step: "preprod",
    config: networkConfig,
    migrationsDir: `${fixtures}network/migrations`,
  },
];

function withDatabase(url: string, database: string) {
  const next = new URL(url);
  next.pathname = `/${database}`;
  return next.toString();
}

function childEnv(url: string, names: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("DATABASE_") || key.startsWith("VERCEL"))
      delete env[key];
  }
  return {
    ...env,
    PATH: `${bin}:${env.PATH ?? ""}`,
    DATABASE_URL: url,
    DATABASE_URL_UNPOOLED: url,
    ...names,
  };
}

function settle(child: ChildProcess): Promise<MigrateDeployRun> {
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk;
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk;
  });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

/** The entry, as a deploy would run it. */
function startEntry(
  url: string,
  names: Record<string, string> = splitNames,
  options: { detached?: boolean } = {},
) {
  return spawn(
    `${bin}/tsx`,
    [
      "scripts/migrate-deploy-network.ts",
      "--shared-config",
      sharedConfig,
      "--network-config",
      networkConfig,
    ],
    {
      cwd: packageDir,
      env: childEnv(url, names),
      stdio: ["ignore", "pipe", "pipe"],
      detached: options.detached,
    },
  );
}

const runEntry = (url: string, names?: Record<string, string>) =>
  settle(startEntry(url, names));

/** One plain Prisma command against `schema`, outside the command under test. */
function prisma(url: string, schema: string, args: string[]) {
  const target = new URL(url);
  target.searchParams.set("schema", schema);
  return settle(
    spawn(`${bin}/prisma`, args, {
      cwd: packageDir,
      env: childEnv(target.toString(), {}),
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
}

async function withClient<T>(url: string, use: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

/** Every schema object and ledger row outside the system schemas. */
function catalogDigest(url: string) {
  return withClient(url, async (client) => {
    const { rows } = await client.query<{ catalog: unknown }>(`
      SELECT json_build_object(
        'schemas', (SELECT json_agg(nspname ORDER BY nspname COLLATE "C") FROM pg_namespace
          WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'),
        'relations', (SELECT json_agg(format('%s.%s:%s', n.nspname, c.relname, c.relkind)
            ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C")
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'),
        'columns', (SELECT json_agg(format('%s.%s.%s', table_schema, table_name, column_name)
            ORDER BY table_schema COLLATE "C", table_name COLLATE "C", column_name COLLATE "C")
          FROM information_schema.columns
          WHERE table_schema NOT LIKE 'pg\\_%' AND table_schema <> 'information_schema'),
        'types', (SELECT json_agg(format('%s.%s', n.nspname, t.typname)
            ORDER BY n.nspname COLLATE "C", t.typname COLLATE "C")
          FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
          WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema')
      ) AS catalog`);
    const ledgers: Record<string, unknown> = {};
    for (const schema of ["public", "shared", "mainnet", "preprod"]) {
      ledgers[schema] = await ledger(client, schema);
    }
    return JSON.stringify({ catalog: rows[0]?.catalog, ledgers });
  });
}

async function ledger(client: Client, schema: string) {
  const { rows: exists } = await client.query<{ present: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS present",
    [`"${schema}"._prisma_migrations`],
  );
  if (!exists[0]?.present) return null;
  const { rows } = await client.query<{
    migration_name: string;
    finished: boolean;
    rolled_back: boolean;
  }>(
    `SELECT migration_name, finished_at IS NOT NULL AS finished,
       rolled_back_at IS NOT NULL AS rolled_back, started_at
     FROM "${schema}"._prisma_migrations
     ORDER BY migration_name COLLATE "C", started_at`,
  );
  return rows;
}

/** Names of the finished, not rolled back rows of a schema's ledger. */
function appliedNames(url: string, schema: string) {
  return withClient(url, async (client) =>
    ((await ledger(client, schema)) ?? [])
      .filter((row) => row.finished && !row.rolled_back)
      .map((row) => row.migration_name),
  );
}

function schemaExists(url: string, schema: string) {
  return withClient(url, async (client) => {
    const { rows } = await client.query<{ present: boolean }>(
      "SELECT EXISTS (SELECT FROM pg_namespace WHERE nspname = $1) AS present",
      [schema],
    );
    return rows[0]?.present ?? false;
  });
}

function occurrences(text: string, part: string) {
  return text.split(part).length - 1;
}

/** Polls PostgreSQL until `read` is true; the reads are the signal. */
async function until(read: () => Promise<boolean>, what: string) {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    if (await read()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const failingRunStep = async (): Promise<MigrateDeployRun> => {
  throw new Error("no Prisma step may run");
};

async function runInProcess(
  url: string,
  options: {
    steps: NetworkDeployStep[];
    runStep?: (
      step: NetworkDeployStep,
      url: string,
    ) => Promise<MigrateDeployRun>;
    env?: NetworkDeployEnv;
  },
) {
  const log: string[] = [];
  const code = await deployNetworkLayout({
    env: options.env ?? { DATABASE_URL_UNPOOLED: url, ...splitNames },
    steps: options.steps,
    runStep: options.runStep ?? failingRunStep,
    connect: async (connectUrl) => {
      const client = new Client({ connectionString: connectUrl });
      await client.connect();
      return client;
    },
    wait: async () => undefined,
    log: (message) => log.push(message),
  });
  return { code, log };
}

describe.skipIf(!adminUrl)("network deploy on PostgreSQL", () => {
  let databaseName = "";
  let url = "";

  beforeEach(async () => {
    databaseName = `network_deploy_${randomUUID().replaceAll("-", "")}`;
    await withClient(adminUrl ?? "", (client) =>
      client.query(`CREATE DATABASE "${databaseName}"`),
    );
    url = withDatabase(adminUrl ?? "", databaseName);
  });

  afterEach(async () => {
    await withClient(adminUrl ?? "", (client) =>
      client.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`),
    );
  });

  it("deploys shared, then mainnet, then preprod on a fresh database, and a second run changes nothing", async () => {
    const first = await runEntry(url);
    expect(first.code, first.output).toBe(0);
    expect(await appliedNames(url, "shared")).toEqual(SHARED_NAMES);
    expect(await appliedNames(url, "mainnet")).toEqual(NETWORK_NAMES);
    expect(await appliedNames(url, "preprod")).toEqual(NETWORK_NAMES);
    expect(await schemaExists(url, "public")).toBe(true);
    expect(await withClient(url, (client) => ledger(client, "public"))).toBe(
      null,
    );

    const before = await catalogDigest(url);
    const second = await runEntry(url);
    expect(second.code, second.output).toBe(0);
    expect(occurrences(second.output, "No pending migrations")).toBe(3);
    expect(await catalogDigest(url)).toBe(before);
  }, 60_000);

  it("refuses a database in today's layout at row 3, before any write", async () => {
    const seeded = await prisma(url, "public", [
      "migrate",
      "deploy",
      "--config",
      sharedConfig,
    ]);
    expect(seeded.code, seeded.output).toBe(0);
    const before = await catalogDigest(url);

    const run = await runEntry(url);
    expect(run.code).toBe(1);
    expect(run.output).toContain("refused at row 3");
    expect(run.output).toContain('schema "shared"');
    expect(run.output).not.toContain("Prisma schema loaded");
    expect(await schemaExists(url, "shared")).toBe(false);
    expect(await catalogDigest(url)).toBe(before);

    // Today's names on today's layout: refused before connecting.
    const todays = await runEntry(url, {});
    expect(todays.code).toBe(1);
    expect(todays.output).toContain("refused at row 2");
    expect(todays.output).not.toContain("Prisma schema loaded");
    expect(await catalogDigest(url)).toBe(before);
  }, 60_000);

  it.each([
    ["a table", 'CREATE TABLE mainnet."Stray" (id int)'],
    ["only an enum type", "CREATE TYPE mainnet.\"Stray\" AS ENUM ('A')"],
  ])(
    "refuses a schema that holds %s and no ledger at row 4",
    async (_case, create) => {
      await withClient(url, async (client) => {
        await client.query("CREATE SCHEMA mainnet");
        await client.query(create);
      });
      const run = await runEntry(url);
      expect(run.code).toBe(1);
      expect(run.output).toContain("refused at row 4");
      expect(run.output).toContain('schema "mainnet"');
      expect(await withClient(url, (client) => ledger(client, "mainnet"))).toBe(
        null,
      );
      expect(await schemaExists(url, "preprod")).toBe(false);
    },
    60_000,
  );

  it("refuses a Network step when shared has no ledger, at row 5", async () => {
    const run = await runInProcess(url, { steps: steps.slice(1) });
    expect(run.code).toBe(1);
    expect(run.log).toHaveLength(1);
    expect(run.log[0]).toContain("refused at row 5");
    expect(run.log[0]).toContain('schema "mainnet"');
  });

  it("refuses a Network step when shared has a ledger but was not deployed in this run, at row 5", async () => {
    const seeded = await prisma(url, "shared", [
      "migrate",
      "deploy",
      "--config",
      sharedConfig,
    ]);
    expect(seeded.code, seeded.output).toBe(0);
    const run = await runInProcess(url, { steps: steps.slice(1) });
    expect(run.code).toBe(1);
    expect(run.log[0]).toContain("refused at row 5");
  }, 60_000);

  it("refuses at row 6 when the schema names are swapped after a deploy", async () => {
    const first = await runEntry(url);
    expect(first.code, first.output).toBe(0);
    const before = await catalogDigest(url);

    const run = await runEntry(url, {
      ...splitNames,
      DATABASE_SCHEMA_SHARED: "mainnet",
      DATABASE_SCHEMA_MAINNET: "shared",
    });
    expect(run.code).toBe(1);
    expect(run.output).toContain("refused at row 6");
    expect(run.output).toContain('schema "mainnet" (shared)');
    expect(run.output).toContain(NETWORK_NAMES[0]);
    expect(run.output).not.toContain("Prisma schema loaded");
    expect(await catalogDigest(url)).toBe(before);
  }, 60_000);

  it("reads the database again before each step", async () => {
    // Between the steps a migration of the shared set lands in Mainnet's
    // ledger: only a fresh read before the Mainnet step sees it.
    const run = await runInProcess(url, {
      steps,
      runStep: async (step, stepUrl) => {
        const result = await prisma(stepUrl.replace(/\?.*$/, ""), "shared", [
          "migrate",
          "deploy",
          "--config",
          step.config,
        ]);
        await withClient(url, async (client) => {
          await client.query("CREATE SCHEMA mainnet");
          await client.query(
            "CREATE TABLE mainnet._prisma_migrations (LIKE shared._prisma_migrations INCLUDING ALL)",
          );
          await client.query(
            "INSERT INTO mainnet._prisma_migrations SELECT * FROM shared._prisma_migrations",
          );
        });
        return result;
      },
    });
    expect(run.code).toBe(1);
    expect(run.log.at(-1)).toContain("refused at row 6");
    expect(run.log.at(-1)).toContain('schema "mainnet"');
  }, 60_000);

  it("reports Prisma's exit code for an unfinished ledger row and runs no later step (row 7)", async () => {
    const first = await runEntry(url);
    expect(first.code, first.output).toBe(0);
    await withClient(url, (client) =>
      client.query(
        "UPDATE mainnet._prisma_migrations SET finished_at = NULL WHERE migration_name = $1",
        [NETWORK_NAMES[1]],
      ),
    );
    const preprodBefore = await withClient(url, (client) =>
      ledger(client, "preprod"),
    );

    const run = await runEntry(url);
    expect(run.code).not.toBe(0);
    expect(run.output).toContain("P3009");
    expect(run.output).toContain(
      `has an unfinished migration recorded: ${NETWORK_NAMES[1]}`,
    );
    expect(run.output).toContain(
      "ran: shared; failed: mainnet; not run: preprod",
    );
    expect(
      await withClient(url, (client) => ledger(client, "preprod")),
    ).toEqual(preprodBefore);
  }, 60_000);

  describe("a deploy killed during a step (row 9)", () => {
    let locker: Client | undefined;

    afterEach(async () => {
      await locker?.end().catch(() => undefined);
      locker = undefined;
    });

    /** Starts the entry, holds it inside Mainnet's second migration, kills it. */
    async function killMidMainnet() {
      locker = new Client({ connectionString: url });
      await locker.connect();
      await locker.query("SELECT pg_advisory_lock($1)", [STEP_LOCK]);
      const child = startEntry(url, splitNames, { detached: true });
      const exited = settle(child);
      await until(async () => {
        const { rows } = await (locker as Client).query(
          "SELECT FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND NOT granted",
          [STEP_LOCK],
        );
        return rows.length > 0;
      }, "the Mainnet step to wait on the lock");
      // The process group: pnpm's tsx, the Prisma CLI and its schema engine.
      process.kill(-(child.pid as number), "SIGKILL");
      await exited;
      const { rows } = await (locker as Client).query<{ pid: number }>(
        "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()",
      );
      return rows.map((row) => row.pid);
    }

    function backendsGone(pids: number[]) {
      return until(async () => {
        const { rows } = await (locker as Client).query(
          "SELECT FROM pg_stat_activity WHERE pid = ANY($1::int[])",
          [pids],
        );
        return rows.length === 0;
      }, "the killed run's backends to end");
    }

    async function expectStoppedAtMainnet() {
      const run = await runEntry(url);
      expect(run.code).not.toBe(0);
      expect(run.output).toContain("P3009");
      expect(run.output).toContain(
        `has an unfinished migration recorded: ${NETWORK_NAMES[1]}`,
      );
      expect(run.output).toContain("not run: preprod");
      expect(await schemaExists(url, "preprod")).toBe(false);
    }

    it("stops at Prisma's P3009 after the kill, then completes once the operator resolves", async () => {
      const orphans = await killMidMainnet();
      expect(orphans.length).toBeGreaterThan(0);
      await locker?.query(
        "SELECT pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid",
        [orphans],
      );
      await backendsGone(orphans);
      await locker?.query("SELECT pg_advisory_unlock($1)", [STEP_LOCK]);

      expect(await appliedNames(url, "shared")).toEqual(SHARED_NAMES);
      expect(await appliedNames(url, "mainnet")).toEqual([NETWORK_NAMES[0]]);
      await expectStoppedAtMainnet();

      // The operator's step, never the command's: here the column is absent,
      // so the migration did not apply.
      const resolved = await prisma(url, "mainnet", [
        "migrate",
        "resolve",
        "--rolled-back",
        NETWORK_NAMES[1] as string,
        "--config",
        networkConfig,
      ]);
      expect(resolved.code, resolved.output).toBe(0);
      const run = await runEntry(url);
      expect(run.code, run.output).toBe(0);
      expect(await appliedNames(url, "shared")).toEqual(SHARED_NAMES);
      expect(await appliedNames(url, "mainnet")).toEqual(NETWORK_NAMES);
      expect(await appliedNames(url, "preprod")).toEqual(NETWORK_NAMES);
    }, 90_000);

    it("stops the same way when the killed run's backend outlives the kill", async () => {
      const orphans = await killMidMainnet();
      // Released while the killed run's backend is still waiting on it.
      await locker?.query("SELECT pg_advisory_unlock($1)", [STEP_LOCK]);
      await backendsGone(orphans);

      const mainnet = await withClient(url, (client) =>
        ledger(client, "mainnet"),
      );
      expect(
        mainnet?.map(({ migration_name, finished, rolled_back }) => ({
          migration_name,
          finished,
          rolled_back,
        })),
      ).toEqual([
        {
          migration_name: NETWORK_NAMES[0],
          finished: true,
          rolled_back: false,
        },
        {
          migration_name: NETWORK_NAMES[1],
          finished: false,
          rolled_back: false,
        },
      ]);
      // The statement after the wait did not run: the operator compares the
      // schema with the migration before resolving it either way.
      const columns = await withClient(url, async (client) =>
        (
          await client.query<{ column_name: string }>(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'mainnet' AND table_name = 'FixtureNetwork' ORDER BY column_name COLLATE \"C\"",
          )
        ).rows.map((row) => row.column_name),
      );
      expect(columns).toEqual(["id"]);
      const before = await catalogDigest(url);
      await expectStoppedAtMainnet();
      expect(await catalogDigest(url)).toBe(before);
    }, 90_000);

    it("completes after a run that stopped between steps, skipping the finished step through Prisma", async () => {
      // What a kill after the shared step and before Mainnet's leaves behind.
      const seeded = await prisma(url, "shared", [
        "migrate",
        "deploy",
        "--config",
        sharedConfig,
      ]);
      expect(seeded.code, seeded.output).toBe(0);
      const run = await runEntry(url);
      expect(run.code, run.output).toBe(0);
      expect(occurrences(run.output, "No pending migrations")).toBe(1);
      expect(await appliedNames(url, "shared")).toEqual(SHARED_NAMES);
      expect(await appliedNames(url, "mainnet")).toEqual(NETWORK_NAMES);
      expect(await appliedNames(url, "preprod")).toEqual(NETWORK_NAMES);
    }, 60_000);
  });
});

describe.skipIf(!splitLayoutUrl)("network deploy on CI's split layout", () => {
  function names() {
    const sourceUrl = splitLayoutUrl ?? "";
    const sourceName = decodeURIComponent(new URL(sourceUrl).pathname.slice(1));
    const copyName = `${sourceName}_network_deploy_copy`;
    return {
      sourceUrl,
      sourceName,
      copyName,
      maintenanceUrl: withDatabase(sourceUrl, "postgres"),
      copyUrl: withDatabase(sourceUrl, copyName),
    };
  }

  afterAll(async () => {
    const { maintenanceUrl, copyName } = names();
    await withClient(maintenanceUrl, (client) =>
      client.query(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`),
    );
  });

  it("refuses the moved tables at row 3, and at row 4 once the old ledger is gone", async () => {
    const { sourceUrl, sourceName, copyName, maintenanceUrl, copyUrl } =
      names();
    const sourceBefore = await catalogDigest(sourceUrl);
    await withClient(maintenanceUrl, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
      await client.query(
        `CREATE DATABASE "${copyName}" TEMPLATE "${sourceName}"`,
      );
    });

    const before = await catalogDigest(copyUrl);
    const withOldLedger = await runInProcess(copyUrl, { steps });
    expect(withOldLedger.code).toBe(1);
    expect(withOldLedger.log).toHaveLength(1);
    expect(withOldLedger.log[0]).toContain("refused at row 3");
    expect(withOldLedger.log[0]).toContain('schema "shared" (shared)');
    expect(await catalogDigest(copyUrl)).toBe(before);

    await withClient(copyUrl, (client) =>
      client.query("DROP TABLE public._prisma_migrations"),
    );
    const withoutOldLedger = await runInProcess(copyUrl, { steps });
    expect(withoutOldLedger.code).toBe(1);
    expect(withoutOldLedger.log).toHaveLength(1);
    expect(withoutOldLedger.log[0]).toContain("refused at row 4");
    expect(withoutOldLedger.log[0]).toContain('schema "shared" (shared)');
    // For the report: the counts row 4 printed on the real layout.
    console.info(withoutOldLedger.log[0]);

    expect(await catalogDigest(sourceUrl)).toBe(sourceBefore);
  }, 120_000);
});
