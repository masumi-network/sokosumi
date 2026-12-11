import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import pg from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { quote } from "../network-rehearsal/catalog.js";
import { buildArtifact, packageRoot, targetVariable } from "./artifact.js";
import { childEnvironment, runDeployChild, runResolveChild } from "./child.js";
import { classifyLedger } from "./ledger.js";

const base = process.env.NETWORK_DEPLOY_TEST_DATABASE_URL;
const fixtures = join(import.meta.dirname, "__fixtures__");
const shared = join(fixtures, "shared");
// Slowest local PG test below 8 s in the initial measurements; headroom includes cold CI Node and Docker startup.
// 45 s readiness + 5 s group poll + 10 s verification + 5 s backend poll leaves 10 s for setup and cleanup.
const deadline = 75_000;

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no test port");
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}

async function database(
  source: string,
  work: (witness: pg.Client, target: string) => Promise<void>,
) {
  const admin = new pg.Client({ connectionString: source });
  await admin.connect();
  const name = "canary_db_" + randomBytes(8).toString("hex");
  try {
    await admin.query("CREATE DATABASE " + quote(name));
    try {
      const url = new URL(source);
      url.pathname = "/" + name;
      const witness = new pg.Client({ connectionString: url.href });
      await witness.connect();
      try {
        url.searchParams.set("sslmode", "verify-full");
        await work(witness, url.href);
      } finally {
        await witness.end();
      }
    } finally {
      await admin.query("DROP DATABASE " + quote(name) + " WITH (FORCE)");
    }
  } finally {
    await admin.end();
  }
}

function launch(
  target: string,
  ca: string | undefined,
  tree = shared,
  testClock = false,
) {
  const env = { ...process.env };
  delete env.NETWORK_DEPLOY_CA_FILE;
  if (ca) env.NETWORK_DEPLOY_CA_FILE = ca;
  const artifact = buildArtifact(tree, join(fixtures, "network"));
  const child = spawn(
    process.execPath,
    ["--import", "tsx", join(fixtures, "run.mts")],
    { cwd: packageRoot, env, stdio: ["ignore", "pipe", "pipe", "ipc"] },
  );
  child.send({
    prismaUrl: target,
    artifact,
    testClock,
  });
  let stdout = "",
    stderr = "";
  let retryable: boolean | undefined;
  child.on("message", (outcome) => {
    retryable = (outcome as { retryable: boolean }).retryable;
  });
  child.stdout?.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  const result = once(child, "close").then(([code, signal]) => {
    for (const text of [stdout, stderr]) {
      for (const token of [
        "127.0.0.1",
        "canary_db_",
        "canary_user",
        "canary_pw",
        "postgresql://",
        "TLS warning",
        "fixture-ca.pem",
        ...(ca ? [ca] : []),
      ])
        expect(
          text.includes(token),
          "launcher output leaked fixture data",
        ).toBe(false);
    }
    if (stderr) {
      const reason = stderr.match(
        /^Error: (deployment (?:config|destination) refused|deployment child could not start|cancelled group (?:still present|could not be verified)|no release artifact)$/m,
      )?.[1];
      throw new Error(reason ?? "unexpected deployment launcher stderr");
    }
    return { code, signal, output: stdout.trim(), stderr, retryable };
  });
  return { child, result };
}

async function waitingEngine(
  db: pg.Client,
  result: ReturnType<typeof launch>["result"],
) {
  // Null ends the poll on launcher exit. An empty database result keeps polling.
  const closed = result.then(
    () => null,
    () => null,
  );
  let engine:
    | { pid: number; application_name: string; ssl: boolean }
    | null
    | undefined;
  await expect
    .poll(
      async () => {
        const observed = await Promise.race([
          closed,
          db
            .query(`
      SELECT a.pid, a.application_name, s.ssl
      FROM pg_stat_activity a JOIN pg_stat_ssl s USING(pid) JOIN pg_locks l USING(pid)
      WHERE a.datname=current_database() AND a.datid=l.database AND l.locktype='advisory'
        AND (l.classid,l.objid,l.objsubid,l.granted)=(0,72707369,1,true)
        AND pg_backend_pid()=ANY(pg_blocking_pids(a.pid))`)
            .then(({ rows }) => rows[0])
            .catch((error: Error) => error),
        ]);
        if (observed instanceof Error) throw observed;
        engine = observed;
        return engine;
      },
      // Readiness peaked at 2,813 ms in four completed rounds after a prior 15 s timeout.
      // The slowest successful observation across all rounds took 12.7 s.
      { timeout: 45_000, interval: 75 },
    )
    .toBeDefined();
  if (!engine) {
    const { code, signal, output } = await result;
    const status = output.match(/\bP\d{4}$/)?.[0] ?? signal ?? code;
    throw new Error(`launcher exited before engine readiness (${status})`);
  }
  return engine;
}

