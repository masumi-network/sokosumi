import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  digest,
  mainnetCatalogPath,
  qualified,
  quote,
  RehearsalError,
} from "../network-rehearsal/catalog.js";
import { admitDestination } from "../network-rehearsal/destination.js";
import * as placementTable from "../network-rehearsal/placement.js";
import * as placement from "../network-rehearsal/placement-session.js";
import * as record from "../network-rehearsal/record.js";
import {
  buildArtifact,
  type DeployArtifact,
  packageRoot,
  type Role,
  roles,
} from "./artifact.js";
import { runDeployChild } from "./child.js";
import { runGuardedDeploy } from "./rebind-preview.js";
import { runDeploySupervisor } from "./supervisor.js";

const fixtures = join(import.meta.dirname, "__fixtures__");
const deadline = 75_000;
const hookDeadline = 120_000;
const next = "20261203000000_next";
const ledger = (role: Role | "public") => qualified(role, "_prisma_migrations");
const createTable = "CREATE TABLE applied(id integer PRIMARY KEY);";
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  try {
    await once(listener, "listening");
    const address = listener.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test listener.");
    return address.port;
  } finally {
    await new Promise<void>((done) => listener.close(() => done()));
  }
}

describe.skipIf(!process.env.NETWORK_DEPLOY_TEST_DATABASE_URL)(
  "three-schema deployment",
  () => {
    let server: ReturnType<typeof spawn>, closed: Promise<unknown>;
    let root: string, dir: string, port: number, ca: Buffer;
    let database: string, artifact: DeployArtifact;
    let admin: pg.Client, env: NodeJS.ProcessEnv;
    let lines: string[];

    async function connect(name: string) {
      const db = new pg.Client({
        database: name,
        host: "127.0.0.1",
        port,
        user: "canary_user",
        password: "canary_pw",
        ssl: { ca },
        connectionTimeoutMillis: 5000,
      });
      await db.connect();
      return db;
    }
    async function witness<T>(work: (db: pg.Client) => Promise<T>) {
      const db = await connect(database);
      try {
        return await work(db);
      } finally {
        await db.end();
      }
    }
    const sql = (statement: string, params?: unknown[]) =>
      witness((db) => db.query(statement, params));
    const destination = () => admitDestination("deploy", "shared", env);
    const run = (options?: Parameters<typeof runDeploySupervisor>[0]) =>
      runDeploySupervisor({
        artifact,
        env,
        log: (line) => lines.push(line),
        ...options,
      });
    const runGuarded = (options?: Parameters<typeof runGuardedDeploy>[0]) =>
      runGuardedDeploy({
        artifact,
        env,
        log: (line) => lines.push(line),
        ...options,
      });

    beforeAll(async () => {
      root = await mkdtemp(join(packageRoot, ".network-deploy-supervisor-"));
      port = await freePort();
      server = spawn("bash", [join(fixtures, "postgres.sh"), String(port)], {
        stdio: ["pipe", "pipe", "inherit"],
      });
      closed = once(server, "close");
      const output = createInterface({ input: server.stdout! })[
        Symbol.asyncIterator
      ]();
      const first = await output.next();
      if (first.done || !first.value.startsWith("CA "))
        throw new Error("Missing test CA.");
      ca = Buffer.from(first.value.slice(3), "base64");
      const cert = join(root, "ca.pem");
      await writeFile(cert, ca);
      vi.stubEnv("NETWORK_DEPLOY_CA_FILE", cert);
      server.stdin!.write("match\n");
      if ((await output.next()).value !== "READY")
        throw new Error("TLS fixture unavailable.");
      admin = await connect("postgres");
    }, hookDeadline);
    beforeEach(async () => {
      const name = "supervisor_" + randomUUID().replaceAll("-", "");
      await admin.query("CREATE DATABASE " + quote(name));
      database = name;
      env = {
        ...names,
        DATABASE_URL_UNPOOLED: `postgresql://canary_user:canary_pw@127.0.0.1:${port}/${name}?sslmode=verify-full&channel_binding=require`,
      };
      lines = [];
      vi.spyOn(console, "info").mockImplementation((...values) =>
        lines.push(values.join(" ")),
      );
      dir = await mkdtemp(join(root, "history-"));
      for (const kind of ["shared", "network"])
        await cp(join(fixtures, kind), join(dir, kind), { recursive: true });
      artifact = buildArtifact(join(dir, "shared"), join(dir, "network"));
    }, hookDeadline);
    afterEach(async () => {
      vi.restoreAllMocks();
      if (database)
        await admin.query("DROP DATABASE " + quote(database) + " WITH (FORCE)");
      const target = new URL(env.DATABASE_URL_UNPOOLED!);
      database = "";
      const output = lines.join("\n");
      expect(
        [
          target.hostname,
          target.username,
          target.password,
          target.pathname.slice(1),
        ].some((value) => output.includes(value)),
      ).toBe(false);
    }, hookDeadline);
    afterAll(async () => {
      await admin?.end();
      server?.stdin?.end();
      await closed;
      vi.unstubAllEnvs();
      if (root) await rm(root, { recursive: true, force: true });
    }, hookDeadline);

    async function history(
      shared: string | null = createTable,
      network: string | null = createTable,
    ) {
      for (const [kind, statement] of [
        ["shared", shared],
        ["network", network],
      ] as const) {
        if (!statement) continue;
        const path = join(dir, kind, "migrations", next);
        await mkdir(path);
        await writeFile(join(path, "migration.sql"), statement);
      }
      artifact = buildArtifact(join(dir, "shared"), join(dir, "network"));
    }
    async function layout(
      stage: "ready" | "pending" | "unrecorded" | "partial-pending" = "ready",
      endpointDigest?: string,
    ) {
      await witness(async (db) => {
        await db.query(
          "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
        );
        const target = endpointDigest ? { endpointDigest } : destination();
        const previous = await record.readPlacement(db, target);
        await db.query(`CREATE TABLE ${ledger("public")}(id varchar(36) PRIMARY KEY,
        checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL,
        logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(),
        applied_steps_count integer NOT NULL DEFAULT 0)`);
        for (const role of roles) {
          const first = artifact.roles[role].migrations[0];
          await db.query(`CREATE SCHEMA ${quote(role)}; CREATE TABLE ${ledger(role)} (LIKE ${ledger("public")} INCLUDING ALL);
          CREATE TABLE ${qualified(role, "sentinel")}(value text); INSERT INTO ${qualified(role, "sentinel")} VALUES ('preserved')`);
          await db.query(
            `INSERT INTO ${ledger(role)}(id,checksum,finished_at,migration_name) VALUES($1,$2,now(),$3)`,
            [randomUUID(), first.checksum, first.name],
          );
        }
        await db.query(
          `CREATE TABLE shared.sync_metadata(
            id text NOT NULL PRIMARY KEY,
            key text NOT NULL,
            "lastSyncedAt" timestamp(3) NOT NULL,
            "updatedAt" timestamp(3) NOT NULL,
            "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
            "cursorId" text
          );
          CREATE UNIQUE INDEX sync_metadata_key_key ON shared.sync_metadata(key)`,
        );
        if (stage !== "unrecorded") {
          const runId = randomUUID();
          await record.createRecord(db, target, previous, runId, {
            keys: [],
            path: mainnetCatalogPath,
            quoting: "off",
            indexes: [],
            functions: [],
          });
          if (stage === "ready" || stage === "partial-pending") {
            let revision = 0;
            const sealed =
              stage === "partial-pending"
                ? (["shared", "mainnet"] as const)
                : roles;
            for (const role of sealed) {
              const step = { destination: target, runId, role };
              await record.checkpoint(db, String(revision++), {
                ...step,
                artifact: artifact.digest,
                ledger: digest("fixture"),
              });
              await record.sealReceipt(db, String(revision++), step);
              await record.stepEnd(db, String(revision++), step);
            }
          }
        }
        await db.query("COMMIT");
      });
    }
    async function takeSnapshot() {
      return witness(async (db) => {
        const tables = (
          await db.query<{ name: string; schema: string; oid: string }>(
            `SELECT n.nspname AS schema, c.relname AS name, c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=ANY($1::text[]) AND c.relkind IN ('r','p') ORDER BY c.oid`,
            [["public", ...roles]],
          )
        ).rows;
        const contents = [];
        for (const { schema, name } of tables) {
          const data = await db.query(
            `SELECT pg_catalog.to_jsonb(t) AS row FROM ONLY ${qualified(schema, name)} t ORDER BY 1`,
          );
          contents.push(digest(JSON.stringify(data.rows)));
        }
        return digest(JSON.stringify([tables, contents]));
      });
    }
    const checkpointRole = async () =>
      (
        await sql(
          "SELECT payload->'checkpoint'->>'role' AS role FROM public.sokosumi_network_placement",
        )
      ).rows[0].role;
    const applied = async (role: Role) =>
      (
        await sql(
          `SELECT FROM ${ledger(role)} WHERE migration_name=$1 AND finished_at IS NOT NULL`,
          [next],
        )
      ).rowCount !== 0;
    async function unfinished(role: Role) {
      await sql(
        `INSERT INTO ${ledger(role)}(id, checksum, migration_name) VALUES($1,$2,$3)`,
        [randomUUID(), artifact.roles[role].migrations[1].checksum, next],
      );
    }
    async function pause(cursor: string | null) {
      await sql(
        'INSERT INTO shared.sync_metadata(id,key,"cursorId","lastSyncedAt","updatedAt") VALUES ($1,$2,$3,now(),now())',
        [randomUUID(), "network-pause:preprod", cursor],
      );
    }
    async function resetFence() {
      await sql(
        'INSERT INTO shared.sync_metadata(id,key,"lastSyncedAt","updatedAt") VALUES ($1,$2,now(),now())',
        [randomUUID(), "network-reset:preprod"],
      );
    }
    async function open(role: Role, endpointDigest?: string) {
      await witness(async (db) => {
        await db.query(
          "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
        );
        const target = endpointDigest ? { endpointDigest } : destination();
        const state = record.boundPlacement(
          await record.readPlacement(db, target),
        );
        await record.checkpoint(db, state.record.revision, {
          role,
          runId: randomUUID(),
          destination: target,
          artifact: artifact.digest,
          ledger: digest("prefix"),
        });
        await db.query("COMMIT");
      });
    }

    it(
      "refuses when PostgreSQL denies placement acquisition",
      async () => {
        await layout();
        const before = await takeSnapshot();
        await admin.query(
          "ALTER DATABASE " + quote(database) + " ALLOW_CONNECTIONS false",
        );
        try {
          expect(await run()).toBe(2);
          expect(lines).toContain(
            "step=shared status=refused placement refused",
          );
        } finally {
          await admin.query(
            "ALTER DATABASE " + quote(database) + " ALLOW_CONNECTIONS true",
          );
        }
        expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it.each([
      "old-public",
      "unrecorded",
      "pending",
      "swapped",
      "preprod drift",
      "replaced ledger",
      "open mainnet",
      "open preprod",
      "step",
    ])(
      "refuses %s placement before the first step",
      async (state) => {
        if (state !== "old-public")
          await layout(
            state === "unrecorded" || state === "pending" ? state : "ready",
          );
        if (state === "swapped")
          await sql(
            "ALTER SCHEMA mainnet RENAME TO temp; ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA temp RENAME TO preprod",
          );
        if (state === "preprod drift") {
          await pause("paused");
          await sql("CREATE TABLE preprod.extra(id integer)");
        }
        if (state === "replaced ledger")
          await sql(
            `ALTER TABLE ${ledger("mainnet")} RENAME TO prior; CREATE TABLE ${ledger("mainnet")} (LIKE mainnet.prior INCLUDING ALL)`,
          );
        if (state.startsWith("open") || state === "step")
          await open(state === "open preprod" ? "preprod" : "mainnet");
        if (state === "step")
          await sql("CREATE TABLE mainnet.extra(id integer)");
        const before = await takeSnapshot();
        expect(await run()).toBe(2);
        expect(lines[0]).toContain(
          state.startsWith("open") || state === "step"
            ? "reconcile"
            : "refused placement",
        );
        expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it(
      "applies the pending suffix and preserves the completed deployment on a second run",
      async () => {
        await layout();
        await history();
        expect(await run()).toBe(0);
        for (const role of roles) {
          expect(
            (
              await sql(
                `SELECT FROM ${ledger(role)} WHERE migration_name=$1 AND checksum=$2 AND finished_at IS NOT NULL`,
                [next, artifact.roles[role].migrations[1].checksum],
              )
            ).rowCount,
          ).toBe(1);
          expect(
            (await sql(`SELECT FROM ${qualified(role, "applied")}`)).rowCount,
          ).toBe(0);
        }
        expect(
          (await sql("SELECT FROM mainnet.sentinel WHERE value='preserved'"))
            .rowCount,
        ).toBe(1);
        expect(await checkpointRole()).toBeNull();
        const before = await takeSnapshot();
        expect(await run()).toBe(0);
        expect(await takeSnapshot()).toBe(before);
        expect(lines.join(" ")).not.toContain(database);
      },
      deadline,
    );

    it(
      "requires the shared migration to finish before either Network step",
      async () => {
        await layout();
        await history("SELECT 1 / 0;");
        expect(await run()).toBe(1);
        expect(await checkpointRole()).toBe("shared");
        for (const role of ["mainnet", "preprod"] as const) {
          expect(await applied(role)).toBe(false);
          expect(lines).toContain(`step=${role} status=not-run`);
        }
      },
      deadline,
    );

    it.each(["shared", "mainnet"] as const)(
      "stops at the first inadmissible ledger when %s is unfinished",
      async (role) => {
        await layout();
        await history();
        await unfinished(role);
        const before = await takeSnapshot();
        expect(await run()).toBe(role === "shared" ? 2 : 1);
        expect(await checkpointRole()).toBeNull();
        expect(await applied("shared")).toBe(role === "mainnet");
        for (const later of ["mainnet", "preprod"] as const) {
          expect(
            (
              await sql(
                `SELECT FROM ${ledger(later)} WHERE migration_name=$1`,
                [next],
              )
            ).rowCount,
          ).toBe(later === role ? 1 : 0);
          expect(await applied(later)).toBe(false);
        }
        if (role === "shared") expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it.each([
      "unfinished",
      "foreign",
      "checksum",
      "empty",
      "column",
      "contradictory",
    ])(
      "requires an admissible Mainnet ledger for %s history",
      async (kind) => {
        await layout();
        await history(null);
        const table = ledger("mainnet");
        const changes: Record<string, string> = {
          foreign: "UPDATE " + table + " SET migration_name='foreign'",
          checksum: "UPDATE " + table + " SET checksum=repeat('0',64)",
          empty: "DELETE FROM " + table,
          column: "ALTER TABLE " + table + " ALTER checksum TYPE text",
          contradictory: `INSERT INTO ${table}(id, checksum, migration_name, finished_at, rolled_back_at)
            SELECT pg_catalog.gen_random_uuid()::text, checksum, migration_name, now(), now() FROM ${table}`,
        };
        if (kind === "unfinished") await unfinished("mainnet");
        else await sql(changes[kind]);
        const before = await takeSnapshot();
        expect(await run()).toBe(2);
        const why: Record<string, string> = {
          unfinished: "L-UNFINISHED applied=1/2",
          foreign: "L-MISMATCH applied=1/2",
          checksum: "L-MISMATCH applied=1/2",
          empty: "L-EMPTY applied=0/2",
          column: "L-BAD applied=0/2",
          contradictory: "L-CORRUPT applied=1/2",
        };
        expect(lines).toContain(
          `step=mainnet status=refused ledger=${why[kind]}`,
        );
        expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it(
      "reports foreign rolled-back attempts with a current history",
      async () => {
        await layout();
        await sql(
          `INSERT INTO ${ledger("mainnet")}(id,checksum,migration_name,rolled_back_at) VALUES($1,$2,'foreign',now())`,
          [randomUUID(), digest("foreign")],
        );
        const before = await takeSnapshot();
        expect(await run()).toBe(0);
        expect(lines).toContain(
          "step=mainnet status=up-to-date rolled-back-foreign=1",
        );
        expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it.each(["rename", "replace", "move"])(
      "keeps the Mainnet checkpoint open after a table %s",
      async (kind) => {
        await layout();
        await pause("paused");
        await history(
          createTable,
          kind === "rename"
            ? "ALTER TABLE sentinel RENAME TO successor;"
            : kind === "replace"
              ? "DROP TABLE sentinel; CREATE TABLE sentinel(value text);"
              : "ALTER TABLE sentinel SET SCHEMA public;",
        );
        expect(await run()).toBe(1);
        expect(await applied("shared")).toBe(true);
        expect(await applied("mainnet")).toBe(true);
        expect(lines).toContain("step=preprod status=not-run");
        expect(lines).not.toContain("deployment outcome unknown");
        expect(await checkpointRole()).toBe("mainnet");
        expect(await applied("preprod")).toBe(false);
      },
      deadline,
    );

    it.each(["reset", "ledger", "child"])(
      "scopes a paused Preprod %s deferral to the completed Mainnet deployment",
      async (kind) => {
        await layout();
        await history(
          createTable,
          kind === "child"
            ? "SELECT 1 / CASE WHEN current_schema()='preprod' THEN 0 ELSE 1 END;"
            : createTable,
        );
        await pause("paused");
        if (kind === "reset") await resetFence();
        if (kind === "ledger") await unfinished("preprod");
        expect(await run()).toBe(0);
        expect(lines).toContain("step=preprod status=deferred");
        expect(await applied("shared")).toBe(true);
        expect(await applied("mainnet")).toBe(true);
        expect(await checkpointRole()).toBe(
          kind === "child" ? "preprod" : null,
        );
        expect(await applied("preprod")).toBe(false);
        if (kind === "child") {
          expect(await run()).toBe(2);
          expect(lines.join(" ")).toContain("reconcile");
        }
      },
      deadline,
    );

    it.each(["open", "missing", "null"])(
      "requires affirmative pause evidence when the reset fence is active and pause is %s",
      async (mode) => {
        await layout();
        await history(null);
        if (mode !== "missing") await pause(mode === "null" ? null : mode);
        await resetFence();
        expect(await run()).toBe(1);
        expect(await applied("mainnet")).toBe(true);
        expect(await applied("preprod")).toBe(false);
        expect(await checkpointRole()).toBeNull();
      },
      deadline,
    );

    it.each(["preprod", "mainnet", "both"])(
      "checks the scope of %s drift after Mainnet commits",
      async (scope) => {
        await layout();
        await history(null);
        await pause("paused");
        const original = record.readPlacement;
        let changed = false;
        vi.spyOn(record, "readPlacement").mockImplementation(
          async (db, target) => {
            if (
              !changed &&
              (await applied("mainnet")) &&
              (await checkpointRole()) === null
            ) {
              changed = true;
              if (scope !== "mainnet")
                await sql(
                  `ALTER TABLE ${ledger("preprod")} RENAME TO previous`,
                );
              if (scope !== "preprod")
                await sql("CREATE TABLE mainnet.extra(id integer)");
            }
            return original(db, target);
          },
        );
        expect(await run()).toBe(scope === "preprod" ? 0 : 1);
        expect(changed).toBe(true);
        expect(await applied("mainnet")).toBe(true);
        expect(await checkpointRole()).toBeNull();
      },
      deadline,
    );

    it(
      "fails with unknown outcome when a ledger read rejects on a live session",
      async () => {
        await layout();
        await history(null);
        await pause("paused");
        const id = (await sql(`SELECT id FROM ${ledger("preprod")}`)).rows[0]
          .id;
        const decode = pg.types.getTypeParser(pg.types.builtins.VARCHAR);
        pg.types.setTypeParser(pg.types.builtins.VARCHAR, (value: string) => {
          if (value === id) throw new Error("Row decoding failed.");
          return decode(value);
        });
        try {
          expect(await run()).toBe(1);
        } finally {
          pg.types.setTypeParser(pg.types.builtins.VARCHAR, decode);
        }
        expect(lines).toContain("deployment outcome unknown");
        expect(lines).toContain("step=preprod status=unknown");
        expect(await applied("mainnet")).toBe(true);
        expect(await applied("preprod")).toBe(false);
        expect(await checkpointRole()).toBeNull();
        expect((await sql("SELECT 1")).rowCount).toBe(1);
      },
      deadline,
    );

    it.each(["open", "paused"])(
      "defers a fenced Preprod retry with pause %s",
      async (cursor) => {
        await layout();
        await history(null);
        await pause(cursor);
        const refusedPort = await freePort();
        let first = true;
        expect(
          await run({
            child: async (args) => {
              if (
                args.destination.role !== "preprod" ||
                !first ||
                args.destination.transport !== "tls"
              )
                return runDeployChild(args);
              first = false;
              const url = new URL(args.destination.prismaUrl);
              url.port = String(refusedPort);
              return runDeployChild({
                ...args,
                destination: { ...args.destination, prismaUrl: url.href },
              });
            },
            delaysMs: [10],
            wait: async () => {
              await resetFence();
            },
          }),
        ).toBe(cursor === "paused" ? 0 : 1);
        expect(await applied("mainnet")).toBe(true);
        expect(await applied("preprod")).toBe(false);
        expect(lines).toContain("step=preprod status=deferred");
        expect(await checkpointRole()).toBe("preprod");
        expect(
          (
            await sql(
              `SELECT FROM ${ledger("preprod")} WHERE migration_name=$1`,
              [next],
            )
          ).rowCount,
        ).toBe(0);
      },
      deadline,
    );

    it(
      "excludes a second deploy during backoff and completes the first run",
      async () => {
        await layout();
        await history(createTable, null);
        const refusedPort = await freePort();
        let first = true;
        expect(
          await run({
            child: async (args) => {
              if (!first || args.destination.transport !== "tls")
                return runDeployChild(args);
              first = false;
              const url = new URL(args.destination.prismaUrl);
              url.port = String(refusedPort);
              return runDeployChild({
                ...args,
                destination: { ...args.destination, prismaUrl: url.href },
              });
            },
            delaysMs: [10],
            wait: async () => {
              const before = await takeSnapshot();
              expect(await run()).toBe(75);
              expect(await takeSnapshot()).toBe(before);
              expect(await checkpointRole()).toBe("shared");
              expect(await applied("shared")).toBe(false);
            },
          }),
        ).toBe(0);
        expect(await applied("shared")).toBe(true);
        expect(await checkpointRole()).toBeNull();
      },
      deadline,
    );

    it(
      "keeps a committed checkpoint open when the placement session ends during a running child",
      async () => {
        await layout();
        await history(
          "SELECT pg_catalog.pg_advisory_xact_lock(18003); " + createTable,
          null,
        );
        await witness(async (gate) => {
          await gate.query("SELECT pg_catalog.pg_advisory_lock(18003)");
          const supervisor = run();
          try {
            await expect
              .poll(
                async () =>
                  (
                    await sql(
                      "SELECT FROM pg_catalog.pg_locks WHERE database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()) AND objid=18003 AND NOT granted",
                    )
                  ).rowCount,
                { timeout: 30_000 },
              )
              .toBe(1);
            expect(await checkpointRole()).toBe("shared");
            expect(
              (
                await sql(
                  "SELECT pg_catalog.pg_terminate_backend(pid,5000) AS ended FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND application_name='network-rehearsal'",
                )
              ).rows.some(({ ended }) => ended),
            ).toBe(true);
          } finally {
            await gate.query("SELECT pg_catalog.pg_advisory_unlock(18003)");
            await supervisor;
          }
          expect(await supervisor).toBe(1);
        });
        expect(lines).toContain("deployment outcome unknown");
        expect(lines).toContain("step=shared status=unknown");
        expect(await checkpointRole()).toBe("shared");
        expect(await applied("shared")).toBe(true);
        expect(await applied("mainnet")).toBe(false);
        expect(await applied("preprod")).toBe(false);
        expect(await run()).toBe(2);
        expect(lines.join(" ")).toContain("reconcile");
      },
      deadline,
    );

    it(
      "rolls back an uncommitted checkpoint after session loss and permits the next deploy",
      async () => {
        await layout();
        await history(createTable, null);
        const checkpoint = record.checkpoint;
        let committed: string | null | undefined;
        let ended = false;
        vi.spyOn(record, "checkpoint").mockImplementation(async (...args) => {
          const result = await checkpoint(...args);
          committed = await checkpointRole();
          ended = (
            await sql(
              "SELECT pg_catalog.pg_terminate_backend(pid,5000) AS ended FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND application_name='network-rehearsal'",
            )
          ).rows.some(({ ended }) => ended);
          return result;
        });
        expect(await run()).toBe(1);
        expect(committed).toBeNull();
        expect(ended).toBe(true);
        expect(lines).toContain("deployment outcome unknown");
        expect(lines).toContain("step=shared status=unknown");
        expect(await checkpointRole()).toBeNull();
        expect(await applied("shared")).toBe(false);
        vi.restoreAllMocks();
        expect(await run()).toBe(0);
        expect(await applied("shared")).toBe(true);
        expect(await checkpointRole()).toBeNull();
      },
      deadline,
    );

    it(
      "reseals a table removal in the Network history and preserves the completed second run",
      async () => {
        await layout();
        await history(null, "DROP TABLE sentinel;");
        expect(await run()).toBe(0);
        expect(await applied("mainnet")).toBe(true);
        expect(await applied("preprod")).toBe(true);
        expect(
          (
            await sql(
              "SELECT to_regclass('mainnet.sentinel') IS NULL AND to_regclass('preprod.sentinel') IS NULL AS removed",
            )
          ).rows[0].removed,
        ).toBe(true);
        expect(await checkpointRole()).toBeNull();
        const before = await takeSnapshot();
        expect(await run()).toBe(0);
        expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it.each([
      "unchanged",
      "before backoff",
      "during backoff",
      "placement",
      "exhausted",
    ])(
      "rechecks the checkpoint and digest for %s P1001 state",
      async (mode) => {
        await layout();
        await history(createTable, null);
        const refusedPort = await freePort();
        const change = () =>
          sql(
            `INSERT INTO ${ledger("shared")}(id,checksum,migration_name,rolled_back_at) VALUES($1,$2,'foreign',now())`,
            [randomUUID(), digest("foreign")],
          );
        let first = true;
        const outcome = await run({
          child: async (args) => {
            if (
              (!first && mode !== "exhausted") ||
              args.destination.transport !== "tls"
            )
              return runDeployChild(args);
            first = false;
            const url = new URL(args.destination.prismaUrl);
            url.port = String(refusedPort);
            const result = await runDeployChild({
              ...args,
              destination: { ...args.destination, prismaUrl: url.href },
            });
            if (mode === "before backoff") await change();
            if (mode === "placement")
              await sql("CREATE TABLE mainnet.extra(id integer)");
            return result;
          },
          delaysMs: [10],
          wait: async () => {
            if (mode === "during backoff") await change();
          },
        });
        expect(outcome).toBe(mode === "unchanged" ? 0 : 1);
        expect(await applied("shared")).toBe(mode === "unchanged");
        expect(await checkpointRole()).toBe(
          mode === "unchanged" ? null : "shared",
        );
        if (mode === "exhausted") {
          const backoff = lines.findIndex((line) => line.includes("retry "));
          expect(
            lines.slice(backoff + 1).some((line) => line.includes("P1001")),
          ).toBe(true);
          expect(await applied("mainnet")).toBe(false);
          expect(lines).toContain("step=mainnet status=not-run");
        }
        expect(lines.some((line) => line.includes("retry "))).toBe(
          mode === "unchanged" ||
            mode === "during backoff" ||
            mode === "exhausted",
        );
      },
      deadline,
    );

    it.each(["unchanged", "table addition"])(
      "verifies ledger completion after a successful child with %s membership",
      async (mode) => {
        await layout();
        await history(null);
        const result = await run({
          child: async () => {
            if (mode === "table addition")
              await sql("CREATE TABLE mainnet.extra(id integer)");
            return { code: 0, signal: null, output: "", retryable: false };
          },
        });
        expect(result).toBe(1);
        expect(await checkpointRole()).toBe("mainnet");
        expect(await applied("preprod")).toBe(false);
      },
      deadline,
    );

    it.each([
      "committed checkpoint",
      "child",
      "closing transaction",
      "committed close",
    ])(
      "reports unknown outcome after losing the placement session at %s",
      async (stage) => {
        await layout();
        await history(null);
        const endSession = async () => {
          const result = await sql(
            "SELECT pg_catalog.pg_terminate_backend(pid,5000) AS ended FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND application_name='network-rehearsal'",
          );
          expect(result.rows.some(({ ended }) => ended)).toBe(true);
        };
        if (stage === "committed checkpoint") {
          const hold = placement.holdSchemas;
          vi.spyOn(placement, "holdSchemas").mockImplementation(
            async (db, step, work) => {
              await endSession();
              return hold(db, step, work);
            },
          );
        }
        if (stage === "closing transaction" || stage === "committed close") {
          const close = record.stepEnd;
          vi.spyOn(record, "stepEnd").mockImplementation(async (...args) => {
            const result = await close(...args);
            if (stage === "closing transaction") await endSession();
            else {
              const [db] = args;
              // Discard the driver's reply once an independent session sees the committed close.
              db.query = new Proxy(db.query, {
                async apply(query, self, params) {
                  const reply = await Reflect.apply(query, self, params);
                  if (
                    db.getTransactionStatus() === "I" &&
                    (await checkpointRole()) === null
                  ) {
                    await endSession();
                    throw new Error("Placement reply unavailable.");
                  }
                  return reply;
                },
              });
            }
            return result;
          });
        }
        const result = await run({
          child: async (args) => {
            if (stage === "child") await endSession();
            return runDeployChild(args);
          },
        });
        expect(result).toBe(1);
        expect(await applied("preprod")).toBe(false);
        expect(lines).toContain("deployment outcome unknown");
        vi.restoreAllMocks();
        if (stage === "committed close") {
          expect(await checkpointRole()).toBeNull();
          expect(await applied("mainnet")).toBe(true);
          expect(await run()).toBe(0);
          expect(lines).toContain("step=mainnet status=up-to-date");
          expect(await applied("preprod")).toBe(true);
        } else {
          expect(await checkpointRole()).toBe("mainnet");
          expect(await run()).toBe(2);
          expect(lines.join(" ")).toContain("reconcile");
        }
      },
      deadline,
    );

    it.each(["finishes", "is cancelled"])(
      "holds the schema and excludes another deploy until the waiting child %s",
      async (outcome) => {
        await layout();
        await history(
          null,
          "SELECT pg_catalog.pg_advisory_xact_lock(18002); " + createTable,
        );
        await witness(async (gate) => {
          await gate.query("SELECT pg_catalog.pg_advisory_lock(18002)");
          const supervisor = spawn(
            process.execPath,
            [
              "--import",
              "tsx",
              "--input-type=module",
              "-e",
              `import { runDeploySupervisor } from "./scripts/network-deploy/supervisor.ts";
             process.exitCode = await runDeploySupervisor({ artifact: JSON.parse(process.env.TEST_ARTIFACT) });`,
            ],
            {
              cwd: packageRoot,
              env: {
                ...process.env,
                ...env,
                TEST_ARTIFACT: JSON.stringify(artifact),
              },
              stdio: "ignore",
            },
          );
          const result = once(supervisor, "close");
          try {
            await expect
              .poll(
                async () =>
                  (
                    await sql(
                      "SELECT FROM pg_catalog.pg_locks WHERE database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()) AND objid=18002 AND NOT granted",
                    )
                  ).rowCount,
                { timeout: 30_000 },
              )
              .toBe(1);
            expect(await checkpointRole()).toBe("mainnet");
            const before = await takeSnapshot();
            let completed = false;
            const contender = run().finally(() => {
              completed = true;
            });
            try {
              await expect
                .poll(
                  async () =>
                    completed ||
                    Boolean(
                      (
                        await sql(
                          "SELECT FROM pg_catalog.pg_locks WHERE database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()) AND locktype='advisory' AND (classid,objid,objsubid)=(40,45,2) AND NOT granted",
                        )
                      ).rowCount,
                    ),
                  { timeout: 30_000 },
                )
                .toBe(true);
              expect(completed).toBe(true);
            } finally {
              if (!completed)
                await gate.query("SELECT pg_catalog.pg_advisory_unlock(18002)");
              await contender;
            }
            expect(await contender).toBe(75);
            expect(await takeSnapshot()).toBe(before);
            if (outcome === "is cancelled")
              await witness(async (renamer) => {
                await renamer.query("BEGIN");
                const pid = (
                  await renamer.query(
                    "SELECT pg_catalog.pg_backend_pid() AS pid",
                  )
                ).rows[0].pid;
                const rename = renamer.query(
                  "ALTER SCHEMA mainnet RENAME TO alternate",
                );
                try {
                  await expect
                    .poll(
                      async () =>
                        (
                          await sql(
                            "SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND locktype='object' AND NOT granted",
                            [pid],
                          )
                        ).rowCount,
                      { timeout: 10_000 },
                    )
                    .toBe(1);
                  const processTable = execFileSync(
                    "ps",
                    ["-eo", "ppid=,pid=,pgid="],
                    { encoding: "utf8" },
                  );
                  const cli = processTable
                    .trim()
                    .split("\n")
                    .map((line) => line.trim().split(/\s+/).map(Number))
                    .find(
                      ([parent, pid, group]) =>
                        parent === supervisor.pid && pid === group,
                    );
                  if (!cli) throw new Error("Missing deploy process group.");
                  supervisor.kill("SIGTERM");
                  expect(await result).toEqual([1, null]);
                  expect(() => process.kill(-cli[2], 0)).toThrowError(
                    expect.objectContaining({ code: "ESRCH" }),
                  );
                } finally {
                  await gate.query(
                    "SELECT pg_catalog.pg_advisory_unlock(18002)",
                  );
                  await rename;
                  await renamer.query("ROLLBACK");
                }
              });
          } finally {
            await gate.query("SELECT pg_catalog.pg_advisory_unlock_all()");
            await result;
          }
          expect(await result).toEqual([outcome === "finishes" ? 0 : 1, null]);
        });
        expect(await checkpointRole()).toBe(
          outcome === "finishes" ? null : "mainnet",
        );
        expect(await applied("preprod")).toBe(outcome === "finishes");
        if (outcome === "finishes") {
          const before = await takeSnapshot();
          expect(await run()).toBe(0);
          expect(await takeSnapshot()).toBe(before);
        }
      },
      deadline,
    );

    async function signalEntry(extra: NodeJS.ProcessEnv = {}) {
      const wrapper = `
        import { runGuardedDeploy as run } from ${JSON.stringify(new URL("./rebind-preview.ts", import.meta.url).href)};
        import { runDeployChild } from ${JSON.stringify(new URL("./child.ts", import.meta.url).href)};
        export async function runGuardedDeploy(options = {}) {
          options.signal?.addEventListener("abort", () => process.send("stopped"));
          let first = true;
          return run({ ...options, artifact: JSON.parse(process.env.TEST_ARTIFACT),
            ...(process.env.TEST_REFUSED_PORT ? { delaysMs: [600_000] } : {}),
            child: async (args) => {
              if (first && process.env.TEST_REFUSED_PORT) {
                first = false;
                const target = new URL(args.destination.prismaUrl);
                target.port = process.env.TEST_REFUSED_PORT;
                return runDeployChild({ ...args, destination: { ...args.destination, prismaUrl: target.href } });
              }
              return runDeployChild(args);
            },
            log: (line) => { console.info(line); if (line.includes("P1001")) process.send("backoff"); }
          });
        }
      `;
      const supervisorWrapper =
        "data:text/javascript," +
        encodeURIComponent(`
        import { runDeploySupervisor as run, printDeploySummary } from ${JSON.stringify(new URL("./supervisor.ts", import.meta.url).href)};
        export { printDeploySummary };
        export function runDeploySupervisor(options) { console.info("supervisor-started"); return run(options); }
      `);
      const child = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
        import { registerHooks } from "node:module";
        const supervisorWrapper = ${JSON.stringify(supervisorWrapper)};
        const wrapper = ${JSON.stringify("data:text/javascript," + encodeURIComponent(wrapper))};
        registerHooks({ resolve(specifier, context, next) {
          if (specifier === "./rebind-preview.js" && context.parentURL.endsWith("/migrate-deploy-network.ts"))
            return { url: wrapper, shortCircuit: true };
          if (specifier === "./supervisor.js" && context.parentURL.endsWith("/rebind-preview.ts"))
            return { url: supervisorWrapper, shortCircuit: true };
          return next(specifier, context);
        }});
        await import("./scripts/network-deploy/migrate-deploy-network.ts");
      `,
        ],
        {
          cwd: packageRoot,
          env: {
            ...process.env,
            ...env,
            TEST_ARTIFACT: JSON.stringify(artifact),
            ...extra,
          },
          stdio: ["ignore", "pipe", "pipe", "ipc"],
        },
      );
      const closed = once(child, "close");
      let output = "";
      child.stdout!.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr!.on("data", (chunk) => {
        output += chunk;
      });
      return {
        child,
        closed,
        output: () => output,
        message: () =>
          Promise.race([
            once(child, "message"),
            closed.then(() => {
              throw new Error("Entry ended before barrier: " + output);
            }),
          ]),
        cleanup: async () => {
          if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGKILL");
          await closed;
          lines.push(output);
        },
      };
    }

    it.each(["SIGTERM", "SIGINT"] as const)(
      "stops during P1001 backoff on %s with an open checkpoint and requires reconcile",
      async (signal) => {
        await layout();
        await history(createTable, null);
        const entry = await signalEntry({
          TEST_REFUSED_PORT: String(await freePort()),
        });
        onTestFinished(async () => {
          if (entry.child.exitCode === null && entry.child.signalCode === null)
            await entry.cleanup();
        });
        try {
          expect((await entry.message())[0]).toBe("backoff");
          entry.child.kill(signal);
          expect(await entry.closed).toEqual([1, null]);
          expect(entry.output()).toContain("deployment outcome unknown");
          expect(entry.output()).toContain("step=shared status=unknown");
          for (const role of ["mainnet", "preprod"])
            expect(entry.output()).toContain(`step=${role} status=not-run`);
          expect(await checkpointRole()).toBe("shared");
          expect(await applied("shared")).toBe(false);
          expect(await run()).toBe(2);
          expect(lines.join("\n")).toContain("reconcile");
        } finally {
          await entry.cleanup();
        }
      },
      deadline,
    );

    it.each(["SIGTERM", "SIGINT"] as const)(
      "stops a running child on %s and leaves its checkpoint open",
      async (signal) => {
        await layout();
        await history(
          "SELECT pg_catalog.pg_advisory_xact_lock(18056); " + createTable,
          null,
        );
        await witness(async (gate) => {
          await gate.query("SELECT pg_catalog.pg_advisory_lock(18056)");
          const entry = await signalEntry();
          try {
            await expect
              .poll(
                async () =>
                  (
                    await sql(
                      "SELECT FROM pg_catalog.pg_locks WHERE database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()) AND objid=18056 AND NOT granted",
                    )
                  ).rowCount,
                { timeout: 15_000 },
              )
              .toBe(1);
            entry.child.kill(signal);
            expect(await entry.closed).toEqual([1, null]);
            expect(entry.output()).toContain("deployment outcome unknown");
            expect(entry.output()).toContain("step=shared status=failed");
            for (const role of ["mainnet", "preprod"])
              expect(entry.output()).toContain(`step=${role} status=not-run`);
            expect(await checkpointRole()).toBe("shared");
            expect(await applied("shared")).toBe(false);
            expect(await run()).toBe(2);
            expect(lines.join("\n")).toContain("reconcile");
          } finally {
            await gate.query("SELECT pg_catalog.pg_advisory_unlock_all()");
            await entry.cleanup();
          }
        });
      },
      deadline,
    );

    it(
      "stops before the next role after shared finishes and leaves later roles not-run",
      async () => {
        await layout();
        await history();
        const stop = new AbortController();
        const end = record.stepEnd;
        vi.spyOn(record, "stepEnd").mockImplementation(async (...args) => {
          const result = await end(...args);
          if (args[2].role === "shared") stop.abort();
          return result;
        });
        expect(await run({ signal: stop.signal })).toBe(1);
        expect(
          lines.filter((line) => line === "deployment outcome unknown"),
        ).toEqual(["deployment outcome unknown"]);
        expect(lines).toContain("step=shared status=applied");
        for (const role of ["mainnet", "preprod"] as const) {
          expect(lines).toContain(`step=${role} status=not-run`);
          expect(await applied(role)).toBe(false);
        }
        expect(await checkpointRole()).toBeNull();
      },
      deadline,
    );

    it(
      "starts no child when stopped after opening the role checkpoint",
      async () => {
        await layout();
        await history(createTable, null);
        const stop = new AbortController();
        const checkpoint = record.checkpoint;
        vi.spyOn(record, "checkpoint").mockImplementation(async (...args) => {
          const result = await checkpoint(...args);
          if (args[2].role === "shared") stop.abort();
          return result;
        });
        const child = vi.fn(async () => ({
          code: 0,
          signal: null,
          output: "",
          retryable: false,
        }));
        expect(await run({ signal: stop.signal, child })).toBe(1);
        expect(child).not.toHaveBeenCalled();
        expect(await checkpointRole()).toBe("shared");
        expect(await applied("shared")).toBe(false);
        expect(lines).toEqual([
          "deployment outcome unknown",
          "step=shared status=unknown",
          "step=mainnet status=not-run",
          "step=preprod status=not-run",
        ]);
      },
      deadline,
    );

    it(
      "stops before the P1001 backoff wait when the retry log requests a stop",
      async () => {
        await layout();
        await history(createTable, null);
        const stop = new AbortController();
        const wait = vi.fn(async () => {});
        const child = vi.fn(async () => ({
          code: 1,
          signal: null,
          output: "",
          retryable: true,
        }));
        expect(
          await run({
            signal: stop.signal,
            child,
            wait,
            log: (line) => {
              lines.push(line);
              if (line.includes("P1001")) stop.abort();
            },
          }),
        ).toBe(1);
        expect(wait).not.toHaveBeenCalled();
        expect(child).toHaveBeenCalledTimes(1);
        expect(await checkpointRole()).toBe("shared");
        expect(lines).toContain("deployment outcome unknown");
      },
      deadline,
    );

    it.each(["commit", "second signal"] as const)(
      "stops during preview rebind with %s and never runs a role",
      async (outcome) => {
        const parent = digest(JSON.stringify(["parent.invalid", "5432"]));
        await layout("ready", parent);
        await history();
        await sql(`CREATE FUNCTION public.pause_rebind() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_catalog.set_config('lock_timeout', '0', true); PERFORM pg_catalog.pg_advisory_xact_lock(18055); RETURN NEW; END $$;
          CREATE TRIGGER pause_rebind AFTER INSERT ON shared.sync_metadata FOR EACH ROW EXECUTE FUNCTION public.pause_rebind()`);
        const before = await takeSnapshot();
        await witness(async (gate) => {
          await gate.query("SELECT pg_catalog.pg_advisory_lock(18055)");
          const entry = await signalEntry({
            NETWORK_PREVIEW_PARENT_DIGEST: parent,
          });
          try {
            await expect
              .poll(
                async () =>
                  (
                    await sql(
                      "SELECT FROM pg_catalog.pg_locks WHERE database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()) AND objid=18055 AND NOT granted",
                    )
                  ).rowCount,
                { timeout: 15_000 },
              )
              .toBe(1);
            const stopped = entry.message();
            entry.child.kill("SIGTERM");
            expect((await stopped)[0]).toBe("stopped");
            if (outcome === "second signal") {
              entry.child.kill("SIGINT");
              expect(await entry.closed).toEqual([1, null]);
            }
            await gate.query("SELECT pg_catalog.pg_advisory_unlock(18055)");
            expect(await entry.closed).toEqual([1, null]);
            if (outcome === "commit") {
              expect(entry.output()).not.toContain("supervisor-started");
              expect(entry.output()).toContain("rebound");
              expect(entry.output()).toContain("deployment outcome unknown");
              for (const role of roles)
                expect(entry.output()).toContain(`step=${role} status=not-run`);
              expect(
                (
                  await sql(
                    "SELECT payload->'bindings'->>'endpointDigest' = $1 AS bound FROM public.sokosumi_network_placement",
                    [destination().endpointDigest],
                  )
                ).rows[0].bound,
              ).toBe(true);
              expect(
                (
                  await sql(
                    `SELECT "cursorId" = 'paused' AS paused FROM shared.sync_metadata WHERE key='network-pause:preprod'`,
                  )
                ).rows[0].paused,
              ).toBe(true);
            } else expect(await takeSnapshot()).toBe(before);
            for (const role of roles) expect(await applied(role)).toBe(false);
            expect(await checkpointRole()).toBeNull();
          } finally {
            await gate.query("SELECT pg_catalog.pg_advisory_unlock_all()");
            await entry.cleanup();
          }
        });
      },
      deadline,
    );

    describe("preview copy rebind", () => {
      const parentDigest = digest(JSON.stringify(["parent.invalid", "5432"]));
      const otherDigest = digest(JSON.stringify(["other.invalid", "5432"]));
      const previewEnv = (
        parent: string = parentDigest,
        extra: Record<string, string | undefined> = {},
      ) => ({
        ...env,
        NETWORK_PREVIEW_PARENT_DIGEST: parent,
        ...extra,
      });
      const revision = async () =>
        (
          await sql(
            "SELECT revision::text AS revision, payload->'bindings'->>'endpointDigest' AS digest FROM public.sokosumi_network_placement",
          )
        ).rows[0] as { revision: string; digest: string };
      const pauseRow = async () =>
        (
          await sql(
            'SELECT key, "cursorId" FROM shared.sync_metadata WHERE key=$1',
            ["network-pause:preprod"],
          )
        ).rows;

      it.each(["missing", "open", "paused"] as const)(
        "rebinds a preview copy with Preprod pause %s, pauses Preprod, satisfies the supervisor, and writes nothing on the second run",
        async (initialPause) => {
          await layout("ready", parentDigest);
          if (initialPause !== "missing") await pause(initialPause);
          const beforeState = await witness(async (db) => {
            await db.query(
              "SET search_path=pg_catalog; SET row_security=off; BEGIN",
            );
            try {
              return await record.readPlacement(db, destination());
            } finally {
              await db.query("ROLLBACK");
            }
          });
          expect(beforeState).toEqual({
            state: "invalid",
            check: "binding endpointDigest",
          });

          const firstCode = await runGuarded({ env: previewEnv() });
          expect(firstCode).toBe(0);
          expect(lines).toEqual([
            "rebound",
            "step=shared status=up-to-date",
            "step=mainnet status=up-to-date",
            "step=preprod status=up-to-date",
          ]);
          const liveDigest = destination().endpointDigest;
          expect(lines.join("\n")).not.toContain(parentDigest);
          expect(lines.join("\n")).not.toContain(liveDigest);
          expect(await revision()).toEqual({
            revision: "10",
            digest: liveDigest,
          });
          expect(await pauseRow()).toEqual([
            { key: "network-pause:preprod", cursorId: "paused" },
          ]);

          const afterFirst = await takeSnapshot();
          const realRebind = record.rebindPreviewCopy;
          let versions:
            | {
                before: { placement: string; pause: string };
                after: { placement: string; pause: string };
              }
            | undefined;
          const rebindSpy = vi
            .spyOn(record, "rebindPreviewCopy")
            .mockImplementationOnce(async (db, input, target) => {
              const readVersions = async () =>
                (
                  await db.query<{ placement: string; pause: string }>(
                    `SELECT
                      (SELECT xmin::pg_catalog.text FROM public.sokosumi_network_placement) AS placement,
                      (SELECT xmin::pg_catalog.text FROM shared.sync_metadata WHERE key = $1) AS pause`,
                    ["network-pause:preprod"],
                  )
                ).rows[0];
              const before = await readVersions();
              const outcome = await realRebind(db, input, target);
              const after = await readVersions();
              versions = { before, after };
              return outcome;
            });
          lines = [];
          let secondCode: number;
          try {
            secondCode = await runGuarded({ env: previewEnv() });
          } finally {
            rebindSpy.mockRestore();
          }
          expect(secondCode).toBe(0);
          expect(lines).toEqual([
            "bound",
            "step=shared status=up-to-date",
            "step=mainnet status=up-to-date",
            "step=preprod status=up-to-date",
          ]);
          expect(versions).toBeDefined();
          expect(versions!.before.placement).toMatch(/^\d+$/);
          expect(versions!.before.pause).toMatch(/^\d+$/);
          expect(versions!.after).toEqual(versions!.before);
          expect(await revision()).toEqual({
            revision: "10",
            digest: liveDigest,
          });
          expect(await takeSnapshot()).toBe(afterFirst);
        },
        deadline,
      );

      it(
        "accepts newer production migrations on a preview copy, and refuses them outside one",
        async () => {
          await layout("ready", parentDigest);
          await sql(
            `INSERT INTO ${ledger("shared")}(id,checksum,finished_at,migration_name) VALUES($1,$2,now(),$3)`,
            [randomUUID(), digest("newer"), "29991231000000_newer"],
          );
          expect(await runGuarded({ env: previewEnv() })).toBe(0);
          expect(lines).toEqual([
            "rebound",
            "step=shared status=up-to-date newer=1",
            "step=mainnet status=up-to-date",
            "step=preprod status=up-to-date",
          ]);

          const before = await takeSnapshot();
          lines = [];
          expect(await run()).toBe(2);
          expect(lines).toEqual([
            "step=shared status=refused ledger=L-AHEAD applied=2/1",
            "step=mainnet status=not-run",
            "step=preprod status=not-run",
          ]);
          expect(await takeSnapshot()).toBe(before);
        },
        deadline,
      );

      it(
        "sends no rebind query and runs the supervisor unchanged when the variable is unset",
        async () => {
          await layout("ready", parentDigest);
          const beforeCopy = await takeSnapshot();
          expect(await runGuarded()).toBe(2);
          expect(lines[0]).toBe("step=shared status=refused placement");
          expect(await takeSnapshot()).toBe(beforeCopy);
          expect(await pauseRow()).toEqual([]);

          const freshDb = "supervisor_" + randomUUID().replaceAll("-", "");
          await admin.query("CREATE DATABASE " + quote(freshDb));
          try {
            const previousDb = database;
            const previousEnv = env;
            database = freshDb;
            env = {
              ...names,
              DATABASE_URL_UNPOOLED: env.DATABASE_URL_UNPOOLED!.replace(
                `/${previousDb}?`,
                `/${freshDb}?`,
              ),
            };
            await layout("ready");
            await pause("open");
            const beforeLive = await takeSnapshot();
            lines = [];
            expect(await runGuarded()).toBe(0);
            expect(lines).toEqual([
              "step=shared status=up-to-date",
              "step=mainnet status=up-to-date",
              "step=preprod status=up-to-date",
            ]);
            expect(await pauseRow()).toEqual([
              { key: "network-pause:preprod", cursorId: "open" },
            ]);
            expect(await takeSnapshot()).toBe(beforeLive);
            database = previousDb;
            env = previousEnv;
          } finally {
            await admin.query(
              "DROP DATABASE " + quote(freshDb) + " WITH (FORCE)",
            );
          }
        },
        deadline,
      );

      it(
        "refuses when the stored endpoint digest does not match the parent digest",
        async () => {
          await layout("ready", parentDigest);
          const before = await takeSnapshot();
          expect(await runGuarded({ env: previewEnv(otherDigest) })).toBe(2);
          expect(lines).toEqual(["refused"]);
          expect(await takeSnapshot()).toBe(before);
        },
        deadline,
      );

      it(
        "refuses when the live endpoint digest equals the parent digest",
        async () => {
          await layout("ready");
          const liveDigest = destination().endpointDigest;
          const before = await takeSnapshot();
          expect(await runGuarded({ env: previewEnv(liveDigest) })).toBe(2);
          expect(lines).toEqual(["refused"]);
          await witness(async (db) => {
            await db.query(
              "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
            );
            try {
              await expect(
                record.rebindPreviewCopy(
                  db,
                  { parentDigest: liveDigest },
                  destination(),
                ),
              ).rejects.toThrow("Destination matches parent endpoint.");
            } finally {
              await db.query("ROLLBACK");
            }
          });
          expect(await takeSnapshot()).toBe(before);
        },
        deadline,
      );

      it.each([
        "namespaces.mainnet",
        "membership.mainnet",
        "splitLedgerOids.mainnet",
        "ledgerOid",
      ] as const)(
        "refuses and writes nothing when %s differs alongside endpointDigest",
        async (kind) => {
          await layout("ready", parentDigest);
          if (kind === "namespaces.mainnet")
            await sql(
              "ALTER SCHEMA mainnet RENAME TO temp; CREATE SCHEMA mainnet; ALTER TABLE temp._prisma_migrations SET SCHEMA mainnet; ALTER TABLE temp.sentinel SET SCHEMA mainnet; DROP SCHEMA temp",
            );
          if (kind === "membership.mainnet")
            await sql("CREATE TABLE mainnet.extra(id integer)");
          if (kind === "splitLedgerOids.mainnet")
            await sql(
              `ALTER TABLE ${ledger("mainnet")} RENAME TO prior; CREATE TABLE ${ledger("mainnet")} (LIKE mainnet.prior INCLUDING ALL)`,
            );
          if (kind === "ledgerOid")
            await sql(
              `ALTER TABLE ${ledger("public")} RENAME TO prior; CREATE TABLE ${ledger("public")} (LIKE public.prior INCLUDING ALL)`,
            );
          const before = await takeSnapshot();
          expect(await runGuarded({ env: previewEnv() })).toBe(2);
          expect(lines).toEqual(["refused"]);
          expect(await takeSnapshot()).toBe(before);
        },
        deadline,
      );

      it.each(["open checkpoint", "partial pending receipt"] as const)(
        "refuses a preview copy with %s",
        async (kind) => {
          if (kind === "open checkpoint") {
            await layout("ready", parentDigest);
            await open("mainnet", parentDigest);
          } else {
            await layout("partial-pending", parentDigest);
          }
          const before = await takeSnapshot();
          expect(await runGuarded({ env: previewEnv() })).toBe(2);
          expect(lines).toEqual(["refused"]);
          expect(await takeSnapshot()).toBe(before);
        },
        deadline,
      );

      it.each(["old-public", "unrecorded-split"] as const)(
        "refuses %s without creating a placement table or writing anything",
        async (kind) => {
          if (kind === "unrecorded-split") await layout("unrecorded");
          const before = await takeSnapshot();
          expect(await runGuarded({ env: previewEnv() })).toBe(2);
          expect(lines).toEqual(["refused"]);
          expect(
            (
              await sql(
                "SELECT to_regclass('public.sokosumi_network_placement') IS NULL AS absent",
              )
            ).rows[0].absent,
          ).toBe(true);
          expect(await takeSnapshot()).toBe(before);
        },
        deadline,
      );

      it(
        "enforces the placement lock and rolls back atomically on refusal before or after writes",
        async () => {
          await layout("ready", parentDigest);
          await witness(async (holder) => {
            await holder.query("SELECT pg_catalog.pg_advisory_lock(40,45)");
            try {
              const before = await takeSnapshot();
              expect(await runGuarded({ env: previewEnv() })).toBe(75);
              expect(lines).toEqual(["busy"]);
              expect(await takeSnapshot()).toBe(before);
            } finally {
              await holder.query("SELECT pg_catalog.pg_advisory_unlock(40,45)");
            }
          });

          await witness(async (db) => {
            await db.query(
              "SET search_path=pg_catalog; SET row_security=off; BEGIN",
            );
            try {
              await expect(
                record.rebindPreviewCopy(db, { parentDigest }, destination()),
              ).rejects.toThrow("Placement lock and catalog path required.");
            } finally {
              await db.query("ROLLBACK");
            }
          });

          const beforeAfterPause = await takeSnapshot();
          const realBoundCounts = placementTable.boundCounts;
          let pauseWritten = false;
          const pauseCheckSpy = vi
            .spyOn(placementTable, "boundCounts")
            .mockImplementationOnce(async (db, relation, options) => {
              const counts = await realBoundCounts(db, relation, options);
              expect(counts).toEqual([{ key: null, count: 1 }]);
              pauseWritten = true;
              return [];
            });
          lines = [];
          try {
            expect(await runGuarded({ env: previewEnv() })).toBe(2);
          } finally {
            pauseCheckSpy.mockRestore();
          }
          expect(pauseWritten).toBe(true);
          expect(lines).toEqual(["refused"]);
          expect(await takeSnapshot()).toBe(beforeAfterPause);

          const beforeAfterWriter = await takeSnapshot();
          const realRebind = record.rebindPreviewCopy;
          let writerReturned = false;
          const afterWriterSpy = vi
            .spyOn(record, "rebindPreviewCopy")
            .mockImplementationOnce(async (db, input, target) => {
              const outcome = await realRebind(db, input, target);
              expect(outcome).toBe("rebound");
              writerReturned = true;
              throw new RehearsalError("Refusal before commit.");
            });
          lines = [];
          try {
            expect(await runGuarded({ env: previewEnv() })).toBe(2);
          } finally {
            afterWriterSpy.mockRestore();
          }
          expect(writerReturned).toBe(true);
          expect(lines).toEqual(["refused"]);
          expect(await takeSnapshot()).toBe(beforeAfterWriter);

          await sql("DROP INDEX shared.sync_metadata_key_key");
          const before = await takeSnapshot();
          lines = [];
          expect(await runGuarded({ env: previewEnv() })).toBe(2);
          expect(lines).toEqual(["refused"]);
          expect(await takeSnapshot()).toBe(before);
        },
        deadline,
      );
    });
  },
);
