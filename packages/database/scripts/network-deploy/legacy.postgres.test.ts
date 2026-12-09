import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
import { placementRecord } from "../network-rehearsal/record.js";
import { refuseLegacyDeployOnPlacedDatabase } from "./legacy.js";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(
  fileURLToPath(new URL("../..", import.meta.url)),
);
const tsxBin = path.join(packageRoot, "node_modules/.bin/tsx");
const realPrismaBin = path.join(packageRoot, "node_modules/.bin/prisma");
const deployScript = path.join(packageRoot, "scripts/migrate-deploy.ts");

const base = process.env.NETWORK_DEPLOY_TEST_DATABASE_URL;
const deadline = 75_000;
const recordTable = qualified(placementRecord.schema, placementRecord.name);
const PLACED_LINES = [
  "legacy deploy refused: placed database",
  "This database already uses the Network layout. Merge main into this branch after the Network switch has merged, then deploy again.",
];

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
    databaseName: string | null,
    options?: {
      credentials?: { user: string; password: string };
      query?: Record<string, string>;
    },
  ): string {
    const url = new URL(base!);
    url.pathname = databaseName === null ? "" : `/${databaseName}`;
    if (options?.credentials) {
      url.username = options.credentials.user;
      url.password = options.credentials.password;
    }
    if (options?.query) {
      for (const [k, v] of Object.entries(options.query)) {
        url.searchParams.set(k, v);
      }
    }
    return url.href;
  }

  /**
   * Wrapper named `prisma`: delegates `db` commands to the real Prisma CLI
   * while recording `migrate` invocations without running full migrations.
   */
  function createDeployStubPrisma() {
    const dir = mkdtempSync(path.join(tmpdir(), "sokosumi-legacy-deploy-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const recordPath = path.join(dir, "invoked.json");
    const prismaPath = path.join(dir, "prisma");
    writeFileSync(
      prismaPath,
      `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
if (process.argv[2] === "db") {
  const res = spawnSync(${JSON.stringify(realPrismaBin)}, process.argv.slice(2), {
    stdio: "inherit",
    env: process.env,
  });
  process.exit(res.status ?? 1);
}
const sha = (v) => v == null ? null : createHash("sha256").update(v).digest("hex");
fs.writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  unpooledHash: sha(process.env.DATABASE_URL_UNPOOLED),
  pooledHash: sha(process.env.DATABASE_URL),
  marker: process.env.DEPLOY_ENV_MARKER ?? null,
  dotenvMarker: process.env.C7_DOTENV_MARKER ?? null,
}));
process.stdout.write("stub prisma stdout\\n");
process.stderr.write("stub prisma stderr\\n");
process.exit(Number(process.env.STUB_PRISMA_EXIT ?? "0"));
`,
    );
    chmodSync(prismaPath, 0o755);
    return { dir, recordPath };
  }

  /** Minimal package workspace with an empty migrations tree for real Prisma runs. */
  function createMinimalPrismaWorkspace(dotEnv?: string) {
    const dir = mkdtempSync(path.join(tmpdir(), "sokosumi-legacy-minimal-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    symlinkSync(
      path.join(packageRoot, "node_modules"),
      path.join(dir, "node_modules"),
    );
    symlinkSync(path.join(packageRoot, "src"), path.join(dir, "src"));
    cpSync(
      path.join(packageRoot, "prisma.config.ts"),
      path.join(dir, "prisma.config.ts"),
    );
    mkdirSync(path.join(dir, "prisma/migrations"), { recursive: true });
    writeFileSync(
      path.join(dir, "prisma/schema.prisma"),
      'datasource db {\n  provider = "postgresql"\n}\n',
    );
    if (dotEnv !== undefined) {
      writeFileSync(path.join(dir, ".env"), dotEnv);
    }
    return dir;
  }

  function cleanSubprocessEnv(
    extra: Record<string, string | undefined>,
    binFirst?: string,
  ) {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith("PG")) continue;
      if (k === "DATABASE_URL" || k === "DATABASE_URL_UNPOOLED") continue;
      if (k === "VERCEL" || k === "VERCEL_ENV") continue;
      if (v !== undefined) env[k] = v;
    }
    env.CHECKPOINT_DISABLE = "1";
    const basePath = `${path.join(packageRoot, "node_modules/.bin")}${path.delimiter}${env.PATH ?? ""}`;
    env.PATH = binFirst ? `${binFirst}${path.delimiter}${basePath}` : basePath;
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
    return env;
  }

  async function runEntrySubprocess(
    env: Record<string, string | undefined>,
    options?: {
      stubDir?: string;
      cwd?: string;
      extraArgs?: string[];
    },
  ) {
    try {
      const { stdout, stderr } = await execFileAsync(
        tsxBin,
        [deployScript, ...(options?.extraArgs ?? [])],
        {
          cwd: options?.cwd ?? packageRoot,
          env: cleanSubprocessEnv(env, options?.stubDir),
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

  async function runRawPrismaMigrateDeploy(
    env: Record<string, string | undefined>,
    cwd: string,
    extraArgs: string[] = [],
  ) {
    try {
      const { stdout, stderr } = await execFileAsync(
        realPrismaBin,
        ["migrate", "deploy", ...extraArgs],
        {
          cwd,
          env: cleanSubprocessEnv(env),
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

  async function hasTable(
    databaseName: string,
    tableName: string,
  ): Promise<boolean> {
    const client = await connectAs(databaseName);
    const { rows } = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = $1
       ) AS exists`,
      [tableName],
    );
    await client.end();
    clients.delete(client);
    return rows[0]?.exists ?? false;
  }

  it(
    "matches migrate deploy argv, env, output, and exit code with zero added bytes on an unplaced database",
    async () => {
      const { name, db } = await createTestDatabase();
      await db.end();
      clients.delete(db);

      const { dir, recordPath } = createDeployStubPrisma();
      const targetUrl = databaseUrl(name, { query: { schema: "public" } });
      const decoyUrl = databaseUrl("decoy_unused_database");

      const ok = await runEntrySubprocess(
        {
          DATABASE_URL_UNPOOLED: targetUrl,
          DATABASE_URL: decoyUrl,
          DEPLOY_ENV_MARKER: "preserved",
        },
        { stubDir: dir, extraArgs: ["--schema", "prisma"] },
      );

      expect(ok.code).toBe(0);
      expect(ok.stdout).toBe("stub prisma stdout\n");
      expect(ok.stderr).toBe("stub prisma stderr\n");
      expect(existsSync(recordPath)).toBe(true);
      const sha = (v: string) => createHash("sha256").update(v).digest("hex");
      expect(JSON.parse(readFileSync(recordPath, "utf8"))).toEqual({
        argv: ["migrate", "deploy", "--schema", "prisma"],
        cwd: packageRoot,
        unpooledHash: sha(targetUrl),
        pooledHash: sha(decoyUrl),
        marker: "preserved",
        dotenvMarker: null,
      });
      // The placement check itself never creates _prisma_migrations or leaves a session open.
      expect(await hasTable(name, "_prisma_migrations")).toBe(false);
      expect(await otherBackendsOn(name)).toBe(0);

      // Non-zero exit codes from migrate deploy pass through unchanged.
      const nonZero = await runEntrySubprocess(
        {
          DATABASE_URL_UNPOOLED: targetUrl,
          STUB_PRISMA_EXIT: "7",
        },
        { stubDir: dir },
      );
      expect(nonZero.code).toBe(7);
      expect(nonZero.stdout).toBe("stub prisma stdout\n");
      expect(nonZero.stderr).toBe("stub prisma stderr\n");

      // Real Prisma comparison: entry output and exit code equal raw `prisma migrate deploy`.
      const minimalDir = createMinimalPrismaWorkspace();
      const raw = await runRawPrismaMigrateDeploy(
        { DATABASE_URL_UNPOOLED: targetUrl },
        minimalDir,
      );
      await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${quote(name)}`);
      const entry = await runEntrySubprocess(
        { DATABASE_URL_UNPOOLED: targetUrl },
        { cwd: minimalDir },
      );
      expect(entry.code).toBe(0);
      expect(entry.code).toBe(raw.code);
      expect(entry.stdout).toBe(raw.stdout);
      expect(entry.stderr).toBe(raw.stderr);
      expect(await otherBackendsOn(name)).toBe(0);
    },
    deadline,
  );

  it(
    "exits 1 with the two refusal lines and never starts migrate deploy when placed",
    async () => {
      const { name, db } = await createTestDatabase();
      await db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await db.end();
      clients.delete(db);

      const { dir, recordPath } = createDeployStubPrisma();
      const targetUrl = databaseUrl(name);

      for (const env of [
        { DATABASE_URL_UNPOOLED: targetUrl, DATABASE_URL: "" },
        { DATABASE_URL_UNPOOLED: "", DATABASE_URL: targetUrl },
      ]) {
        const result = await runEntrySubprocess(env, { stubDir: dir });
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr.trim().split("\n")).toEqual(PLACED_LINES);
        expect(existsSync(recordPath)).toBe(false);
        expect(await otherBackendsOn(name)).toBe(0);
      }

      // View, sequence, and partitioned table are refused identically.
      for (const ddl of [
        `CREATE VIEW ${recordTable} AS SELECT 1 AS id`,
        `CREATE SEQUENCE ${recordTable}`,
        `CREATE TABLE ${recordTable} (id int) PARTITION BY LIST (id)`,
      ]) {
        const alt = await createTestDatabase();
        await alt.db.query(ddl);
        await alt.db.end();
        clients.delete(alt.db);
        const res = await runEntrySubprocess(
          { DATABASE_URL_UNPOOLED: databaseUrl(alt.name) },
          { stubDir: dir },
        );
        expect(res.code).toBe(1);
        expect(res.stderr.trim().split("\n")).toEqual(PLACED_LINES);
        expect(existsSync(recordPath)).toBe(false);
      }

      // Role search_path excluding public still refuses.
      const role = `legacy_entry_role_${randomBytes(6).toString("hex")}`;
      const password = randomBytes(16).toString("hex");
      await admin.query(
        `CREATE ROLE ${quote(role)} LOGIN PASSWORD '${password}'`,
      );
      roles.add(role);
      await admin.query(`ALTER ROLE ${quote(role)} SET search_path TO shared`);
      const roleRes = await runEntrySubprocess(
        {
          DATABASE_URL_UNPOOLED: databaseUrl(name, {
            credentials: { user: role, password },
          }),
        },
        { stubDir: dir },
      );
      expect(roleRes.code).toBe(1);
      expect(roleRes.stderr.trim().split("\n")).toEqual(PLACED_LINES);
      expect(existsSync(recordPath)).toBe(false);
    },
    deadline,
  );

  it(
    "starts no deploy child on a failed read, retries on P1001, and still refuses once placed",
    async () => {
      const unreachableUrl = await closedLoopbackUrl();
      const unplaced = await createTestDatabase();
      await unplaced.db.end();
      clients.delete(unplaced.db);
      const placed = await createTestDatabase();
      await placed.db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await placed.db.end();
      clients.delete(placed.db);

      const originalPath = process.env.PATH ?? "";
      vi.stubEnv(
        "PATH",
        `${path.join(packageRoot, "node_modules/.bin")}${path.delimiter}${originalPath}`,
      );
      vi.stubEnv("CHECKPOINT_DISABLE", "1");
      vi.spyOn(process.stderr, "write").mockReturnValue(true);
      vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
      });

      // Unreachable on every attempt: retries through the schedule, never starts deploy.
      vi.stubEnv("DATABASE_URL_UNPOOLED", unreachableUrl);
      vi.stubEnv("DATABASE_URL", "");
      const neverRun = vi.fn(async () => ({ code: 0, output: "" }));
      const waits: number[] = [];
      const exhaustedCode = await migrateDeployWithRetry({
        run: () => runDeployAttempt(undefined, neverRun),
        wait: async (ms) => {
          waits.push(ms);
        },
        log: vi.fn(),
        delaysMs: [1, 2],
      });
      expect(exhaustedCode).toBe(1);
      expect(neverRun).not.toHaveBeenCalled();
      expect(waits).toEqual([1, 2]);

      // Unreachable first, then reachable unplaced database: retries once, then starts deploy.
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
          return runDeployAttempt(undefined, runAfterRecovery);
        },
        wait: async (ms) => {
          recoveryWaits.push(ms);
        },
        log: vi.fn(),
        delaysMs: [1, 2],
      });
      expect(recoveredCode).toBe(0);
      expect(runAfterRecovery).toHaveBeenCalledTimes(1);
      expect(recoveryWaits).toEqual([1]);

      // Unreachable first, then reachable placed database: retries once, then refuses with no deploy.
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
          return runDeployAttempt(undefined, runOnPlaced);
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

      // Authentication failure: non-zero without retry or deploy child.
      vi.stubEnv(
        "DATABASE_URL_UNPOOLED",
        databaseUrl(unplaced.name, {
          credentials: {
            user: "nonexistent_deploy_role",
            password: "wrong_password",
          },
        }),
      );
      const runOnAuth = vi.fn(async () => ({ code: 0, output: "" }));
      const authWaits: number[] = [];
      const authCode = await migrateDeployWithRetry({
        run: () => runDeployAttempt(undefined, runOnAuth),
        wait: async (ms) => {
          authWaits.push(ms);
        },
        log: vi.fn(),
        delaysMs: [1, 2],
      });
      expect(authCode).toBe(1);
      expect(runOnAuth).not.toHaveBeenCalled();
      expect(authWaits).toEqual([]);
    },
    deadline,
  );

  it(
    "starts migrate deploy on a missing database (P1003) and refuses Preview without DATABASE_URL_UNPOOLED before any socket",
    async () => {
      const missingName = `legacy_missing_${randomBytes(6).toString("hex")}`;
      databases.add(missingName);
      const minimalDir = createMinimalPrismaWorkspace();
      const missingUrl = databaseUrl(missingName);

      const created = await runEntrySubprocess(
        { DATABASE_URL_UNPOOLED: missingUrl },
        { cwd: minimalDir },
      );
      expect(created.code).toBe(0);
      expect(created.stderr).not.toContain("P1003");
      const { rows } = await admin.query<{ exists: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1) AS exists",
        [missingName],
      );
      expect(rows[0]?.exists).toBe(true);

      // Vercel Preview without DATABASE_URL_UNPOOLED fails in prisma.config.ts before opening any socket.
      let tcpConnections = 0;
      const listener = createServer((socket) => {
        tcpConnections += 1;
        socket.destroy();
      });
      await new Promise<void>((resolve) =>
        listener.listen(0, "127.0.0.1", resolve),
      );
      onTestFinished(
        () => new Promise<void>((resolve) => listener.close(() => resolve())),
      );
      const address = listener.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const { dir, recordPath } = createDeployStubPrisma();
      const listenerUrl = new URL(base!);
      listenerUrl.hostname = "127.0.0.1";
      listenerUrl.port = String(port);

      const preview = await runEntrySubprocess(
        {
          VERCEL: "1",
          VERCEL_ENV: "preview",
          DATABASE_URL: listenerUrl.href,
          DATABASE_URL_UNPOOLED: "",
        },
        { stubDir: dir },
      );
      expect(preview.code).toBe(1);
      expect(tcpConnections).toBe(0);
      expect(existsSync(recordPath)).toBe(false);
      expect(preview.stderr).toContain(
        "Preview requires DATABASE_URL_UNPOOLED",
      );
    },
    deadline,
  );

  it(
    "checks the exact same database that migrate deploy targets across URL, PGDATABASE, and package .env cases",
    async () => {
      const unplaced = await createTestDatabase();
      await unplaced.db.end();
      clients.delete(unplaced.db);
      const placed = await createTestDatabase();
      await placed.db.query(`CREATE TABLE ${recordTable} (id int PRIMARY KEY)`);
      await placed.db.end();
      clients.delete(placed.db);

      const { dir, recordPath } = createDeployStubPrisma();

      // Both URLs set: DATABASE_URL_UNPOOLED wins over DATABASE_URL in both polarities.
      const unpooledWinsOk = await runEntrySubprocess(
        {
          DATABASE_URL_UNPOOLED: databaseUrl(unplaced.name),
          DATABASE_URL: databaseUrl(placed.name),
        },
        { stubDir: dir },
      );
      expect(unpooledWinsOk.code).toBe(0);
      expect(existsSync(recordPath)).toBe(true);
      rmSync(recordPath, { force: true });

      const unpooledWinsPlaced = await runEntrySubprocess(
        {
          DATABASE_URL_UNPOOLED: databaseUrl(placed.name),
          DATABASE_URL: databaseUrl(unplaced.name),
        },
        { stubDir: dir },
      );
      expect(unpooledWinsPlaced.code).toBe(1);
      expect(existsSync(recordPath)).toBe(false);
      expect(unpooledWinsPlaced.stderr.trim().split("\n")).toEqual(
        PLACED_LINES,
      );

      // URL without a database name with PGDATABASE naming a placed database: targets `postgres`, matching Prisma.
      const urlWithoutDb = databaseUrl(null, { query: { schema: "public" } });
      const noDbName = await runEntrySubprocess(
        {
          DATABASE_URL_UNPOOLED: urlWithoutDb,
          PGDATABASE: placed.name,
        },
        { stubDir: dir },
      );
      expect(noDbName.code).toBe(0);
      expect(existsSync(recordPath)).toBe(true);
      rmSync(recordPath, { force: true });

      // Package .env beside the package: loaded inside the Prisma child, never leaked into migrate child env.
      const dotEnvUnplaced = createMinimalPrismaWorkspace(
        `DATABASE_URL="${databaseUrl(unplaced.name)}"\nC7_DOTENV_MARKER="package_env"\n`,
      );
      const fromDotEnvOk = await runEntrySubprocess(
        {},
        { stubDir: dir, cwd: dotEnvUnplaced },
      );
      expect(fromDotEnvOk.code).toBe(0);
      expect(existsSync(recordPath)).toBe(true);
      expect(JSON.parse(readFileSync(recordPath, "utf8")).dotenvMarker).toBe(
        null,
      );
      rmSync(recordPath, { force: true });

      const dotEnvPlaced = createMinimalPrismaWorkspace(
        `DATABASE_URL="${databaseUrl(placed.name)}"\n`,
      );
      const fromDotEnvPlaced = await runEntrySubprocess(
        {},
        { stubDir: dir, cwd: dotEnvPlaced },
      );
      expect(fromDotEnvPlaced.code).toBe(1);
      expect(existsSync(recordPath)).toBe(false);
      expect(fromDotEnvPlaced.stderr.trim().split("\n")).toEqual(PLACED_LINES);
    },
    deadline,
  );

  it(
    "leaves zero check sessions open while migrate deploy runs",
    async () => {
      const unplaced = await createTestDatabase();
      await unplaced.db.end();
      clients.delete(unplaced.db);

      const originalPath = process.env.PATH ?? "";
      vi.stubEnv(
        "PATH",
        `${path.join(packageRoot, "node_modules/.bin")}${path.delimiter}${originalPath}`,
      );
      vi.stubEnv("CHECKPOINT_DISABLE", "1");
      vi.stubEnv("DATABASE_URL_UNPOOLED", databaseUrl(unplaced.name));
      vi.stubEnv("DATABASE_URL", "");
      onTestFinished(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
      });

      let activeDuringDeploy = -1;
      const result = await runDeployAttempt(undefined, async () => {
        activeDuringDeploy = await otherBackendsOn(unplaced.name);
        return { code: 0, output: "" };
      });

      expect(result.code).toBe(0);
      expect(activeDuringDeploy).toBe(0);
      expect(await otherBackendsOn(unplaced.name)).toBe(0);
    },
    deadline,
  );
});