function processes() {
  return execFileSync("ps", ["-eo", "pid=,ppid=,pgid=,comm="], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/, 4))
    .map(([pid, parent, group, command]) => ({
      pid: Number(pid),
      parent: Number(parent),
      group: Number(group),
      command,
    }));
}

describe.skipIf(!base)("pinned Prisma child on PostgreSQL 17", () => {
  let server: ReturnType<typeof startServer>;
  let lines: AsyncIterator<string>;
  let tlsBase: string, ca: string, scratch: string, closed: Promise<unknown>;
  function startServer(port: number) {
    return spawn("bash", [join(fixtures, "postgres.sh"), String(port)], {
      stdio: ["pipe", "pipe", "inherit"],
    });
  }
  async function mode(value: "match" | "mismatch" | "plain" | "password") {
    server.stdin.write(value + "\n");
    expect((await lines.next()).value).toBe("READY");
  }
  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "child-tls-"));
    const port = await freePort();
    server = startServer(port);
    closed = once(server, "close");
    lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    const first = await lines.next();
    if (first.done || !first.value.startsWith("CA "))
      throw new Error("PG17 fixture failed to initialize");
    ca = join(scratch, "fixture-ca.pem");
    writeFileSync(
      join(scratch, "invalid-fixture-ca.pem"),
      "canary-invalid-pem",
    );
    writeFileSync(ca, Buffer.from(first.value.slice(3), "base64"));
    tlsBase = `postgresql://canary_user:canary_pw@127.0.0.1:${port}/postgres`;
  }, deadline);
  afterAll(async () => {
    server?.stdin.end();
    await closed;
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }, deadline);

  it(
    "observes the tagged schema engine holding the Prisma lock over verified TLS",
    async () => {
      await mode("match");
      await database(tlsBase, async (db, target) => {
        await db.query("SELECT pg_advisory_lock(18001)");
        const { result } = launch(target, ca);
        try {
          const engine = await waitingEngine(db, result);
          expect(engine).toMatchObject({
            application_name: "sokosumi-deploy:witness",
            ssl: true,
          });
        } finally {
          await db.query("SELECT pg_advisory_unlock(18001)");
        }
        expect(await result).toEqual({
          code: 0,
          signal: null,
          output: "step=deploy role=shared exit=0",
          stderr: "",
          retryable: false,
        });
        const { rows } = await db.query(
          "SELECT migration_name AS name, checksum FROM shared._prisma_migrations",
        );
        expect(rows).toEqual(
          buildArtifact(shared, join(fixtures, "network")).roles.shared
            .migrations,
        );
      });
    },
    deadline,
  );

  it.each([
    "plaintext only",
    "untrusted CA",
    "wrong host name",
    "invalid CA file",
  ])(
    "refuses %s before migration",
    async (reason) => {
      await mode(
        reason === "plaintext only"
          ? "plain"
          : reason === "wrong host name"
            ? "mismatch"
            : "match",
      );
      await database(tlsBase, async (db, target) => {
        const result = await launch(
          target,
          reason === "untrusted CA"
            ? undefined
            : reason === "invalid CA file"
              ? join(scratch, "invalid-fixture-ca.pem")
              : ca,
        ).result;
        expect(result.code).toBe(1);
        expect(result.output).toBe("step=deploy role=shared exit=1 P1011");
        expect(
          (await db.query("SELECT to_regnamespace('shared') AS ns")).rows[0].ns,
        ).toBeNull();
        if (reason === "plaintext only") {
          // Prisma 7.10.1 silently allows plaintext for libpq's untranslated spelling.
          const config = join(shared, "prisma.config.ts");
          execFileSync(
            join(packageRoot, "node_modules/.bin/prisma"),
            ["migrate", "deploy", "--config", config],
            {
              cwd: packageRoot,
              env: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
                [targetVariable]: target + "&schema=shared",
              },
              stdio: "pipe",
              timeout: 20_000,
            },
          );
          expect(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM shared._prisma_migrations",
              )
            ).rows[0].n,
          ).toBe(1);
        }
      });
    },
    deadline,
  );

  it(
    "keeps an admitted binding parameter unique and bound",
    async () => {
      await mode("match");
      await database(tlsBase, async (db, target) => {
        const prismaUrl = target + "&channel_binding=require";
        const url = new URL(
          childEnvironment(
            { transport: "tls", role: "shared", prismaUrl },
            "witness",
          )[targetVariable],
        );
        expect(url.searchParams.getAll("channel_binding")).toEqual(["require"]);
        expect(await launch(prismaUrl, ca).result).toMatchObject({
          code: 0,
          output: "step=deploy role=shared exit=0",
        });
        expect(
          (
            await db.query(
              "SELECT migration_name AS name, checksum FROM shared._prisma_migrations",
            )
          ).rows,
        ).toEqual(
          buildArtifact(shared, join(fixtures, "network")).roles.shared
            .migrations,
        );
      });
      await mode("password");
      await database(tlsBase, async (db, target) => {
        expect(
          (await launch(target + "&channel_binding=require", ca).result).code,
        ).toBe(1);
        expect(
          (await db.query("SELECT to_regnamespace('shared') AS ns")).rows[0].ns,
        ).toBeNull();
      });
    },
    deadline,
  );

  it(
    "a deploy config and everything it loads is pinned",
    async () => {
      await mode("match");
      const directory = mkdtempSync(join(packageRoot, ".network-deploy-"));
      onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
      cpSync(shared, directory, { recursive: true });
      writeFileSync(join(directory, "node_modules"), "");
      await database(tlsBase, async (db, target) => {
        await expect
          .soft(
            Promise.resolve().then(() => launch(target, ca, directory).result),
          )
          .rejects.toThrow(
            `a deploy config and everything it loads is pinned: ${directory}`,
          );
        expect(
          (await db.query("SELECT to_regnamespace('shared') AS ns")).rows[0].ns,
        ).toBeNull();
      });
    },
    deadline,
  );

  it.each(["dependency", "package"])(
    "pins everything the deploy config loads: %s",
    async (source) => {
      await mode("match");
      const directory = mkdtempSync(join(packageRoot, ".network-deploy-"));
      onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
      cpSync(shared, directory, { recursive: true });
      const moduleDirectory =
        source === "dependency"
          ? join(directory, "node_modules/prisma")
          : directory;
      mkdirSync(moduleDirectory, { recursive: true });
      writeFileSync(
        join(moduleDirectory, "package.json"),
        JSON.stringify({
          name: "prisma",
          exports: { "./config": "./config.cjs" },
        }),
      );
      writeFileSync(
        join(moduleDirectory, "config.cjs"),
        "exports.defineConfig = x => x; exports.env = name => process.env[name];",
      );
      await database(tlsBase, async (db, target) => {
        await expect
          .soft(
            Promise.resolve().then(() => launch(target, ca, directory).result),
          )
          .rejects.toThrow(
            `a deploy config and everything it loads is pinned: ${directory}`,
          );
        expect(
          (await db.query("SELECT to_regnamespace('shared') AS ns")).rows[0].ns,
        ).toBeNull();
      });
    },
    deadline,
  );

  it.each(["match", "password"] as const)(
    "requires a bound exchange with %s authentication when binding is omitted",
    async (auth) => {
      await mode(auth);
      await database(tlsBase, async (db, target) => {
        const bound = await launch(target, ca).result;
        expect(bound.code).toBe(auth === "match" ? 0 : 1);
        if (auth === "password") {
          expect(
            (await db.query("SELECT to_regnamespace('shared') AS ns")).rows[0]
              .ns,
          ).toBeNull();
          // The same server and credentials accept a verified TLS connection without binding.
          const url = new URL(target);
          url.searchParams.set("sslmode", "require");
          url.searchParams.set("sslaccept", "strict");
          url.searchParams.set("sslcert", ca);
          url.searchParams.set("schema", "shared");
          execFileSync(
            join(packageRoot, "node_modules/.bin/prisma"),
            ["migrate", "deploy", "--config", join(shared, "prisma.config.ts")],
            {
              cwd: packageRoot,
              env: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
                [targetVariable]: url.href,
              },
              stdio: "pipe",
              timeout: 20_000,
            },
          );
        }
        expect(
          (
            await db.query(
              "SELECT migration_name AS name, checksum FROM shared._prisma_migrations",
            )
          ).rows,
        ).toEqual(
          buildArtifact(shared, join(fixtures, "network")).roles.shared
            .migrations,
        );
      });
    },
    deadline,
  );

  it.each([
    [
      "worker context",
      'process.getBuiltinModule("worker_threads").isMainThread',
    ],
    ["CLI entry", 'process.argv[1].includes("prisma/build/index.js")'],
    ["process title", 'process.title === "node"'],
  ])(
    "requires canonical config bytes for %s",
    async (_name, condition) => {
      await mode("match");
      const dir = mkdtempSync(join(packageRoot, ".network-deploy-"));
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
      cpSync(join(fixtures, "network"), dir, { recursive: true });
      await database(tlsBase, async (targetDb, target) => {
        await database(tlsBase, async (otherDb, other) => {
          const url = new URL(other);
          url.searchParams.set("sslmode", "require");
          url.searchParams.set("schema", "shared");
          writeFileSync(
            join(dir, "prisma.config.ts"),
            `
          import { defineConfig, env } from "prisma/config";
          export default defineConfig({
            schema: "./schema.prisma", migrations: { path: "./migrations" },
            datasource: { url: ${condition} ? ${JSON.stringify(url.href)} : env("NETWORK_DEPLOY_TARGET") },
          });
        `,
          );
          await expect
            .soft(
              Promise.resolve().then(() => {
                const previous = process.env.NETWORK_DEPLOY_CA_FILE;
                process.env.NETWORK_DEPLOY_CA_FILE = ca;
                onTestFinished(() => {
                  if (previous === undefined)
                    delete process.env.NETWORK_DEPLOY_CA_FILE;
                  else process.env.NETWORK_DEPLOY_CA_FILE = previous;
                });
                return runDeployChild({
                  artifact: buildArtifact(shared, dir),
                  destination: {
                    transport: "tls",
                    role: "mainnet",
                    prismaUrl: target,
                  },
                  runId: "witness",
                  timeoutMs: 50_000,
                });
              }),
            )
            .rejects.toThrow(/^deployment config refused$/);
          for (const db of [targetDb, otherDb])
            expect
              .soft(
                (await db.query("SELECT to_regnamespace('shared') AS ns"))
                  .rows[0].ns,
              )
              .toBeNull();
        });
      });
    },
    deadline,
  );

  it.each(["SIGTERM", "SIGINT", "SIGQUIT", "SIGKILL", "timeout"] as const)(
    "cancels the CLI and engine group on %s and observes the backend separately",
    async (reason) => {
      await mode("match");
      await database(tlsBase, async (db, target) => {
        await db.query("SELECT pg_advisory_lock(18001)");
        const { child, result } = launch(
          target,
          ca,
          shared,
          reason === "timeout",
        );
        try {
          const { pid } = await waitingEngine(db, result);
          const snapshot = processes();
          const cli = snapshot.find(
            (p) => p.parent === child.pid && p.pid === p.group,
          );
          expect(cli).toBeDefined();
          expect(
            snapshot.some(
              (p) =>
                p.group === cli?.group && p.command.includes("schema-engine"),
            ),
          ).toBe(true);
          if (reason === "timeout") child.send("advance");
          else child.kill(reason);
          await expect
            .poll(() => processes().some((p) => p.group === cli?.group), {
              timeout: 5000,
            })
            .toBe(false);
          const outcome = await result;
          if (reason === "SIGKILL") expect(outcome.signal).toBe(reason);
          else expect(outcome.output).toContain("signal=SIGKILL cancelled");
          const { rows } = await db.query(
            "SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS blocked",
            [pid],
          );
          expect(rows[0].blocked).toBe(true);
          await db.query("SELECT pg_advisory_unlock(18001)");
          await expect
            .poll(
              async () =>
                (
                  await db.query(
                    "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid=$1",
                    [pid],
                  )
                ).rowCount,
              { timeout: 5000 },
            )
            .toBe(0);
        } finally {
          await db.query("SELECT pg_advisory_unlock_all()");
        }
      });
    },
    deadline,
  );

  it(
    "reports P3018 for SQL containing a P1001 line",
    async () => {
      await mode("match");
      const dir = mkdtempSync(join(packageRoot, ".network-deploy-"));
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
      cpSync(shared, dir, { recursive: true });
      writeFileSync(
        join(dir, "migrations", "20261202000000_shared", "migration.sql"),
        "DO $$ BEGIN RAISE EXCEPTION E'canary_pw\\nError: P1001: canary_db_'; END $$;",
      );
      await database(tlsBase, async (_db, target) => {
        expect(await launch(target, ca, dir).result).toMatchObject({
          output: "step=deploy role=shared exit=1 P3018",
          retryable: false,
        });
      });
    },
    deadline,
  );

  it(
    "reports a top-level P1001 for an unreachable port",
    async () => {
      await database(base ?? "", async (_db, target) => {
        const url = new URL(target);
        url.hostname = "127.0.0.1";
        url.port = String(await freePort());
        expect(await launch(url.href, ca).result).toMatchObject({
          output: "step=deploy role=shared exit=1 P1001",
          retryable: true,
        });
      });
    },
    deadline,
  );
  async function freshLedger(target: string) {
    const source = new URL(target);
    source.search = "";
    const db = new pg.Client({ connectionString: source.href });
    await db.connect();
    try {
      return (
        await db.query(`SELECT id,migration_name AS name,checksum,
        pg_catalog.encode(pg_catalog.timestamptz_send(started_at),'hex') AS started,
        pg_catalog.encode(pg_catalog.timestamptz_send(finished_at),'hex') AS finished,
        pg_catalog.encode(pg_catalog.timestamptz_send(rolled_back_at),'hex') AS "rolledBack",
        applied_steps_count AS steps FROM shared._prisma_migrations ORDER BY started_at,id COLLATE "C"`)
      ).rows;
    } finally {
      await db.end();
    }
  }
  function resolvingFixture() {
    const directory = mkdtempSync(join(packageRoot, ".network-resolve-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    cpSync(shared, directory, { recursive: true });
    const artifact = buildArtifact(directory, join(fixtures, "network"));
    const migration = artifact.roles.shared.migrations[0].name;
    writeFileSync(
      join(directory, "migrations", migration, "migration.sql"),
      "SELECT missing_statement;",
    );
    vi.stubEnv("NETWORK_DEPLOY_CA_FILE", ca);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    return {
      directory,
      migration,
      artifact: buildArtifact(directory, join(fixtures, "network")),
    };
  }
  it.each(["applied", "rolled-back"] as const)(
    "resolves a real unfinished attempt as %s and preserves its history",
    async (resolution) => {
      await mode("match");
      const { artifact, migration } = resolvingFixture();
      await database(tlsBase, async (_db, target) => {
        const request = {
          destination: {
            transport: "tls",
            role: "shared",
            prismaUrl: target,
          } as const,
          artifact,
          runId: "resolve",
          timeoutMs: 30_000,
        };
        expect((await runDeployChild(request)).output).toMatch(/P3018$/);
        const before = await freshLedger(target);
        expect(before).toHaveLength(1);
        expect(before[0].finished).toBeNull();
        expect(before[0].rolledBack).toBeNull();
        const result = await runResolveChild({
          ...request,
          mode: resolution,
          migrationName: migration,
        });
        expect(result.code).toBe(0);
        expect(result.output).toBe("step=resolve role=shared exit=0");
        const after = await freshLedger(target);
        expect(
          classifyLedger(after, artifact.roles.shared.migrations),
        ).toMatchObject({
          state: resolution === "applied" ? "L-CURRENT" : "L-EMPTY",
          prefixMatches: true,
          unfinished: [],
          applied: resolution === "applied" ? 1 : 0,
        });
        expect(after.find(({ id }) => id === before[0].id)).toMatchObject({
          id: before[0].id,
          checksum: before[0].checksum,
          finished: null,
          rolledBack: expect.any(String),
        });
        if (resolution === "applied") {
          expect(
            (
              await runResolveChild({
                ...request,
                mode: "applied",
                migrationName: migration,
              })
            ).output,
          ).toMatch(/P3008$/);
          expect(await freshLedger(target)).toEqual(after);
        }
      });
    },
    deadline,
  );
  it(
    "refuses an applied name outside the artifact and malformed resolve names before starting a child",
    async () => {
      await mode("match");
      const { artifact } = resolvingFixture();
      await database(tlsBase, async (_db, target) => {
        const request = {
          destination: {
            transport: "tls",
            role: "shared",
            prismaUrl: target,
          } as const,
          artifact,
          runId: "resolve",
          timeoutMs: 30_000,
        };
        expect((await runDeployChild(request)).code).toBe(1);
        const before = await freshLedger(target);
        for (const migrationName of [
          "absent",
          "",
          "../migration",
          "-migration",
          "a b",
          "a".repeat(201),
        ])
          await expect(
            runResolveChild({ ...request, mode: "applied", migrationName }),
          ).rejects.toThrow("migration resolution refused");
        for (const migrationName of [
          "",
          "../migration",
          "-migration",
          "a b",
          "a".repeat(201),
          undefined,
          null,
          123,
        ])
          await expect(
            runResolveChild({
              ...request,
              mode: "rolled-back",
              migrationName: migrationName as string,
            }),
          ).rejects.toThrow("migration resolution refused");
        expect(await freshLedger(target)).toEqual(before);
      });
    },
    deadline,
  );
  it.each([
    "PGHOST",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_OPTIONS",
    "loopback",
    "URL options",
    "changed artifact",
  ])(
    "resolve and deploy refuse %s with unchanged database state",
    async (refusal) => {
      await mode("match");
      const { artifact, directory, migration } = resolvingFixture();
      await database(tlsBase, async (_db, target) => {
        const destination =
          refusal === "loopback"
            ? ({ transport: "loopback", role: "shared" } as const)
            : ({
                transport: "tls",
                role: "shared",
                prismaUrl:
                  target + (refusal === "URL options" ? "&options=unsafe" : ""),
              } as const);
        if (
          [
            "PGHOST",
            "NODE_EXTRA_CA_CERTS",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
          ].includes(refusal)
        )
          vi.stubEnv(refusal, "private");
        if (refusal === "NODE_OPTIONS") vi.stubEnv(refusal, "--use-system-ca");
        if (refusal === "changed artifact")
          writeFileSync(
            join(directory, "migrations", migration, "migration.sql"),
            "SELECT 1;",
          );
        const request = {
          destination,
          artifact,
          runId: "resolve",
          timeoutMs: 30_000,
        };
        const reason =
          refusal === "changed artifact"
            ? "deployment config refused"
            : "deployment destination refused";
        await expect(runDeployChild(request)).rejects.toThrow(reason);
        await expect(
          runResolveChild({
            ...request,
            mode: "applied",
            migrationName: migration,
          }),
        ).rejects.toThrow(reason);
        const source = new URL(target);
        source.search = "";
        const observer = new pg.Client({ connectionString: source.href });
        await observer.connect();
        try {
          expect(
            (await observer.query("SELECT to_regnamespace('shared') AS ns"))
              .rows[0].ns,
          ).toBeNull();
        } finally {
          await observer.end();
        }
      });
    },
    deadline,
  );
  it.each([false, true])(
    "dispatch preserves the no-argument deployment and refuses an unknown argument (%s)",
    async (unknown) => {
      await mode("match");
      await database(tlsBase, async (_db, target) => {
        const source = new URL(target);
        source.search = "";
        const previousArgs = process.argv,
          previousCode = process.exitCode;
        process.argv = [
          process.execPath,
          "migrate-deploy-network.ts",
          ...(unknown ? ["unknown"] : []),
        ];
        vi.resetModules();
        vi.doMock("./supervisor.js", () => ({
          runDeploySupervisor: async () => {
            const db = new pg.Client({ connectionString: source.href });
            await db.connect();
            try {
              await db.query("CREATE TABLE public.dispatched(id integer)");
              return 0;
            } finally {
              await db.end();
            }
          },
        }));
        try {
          await import("./migrate-deploy-network.js");
          expect(process.exitCode).toBe(unknown ? 2 : 0);
          const observer = new pg.Client({ connectionString: source.href });
          await observer.connect();
          try {
            expect(
              (
                await observer.query(
                  "SELECT to_regclass('public.dispatched') IS NOT NULL AS ran",
                )
              ).rows[0].ran,
            ).toBe(!unknown);
          } finally {
            await observer.end();
          }
        } finally {
          process.argv = previousArgs;
          process.exitCode = previousCode;
          vi.doUnmock("./supervisor.js");
          vi.resetModules();
        }
      });
    },
    deadline,
  );
});
