import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { migrateDeployWithRetry } from "../../src/helpers/migrate-deploy-retry.js";
import { runDeployAttempt } from "../migrate-deploy.js";
import { qualified, quote } from "../network-rehearsal/catalog.js";
import { placementRecord } from "../network-rehearsal/placement.js";
import { refuseLegacyDeployOnPlacedDatabase } from "./legacy.js";

const execFileAsync = promisify(execFile);
const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const tsxBin = path.join(packageRoot, "node_modules/.bin/tsx");
const deployScript = path.join(packageRoot, "scripts/migrate-deploy.ts");

const base = process.env.NETWORK_DEPLOY_TEST_DATABASE_URL;
const deadline = 75_000;
const recordTable = qualified(placementRecord.schema, placementRecord.name);

describe.skipIf(!base)("legacy deploy refusal on PostgreSQL", () => {
  let admin: pg.Client;
  const clients = new Set<pg.Client>();
  const databases = new Set<string>();
  const roles = new Set<string>();

  async function createTestDatabase(): Promise<{
    name: string;
    db: pg.Client;
  }> {
    const name = `legacy_refusal_${randomBytes(8).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${quote(name)}`);
    databases.add(name);
    const db = await connectAs(name);
    return { name, db };
  }

  async function connectAs(
    databaseName: string,
    credentials?: { user: string; password: string },
  ): Promise<pg.Client> {
    const url = new URL(base!);
    url.pathname = `/${databaseName}`;
    if (credentials) {
      url.username = credentials.user;
      url.password = credentials.password;
    }
    const client = new pg.Client({ connectionString: url.href });
    await client.connect();
    clients.add(client);
    return client;
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: base });
    await admin.connect();
  }, deadline);

  afterEach(async () => {
    for (const client of clients) await client.end().catch(() => {});
    clients.clear();
    for (const name of databases) {
      await admin.query(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`);
      databases.delete(name);
    }
    for (const role of roles) {
      await admin.query(`DROP ROLE IF EXISTS ${quote(role)}`);
      roles.delete(role);
    }
  }, deadline);

  afterAll(async () => {
    if (admin) await admin.end();
  }, deadline);

  it(
    "returns on the legacy layout when no placement record exists in public",
    async () => {
      const { db } = await createTestDatabase();
      await db.query(`
        CREATE TABLE public.app_table (id int PRIMARY KEY);
        CREATE TABLE public._prisma_migrations (id text PRIMARY KEY);
      `);
      await expect(
        refuseLegacyDeployOnPlacedDatabase(db),
      ).resolves.toBeUndefined();
    },
    deadline,
  );

  it(
    "refuses when the placement record table exists in public, empty or populated",
    async () => {
      const { db } = await createTestDatabase();
      await db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
      await db.query(`INSERT INTO ${recordTable} VALUES (1)`);
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it.each([
    ["view", `CREATE VIEW ${recordTable} AS SELECT 1 AS id`],
    ["sequence", `CREATE SEQUENCE ${recordTable}`],
    [
      "partitioned table",
      `CREATE TABLE ${recordTable} (id int) PARTITION BY LIST (id)`,
    ],
  ])(
    "refuses when the placement record name in public is a %s",
    async (_kind, ddl) => {
      const { db } = await createTestDatabase();
      await db.query(ddl);
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it(
    "returns when the placement record name exists only in another schema",
    async () => {
      const { db } = await createTestDatabase();
      const other = qualified("shared", placementRecord.name);
      await db.query(`
        CREATE SCHEMA shared;
        CREATE TABLE ${other} (id int PRIMARY KEY);
      `);
      await expect(
        refuseLegacyDeployOnPlacedDatabase(db),
      ).resolves.toBeUndefined();
    },
    deadline,
  );

  it(
    "refuses when the session search_path excludes public",
    async () => {
      const { db } = await createTestDatabase();
      await db.query(`
        CREATE SCHEMA shared;
        CREATE TABLE ${recordTable} (id int PRIMARY KEY);
      `);
      await db.query("SET search_path TO shared");
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it(
    "refuses when the role search_path excludes public",
    async () => {
      const { name, db } = await createTestDatabase();
      await db.query(`
        CREATE SCHEMA shared;
        CREATE TABLE ${recordTable} (id int PRIMARY KEY);
      `);

      const role = `legacy_role_${randomBytes(6).toString("hex")}`;
      const password = randomBytes(16).toString("hex");
      await admin.query(
        `CREATE ROLE ${quote(role)} LOGIN PASSWORD '${password}'`,
      );
      roles.add(role);
      await admin.query(`ALTER ROLE ${quote(role)} SET search_path TO shared`);

      const roleDb = await connectAs(name, { user: role, password });
      const { rows } = await roleDb.query<{ search_path: string }>(
        "SHOW search_path",
      );
      expect(rows[0]?.search_path).toBe("shared");
      await expect(refuseLegacyDeployOnPlacedDatabase(roleDb)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it.each(["name", "oid"] as const)(
    "does not depend on the session search_path (%s)",
    async (typeName) => {
      const { name, db } = await createTestDatabase();
      await db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);

      const role = `legacy_role_${randomBytes(6).toString("hex")}`;
      const schema = `role_path_${randomBytes(6).toString("hex")}`;
      const password = randomBytes(16).toString("hex");
      await admin.query(
        `CREATE ROLE ${quote(role)} LOGIN PASSWORD '${password}'`,
      );
      roles.add(role);
      await db.query(
        `CREATE SCHEMA ${quote(schema)} AUTHORIZATION ${quote(role)}`,
      );

      const roleDb = await connectAs(name, { user: role, password });
      await roleDb.query(`
        CREATE FUNCTION ${quote(schema)}.cmp(${typeName}, ${typeName})
        RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT false';
        CREATE OPERATOR ${quote(schema)}.= (
          LEFTARG = ${typeName},
          RIGHTARG = ${typeName},
          FUNCTION = ${quote(schema)}.cmp
        );
      `);
      await roleDb.query(`SET search_path TO ${quote(schema)}, pg_catalog`);
      await expect(refuseLegacyDeployOnPlacedDatabase(roleDb)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it(
    "refuses when DATABASE_SCHEMA_* environment variables name public",
    async () => {
      vi.stubEnv("DATABASE_SCHEMA_SHARED", "public");
      vi.stubEnv("DATABASE_SCHEMA_MAINNET", "public");
      vi.stubEnv("DATABASE_SCHEMA_PREPROD", "public");
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });

      const { db } = await createTestDatabase();
      await db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
        /^legacy deploy refused: placed database$/,
      );
    },
    deadline,
  );

  it(
    "returns on split schemas when no placement record exists in public",
    async () => {
      const { db } = await createTestDatabase();
      await db.query(`
        CREATE SCHEMA shared;
        CREATE SCHEMA mainnet;
        CREATE SCHEMA preprod;
        CREATE TABLE shared.app_shared (id int PRIMARY KEY);
        CREATE TABLE mainnet.app_network (id int PRIMARY KEY);
        CREATE TABLE preprod.app_network (id int PRIMARY KEY);
      `);
      await expect(
        refuseLegacyDeployOnPlacedDatabase(db),
      ).resolves.toBeUndefined();
    },
    deadline,
  );

  function databaseUrl(
    databaseName: string,
    credentials?: { user: string; password: string },
  ): string {
    const url = new URL(base!);
    url.pathname = `/${databaseName}`;
    if (credentials) {
      url.username = credentials.user;
      url.password = credentials.password;
    }
    return url.href;
  }

  function createStubPrisma() {
    const dir = mkdtempSync(path.join(tmpdir(), "sokosumi-legacy-deploy-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const recordPath = path.join(dir, "invoked.json");
    const prismaPath = path.join(dir, "prisma");
    writeFileSync(
      prismaPath,
      `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
  argv: process.argv.slice(2),
  unpooled: process.env.DATABASE_URL_UNPOOLED ?? null,
  pooled: process.env.DATABASE_URL ?? null,
  marker: process.env.DEPLOY_ENV_MARKER ?? null,
}));
process.stdout.write("stub prisma stdout\\n");
process.stderr.write("stub prisma stderr\\n");
process.exit(Number(process.env.STUB_PRISMA_EXIT ?? "0"));
`,
    );
    chmodSync(prismaPath, 0o755);
    return { dir, recordPath };
  }

  async function runEntrySubprocess(
    stubDir: string,
    env: Record<string, string | undefined>,
    extraArgs: string[] = [],
  ) {
    try {
      const { stdout, stderr } = await execFileAsync(
        tsxBin,
        [deployScript, ...extraArgs],
        {
          cwd: packageRoot,
          env: {
            ...process.env,
            ...env,
            PATH: `${stubDir}${path.delimiter}${process.env.PATH ?? ""}`,
          },
          timeout: 30_000,
        },
      );
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failure = error as {
        code?: number | string;
        stdout?: string;
        stderr?: string;
      };
      return {
        code: typeof failure.code === "number" ? failure.code : 1,
        stdout: failure.stdout ?? "",
        stderr: failure.stderr ?? "",
      };
    }
  }

  async function closedLoopbackUrl(): Promise<string> {
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const url = new URL(base!);
    url.hostname = "127.0.0.1";
    url.port = String(port);
    return url.href;
  }

  async function otherBackendsOn(databaseName: string): Promise<number> {
    const { rows } = await admin.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM pg_catalog.pg_stat_activity
       WHERE datname = $1 AND pid <> pg_catalog.pg_backend_pid()`,
      [databaseName],
    );
    return Number(rows[0]?.count ?? "0");
  }

  it(
    "runs the Prisma child with today's arguments, env, and output when no placement record exists",
    async () => {
      const { name, db } = await createTestDatabase();
      await db.query(`
        CREATE TABLE public.app_table (id int PRIMARY KEY);
        CREATE TABLE public._prisma_migrations (id text PRIMARY KEY);
      `);
      await db.end();
      clients.delete(db);

      const { dir, recordPath } = createStubPrisma();
      const targetUrl = databaseUrl(name);
      const decoyUrl = databaseUrl("decoy_unused_database");
      const result = await runEntrySubprocess(
        dir,
        {
          DATABASE_URL_UNPOOLED: targetUrl,
          DATABASE_URL: decoyUrl,
          DEPLOY_ENV_MARKER: "preserved",
        },
        ["--schema", "prisma"],
      );

      expect(result.code).toBe(0);
      expect(result.stdout).toBe("stub prisma stdout\n");
      expect(result.stderr).toBe("stub prisma stderr\n");
      expect(result.stderr).not.toContain(
        "legacy deploy refused: placed database",
      );
      expect(result.stderr).not.toContain(
        "This database already uses the Network layout.",
      );
      expect(existsSync(recordPath)).toBe(true);
      expect(JSON.parse(readFileSync(recordPath, "utf8"))).toEqual({
        argv: ["migrate", "deploy", "--schema", "prisma"],
        unpooled: targetUrl,
        pooled: decoyUrl,
        marker: "preserved",
      });
      expect(await otherBackendsOn(name)).toBe(0);
    },
    deadline,
  );

  it(
    "exits non-zero without starting Prisma when the placement record exists",
    async () => {
      const { name, db } = await createTestDatabase();
      await db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await db.end();
      clients.delete(db);

      const { dir, recordPath } = createStubPrisma();
      const targetUrl = databaseUrl(name);
      const result = await runEntrySubprocess(dir, {
        DATABASE_URL_UNPOOLED: targetUrl,
        DATABASE_URL: "",
      });

      expect(result.code).not.toBe(0);
      expect(existsSync(recordPath)).toBe(false);
      expect(result.stderr.trim().split("\n")).toEqual([
        "legacy deploy refused: placed database",
        "This database already uses the Network layout. Merge main into this branch after the Network switch has merged, then deploy again.",
      ]);
      expect(result.stderr).not.toContain(name);
      expect(await otherBackendsOn(name)).toBe(0);

      // Also refuses when DATABASE_URL_UNPOOLED is empty and DATABASE_URL holds the placed database.
      const fallback = await runEntrySubprocess(dir, {
        DATABASE_URL_UNPOOLED: "",
        DATABASE_URL: targetUrl,
      });
      expect(fallback.code).not.toBe(0);
      expect(existsSync(recordPath)).toBe(false);
      expect(await otherBackendsOn(name)).toBe(0);
    },
    deadline,
  );

  it(
    "starts no child on a failed read, retries as today, and still refuses if the reachable database is placed",
    async () => {
      const unreachableUrl = await closedLoopbackUrl();
      const unplaced = await createTestDatabase();
      await unplaced.db.end();
      clients.delete(unplaced.db);
      const placed = await createTestDatabase();
      await placed.db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await placed.db.end();
      clients.delete(placed.db);

      vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
      });

      // Unreachable on every attempt: retries through the schedule, never starts Prisma.
      vi.stubEnv("DATABASE_URL_UNPOOLED", unreachableUrl);
      vi.stubEnv("DATABASE_URL", "");
      const neverRun = vi.fn(async () => ({ code: 0, output: "" }));
      const waits: number[] = [];
      const exhaustedCode = await migrateDeployWithRetry({
        run: () => runDeployAttempt(neverRun),
        wait: async (ms) => {
          waits.push(ms);
        },
        log: vi.fn(),
        delaysMs: [1, 2],
      });
      expect(exhaustedCode).toBe(1);
      expect(neverRun).not.toHaveBeenCalled();
      expect(waits).toEqual([1, 2]);

      // Unreachable first, then reachable unplaced database: retries once, then starts Prisma.
      let attempt = 0;
      const runAfterRecovery = vi.fn(async () => ({ code: 0, output: "ok" }));
      const recoveryWaits: number[] = [];
      const recoveredCode = await migrateDeployWithRetry({
        run: () => {
          attempt += 1;
          vi.stubEnv(
            "DATABASE_URL_UNPOOLED",
            attempt === 1 ? unreachableUrl : databaseUrl(unplaced.name),
          );
          return runDeployAttempt(runAfterRecovery);
        },
        wait: async (ms) => {
          recoveryWaits.push(ms);
        },
        log: vi.fn(),
        delaysMs: [1, 2],
      });
      expect(recoveredCode).toBe(0);
      expect(runAfterRecovery).toHaveBeenCalled();
      expect(recoveryWaits).toEqual([1]);

      // Unreachable first, then reachable placed database: retries once, then refuses with no child.
      attempt = 0;
      const runOnPlaced = vi.fn(async () => ({ code: 0, output: "" }));
      const placedWaits: number[] = [];
      const refusedCode = await migrateDeployWithRetry({
        run: () => {
          attempt += 1;
          vi.stubEnv(
            "DATABASE_URL_UNPOOLED",
            attempt === 1 ? unreachableUrl : databaseUrl(placed.name),
          );
          return runDeployAttempt(runOnPlaced);
        },
        wait: async (ms) => {
          placedWaits.push(ms);
        },
        log: vi.fn(),
        delaysMs: [1, 2],
      });
      expect(refusedCode).toBe(1);
      expect(runOnPlaced).not.toHaveBeenCalled();
      expect(placedWaits).toEqual([1]);
    },
    deadline,
  );

  it(
    "closes the placement client on every path against real PostgreSQL",
    async () => {
      const unplaced = await createTestDatabase();
      await unplaced.db.end();
      clients.delete(unplaced.db);
      const placed = await createTestDatabase();
      await placed.db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await placed.db.end();
      clients.delete(placed.db);

      const endSpy = vi.spyOn(pg.Client.prototype, "end");
      vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
      });

      // Unplaced: closed before Prisma begins.
      vi.stubEnv("DATABASE_URL_UNPOOLED", databaseUrl(unplaced.name));
      vi.stubEnv("DATABASE_URL", "");
      let activeDuringPrisma = -1;
      const unplacedResult = await runDeployAttempt(async () => {
        activeDuringPrisma = await otherBackendsOn(unplaced.name);
        return { code: 0, output: "" };
      });
      expect(unplacedResult.code).toBe(0);
      expect(activeDuringPrisma).toBe(0);
      expect(endSpy).toHaveBeenCalled();

      // Placed: closed on refusal.
      endSpy.mockClear();
      vi.stubEnv("DATABASE_URL_UNPOOLED", databaseUrl(placed.name));
      const placedResult = await runDeployAttempt(async () => ({
        code: 0,
        output: "",
      }));
      expect(placedResult.code).toBe(1);
      expect(await otherBackendsOn(placed.name)).toBe(0);
      expect(endSpy).toHaveBeenCalled();

      // Unreachable: closed on connect failure.
      endSpy.mockClear();
      vi.stubEnv("DATABASE_URL_UNPOOLED", await closedLoopbackUrl());
      const unreachableResult = await runDeployAttempt(async () => ({
        code: 0,
        output: "",
      }));
      expect(unreachableResult.code).toBe(1);
      expect(unreachableResult.retryable).toBe(true);
      expect(endSpy).toHaveBeenCalled();

      // Authentication failure: closed and not retried.
      endSpy.mockClear();
      vi.stubEnv(
        "DATABASE_URL_UNPOOLED",
        databaseUrl(unplaced.name, {
          user: "nonexistent_deploy_role",
          password: "wrong_password",
        }),
      );
      const authResult = await runDeployAttempt(async () => ({
        code: 0,
        output: "",
      }));
      expect(authResult.code).toBe(1);
      expect(authResult.retryable).toBe(false);
      expect(endSpy).toHaveBeenCalled();
    },
    deadline,
  );
});
