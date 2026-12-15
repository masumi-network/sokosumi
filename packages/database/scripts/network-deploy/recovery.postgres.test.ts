import { spawn } from "node:child_process";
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
  vi,
} from "vitest";
import {
  digest,
  mainnetCatalogPath,
  qualified,
  quote,
} from "../network-rehearsal/catalog.js";
import { admitDestination } from "../network-rehearsal/destination.js";
import * as record from "../network-rehearsal/record.js";
import {
  buildArtifact,
  type DeployArtifact,
  packageRoot,
  type Role,
  roles,
} from "./artifact.js";
import { runResolveChild } from "./child.js";
import { inspectLedger } from "./ledger.js";
import { runReconcile } from "./recovery.js";
import { runDeploySupervisor } from "./supervisor.js";

const fixtures = join(import.meta.dirname, "__fixtures__");
const deadline = 75_000;
const hookDeadline = 120_000;
const next = "20261203000000_next";
const later = "20261204000000_later";
const first = "20261202000000_network";
const ledger = (role: Role | "public") => qualified(role, "_prisma_migrations");
const createTable = "CREATE TABLE applied(id integer PRIMARY KEY);";
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const placementSession =
  "SELECT pg_catalog.pg_terminate_backend(pid,5000) AS ended FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND application_name='network-rehearsal'";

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
  "operator reconcile",
  () => {
    let server: ReturnType<typeof spawn>, closed: Promise<unknown>;
    let root: string, dir: string, port: number, ca: Buffer;
    let database: string, artifact: DeployArtifact;
    let admin: pg.Client, env: NodeJS.ProcessEnv;
    let lines: string[];

    async function connect(name: string, application?: string) {
      const db = new pg.Client({
        database: name,
        host: "127.0.0.1",
        port,
        user: "canary_user",
        password: "canary_pw",
        ssl: { ca },
        application_name: application,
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
    const reconcile = (
      args: string[],
      options?: Parameters<typeof runReconcile>[1],
    ) =>
      runReconcile(args, {
        artifact,
        env,
        log: (line) => lines.push(line),
        ...options,
      });
    const deploy = () =>
      runDeploySupervisor({ artifact, env, log: (line) => lines.push(line) });

    beforeAll(async () => {
      root = await mkdtemp(join(packageRoot, ".network-deploy-recovery-"));
      port = await freePort();
      server = spawn("bash", [join(fixtures, "postgres.sh"), String(port)], {
        stdio: ["pipe", "pipe", "inherit"],
      });
      closed = once(server, "close");
      const output = createInterface({ input: server.stdout! })[
        Symbol.asyncIterator
      ]();
      const head = await output.next();
      if (head.done || !head.value.startsWith("CA "))
        throw new Error("Missing test CA.");
      ca = Buffer.from(head.value.slice(3), "base64");
      const cert = join(root, "ca.pem");
      await writeFile(cert, ca);
      vi.stubEnv("NETWORK_DEPLOY_CA_FILE", cert);
      server.stdin!.write("match\n");
      if ((await output.next()).value !== "READY")
        throw new Error("TLS fixture unavailable.");
      admin = await connect("postgres");
    }, hookDeadline);
    beforeEach(async () => {
      const name = "recovery_" + randomUUID().replaceAll("-", "");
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

    async function migration(
      kind: "shared" | "network",
      name: string,
      body: string,
    ) {
      const path = join(dir, kind, "migrations", name);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "migration.sql"), body);
      artifact = buildArtifact(join(dir, "shared"), join(dir, "network"));
    }
    async function placed<T>(work: (db: pg.Client) => Promise<T>) {
      return witness(async (db) => {
        await db.query(
          "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
        );
        const value = await work(db);
        await db.query("COMMIT");
        return value;
      });
    }
    async function layout(
      stage: "ready" | "pending" | "unrecorded" = "ready",
      absent?: Role,
    ) {
      await placed(async (db) => {
        const target = destination();
        const previous = await record.readPlacement(db, target);
        await db.query(`CREATE TABLE ${ledger("public")}(id varchar(36) PRIMARY KEY,
        checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL,
        logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(),
        applied_steps_count integer NOT NULL DEFAULT 0)`);
        for (const role of roles) {
          await db.query(`CREATE SCHEMA ${quote(role)};
          CREATE TABLE ${qualified(role, "sentinel")}(value text); INSERT INTO ${qualified(role, "sentinel")} VALUES ('preserved')`);
          if (role === absent) continue;
          const head = artifact.roles[role].migrations[0];
          await db.query(
            `CREATE TABLE ${ledger(role)} (LIKE ${ledger("public")} INCLUDING ALL)`,
          );
          await db.query(
            `INSERT INTO ${ledger(role)}(id,checksum,finished_at,migration_name) VALUES($1,$2,now(),$3)`,
            [randomUUID(), head.checksum, head.name],
          );
        }
        await db.query(
          'CREATE TABLE shared.sync_metadata(key text PRIMARY KEY, "cursorId" text)',
        );
        if (stage === "unrecorded") return;
        const runId = randomUUID();
        await record.createRecord(db, target, previous, runId, {
          keys: [],
          path: mainnetCatalogPath,
          quoting: "off",
          indexes: [],
          functions: [],
        });
        if (stage === "pending") return;
        let revision = 0;
        for (const role of roles) {
          const step = { destination: target, runId, role };
          await record.checkpoint(db, String(revision++), {
            ...step,
            artifact: artifact.digest,
            ledger: digest("fixture"),
          });
          await record.sealReceipt(db, String(revision++), step);
          await record.stepEnd(db, String(revision++), step);
        }
      });
    }
    // Opens a checkpoint on the ledger as it is now, as the deployment does before its child.
    async function open(role: Role = "mainnet") {
      await placed(async (db) => {
        const target = destination();
        const state = record.boundPlacement(
          await record.readPlacement(db, target),
        );
        const observed = await inspectLedger(
          db,
          state.record,
          role,
          artifact.roles[role].migrations,
          { allowUnbound: true },
        );
        await record.checkpoint(db, state.record.revision, {
          role,
          runId: randomUUID(),
          destination: target,
          artifact: artifact.digest,
          ledger: observed.digest!,
        });
      });
    }
    async function placement() {
      return (
        await sql(
          "SELECT revision::text, payload FROM public.sokosumi_network_placement",
        )
      ).rows[0] as {
        revision: string;
        payload: record.Format1;
      };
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
      (await placement()).payload.checkpoint?.role ?? null;
    async function attempt(name: string, role: Role = "mainnet") {
      const checksum =
        artifact.roles[role].migrations.find((m) => m.name === name)
          ?.checksum ?? digest(name);
      await sql(
        `INSERT INTO ${ledger(role)}(id, checksum, migration_name) VALUES($1,$2,$3)`,
        [randomUUID(), checksum, name],
      );
    }
    const rows = async (name: string, role: Role = "mainnet") =>
      (
        await sql(
          `SELECT finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack", checksum FROM ${ledger(role)} WHERE migration_name=$1 ORDER BY started_at`,
          [name],
        )
      ).rows;

    // A deployment whose Mainnet child fails on its next migration leaves that checkpoint open.
    async function failedMainnet() {
      await layout();
      await migration("network", next, "SELECT 1 / 0;");
      expect(await deploy()).toBe(1);
      expect(await checkpointRole()).toBe("mainnet");
      expect(await rows(next)).toMatchObject([
        { finished: false, rolledBack: false },
      ]);
      lines = [];
    }

    it(
      "refuses while another tool holds or waits for the database",
      async () => {
        await layout();
        await migration("network", next, createTable);
        await open();
        const before = await takeSnapshot();
        const prisma = await connect(database);
        await prisma.query("SELECT pg_catalog.pg_advisory_lock(72707369)");
        expect(await reconcile(["--close"])).toBe(2);
        expect(lines.at(-1)).toContain("prismaLocks=1");
        await prisma.end();
        const orphan = await connect(database, "sokosumi-deploy:orphan");
        expect(await reconcile(["--close"])).toBe(2);
        expect(lines.at(-1)).toContain("sokosumiBackends=1");
        await orphan.end();
        await expect
          .poll(
            async () =>
              (
                await admin.query(
                  "SELECT FROM pg_catalog.pg_stat_activity WHERE datname=$1",
                  [database],
                )
              ).rowCount,
            { timeout: 30_000 },
          )
          .toBe(0);
        // A waiter queued on the placement lock while reconcile reads the record.
        const holder = await connect(database);
        const waiter = await connect(database);
        const waiterPid = (
          await waiter.query("SELECT pg_catalog.pg_backend_pid() AS pid")
        ).rows[0].pid;
        await holder.query(
          "BEGIN; LOCK TABLE public.sokosumi_network_placement IN ACCESS EXCLUSIVE MODE",
        );
        const reading = reconcile(["--close"]);
        let waiting: Promise<unknown> | undefined;
        try {
          await expect
            .poll(
              async () =>
                (
                  await admin.query(
                    `SELECT FROM pg_catalog.pg_stat_activity WHERE datname=$1 AND application_name='network-rehearsal'
                     AND wait_event_type='Lock' AND wait_event='relation'`,
                    [database],
                  )
                ).rowCount,
              { timeout: 30_000 },
            )
            .toBe(1);
          waiting = waiter.query("SELECT pg_catalog.pg_advisory_lock(40,45)");
          await expect
            .poll(
              async () =>
                (
                  await admin.query(
                    "SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted",
                    [waiterPid],
                  )
                ).rowCount,
              { timeout: 30_000 },
            )
            .toBe(1);
        } finally {
          await holder.query("COMMIT");
          await holder.end();
        }
        expect(await reading).toBe(2);
        expect(lines.at(-1)).toContain("placementLocks=1");
        await waiting;
        await waiter.end();
        expect(await takeSnapshot()).toBe(before);
        expect(await checkpointRole()).toBe("mainnet");
        expect(await reconcile(["--close"])).toBe(0);
        expect(await checkpointRole()).toBeNull();
      },
      deadline,
    );

    it.each([
      "busy",
      "old-public",
      "unrecorded",
      "invalid",
      "pending",
      "ready",
    ])(
      "refuses a %s database without writing",
      async (kind) => {
        if (kind !== "old-public")
          await layout(
            kind === "unrecorded" || kind === "pending" ? kind : "ready",
          );
        if (kind === "invalid") {
          await open();
          await sql(
            "ALTER SCHEMA mainnet RENAME TO temp; ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA temp RENAME TO preprod",
          );
        }
        if (kind === "busy") await open();
        const before = await takeSnapshot();
        const holder = await connect(database);
        if (kind === "busy")
          await holder.query("SELECT pg_catalog.pg_advisory_lock(40,45)");
        try {
          expect(await reconcile(["--close"])).toBe(kind === "busy" ? 75 : 2);
        } finally {
          await holder.end();
        }
        expect(lines.at(-1)).toContain(
          kind === "busy" ? "busy" : "refused placement",
        );
        expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it.each(["unfinished", "current"])(
      "reports an open checkpoint on a %s ledger without recommending or writing",
      async (kind) => {
        await failedMainnet();
        if (kind === "current")
          await sql(
            `UPDATE ${ledger("mainnet")} SET finished_at=now() WHERE migration_name=$1`,
            [next],
          );
        const before = await takeSnapshot();
        expect(await reconcile([])).toBe(2);
        const output = lines.join("\n");
        expect(output).toContain("checkpoint role=mainnet artifactMatch=true");
        expect(output).toContain(
          kind === "current"
            ? "ledger role=mainnet state=L-CURRENT applied=2/2 prefixMatches=true unfinished=none"
            : `ledger role=mainnet state=L-UNFINISHED applied=1/2 prefixMatches=true unfinished=${next}`,
        );
        for (const role of roles)
          expect(output).toContain(`ledger role=${role} state=`);
        expect(output).toContain("operator decision required");
        expect(output).not.toMatch(/--(?:rolled-back|applied|close)/);
        expect(await takeSnapshot()).toBe(before);
        expect(await checkpointRole()).toBe("mainnet");
      },
      deadline,
    );

    it(
      "closes a checkpoint whose ledger is unchanged and lets the next deployment apply",
      async () => {
        await layout();
        await migration("network", next, createTable);
        await open();
        expect(await reconcile(["--close"])).toBe(0);
        expect(await checkpointRole()).toBeNull();
        expect((await placement()).payload.receipts.mainnet).toBe(
          "resolved on move",
        );
        expect(await deploy()).toBe(0);
        expect(await rows(next)).toMatchObject([
          { finished: true, rolledBack: false },
        ]);
      },
      deadline,
    );

    it.each(["absent", "created"])(
      "closes a checkpoint opened on an absent ledger that stays absent or is created empty (%s)",
      async (kind) => {
        await layout("ready", "mainnet");
        await open();
        if (kind === "created")
          await sql(
            `CREATE TABLE ${ledger("mainnet")} (LIKE ${ledger("public")} INCLUDING ALL)`,
          );
        expect(await reconcile(["--close"])).toBe(0);
        expect(await checkpointRole()).toBeNull();
      },
      deadline,
    );

    it.each(["empty", "added", "replaced", "row", "bound"])(
      "closes an empty ledger created on an absent one only when it is the sole change (%s)",
      async (kind) => {
        await layout(
          kind === "bound" ? "ready" : "pending",
          kind === "bound" ? undefined : "mainnet",
        );
        if (kind === "bound") await sql(`DELETE FROM ${ledger("mainnet")}`);
        await open();
        if (kind === "bound")
          await sql("CREATE TABLE mainnet.extra(id integer)");
        else
          await sql(
            `CREATE TABLE ${ledger("mainnet")} (LIKE ${ledger("public")} INCLUDING ALL)`,
          );
        if (kind === "added")
          await sql("CREATE TABLE mainnet.extra(id integer)");
        if (kind === "replaced")
          await sql(
            "DROP TABLE mainnet.sentinel; CREATE TABLE mainnet.sentinel(value text)",
          );
        if (kind === "row") await attempt(first);
        const before = await takeSnapshot();
        const revision = (await placement()).revision;
        const code = await reconcile(["--close"]);
        if (kind !== "empty") {
          expect(code).toBe(kind === "added" || kind === "replaced" ? 1 : 2);
          expect(await takeSnapshot()).toBe(before);
          expect((await placement()).revision).toBe(revision);
          expect(await checkpointRole()).toBe("mainnet");
          return;
        }
        expect(code).toBe(0);
        const after = (await placement()).payload;
        expect(after.checkpoint).toBeNull();
        expect(after.splitLedgerOids?.mainnet).toBeTruthy();
        expect(after.receipts.mainnet).toBe("pending");
        expect(await reconcile(["--close"])).toBe(2);
        expect(lines.at(-1)).toContain("refused placement pending");
      },
      deadline,
    );

    it(
      "refuses to close a bound ledger that no longer matches the artifact while its rows are unchanged",
      async () => {
        await layout();
        await migration("network", next, createTable);
        await open();
        await migration("network", first, createTable);
        const before = await takeSnapshot();
        expect(await reconcile(["--close"])).toBe(2);
        expect(lines.at(-1)).toContain("L-MISMATCH");
        expect(await takeSnapshot()).toBe(before);
        expect(await checkpointRole()).toBe("mainnet");
      },
      deadline,
    );

    it.each(["added", "renamed", "drift", "digest", "move", "move-extra"])(
      "closes a finished ledger only under the membership rule (%s)",
      async (kind) => {
        const moved = kind.startsWith("move");
        await layout(
          moved ? "pending" : "ready",
          moved ? "mainnet" : undefined,
        );
        await migration(
          "network",
          next,
          kind === "renamed"
            ? "ALTER TABLE sentinel RENAME TO successor;"
            : createTable,
        );
        await open();
        const finish = () =>
          sql(
            `INSERT INTO ${ledger("mainnet")}(id,checksum,migration_name,finished_at) VALUES($1,$2,$3,now())`,
            [randomUUID(), artifact.roles.mainnet.migrations[1].checksum, next],
          );
        if (kind === "added") {
          await sql(`CREATE TABLE mainnet.applied(id integer PRIMARY KEY)`);
          await finish();
        }
        if (kind === "renamed") {
          await sql("ALTER TABLE mainnet.sentinel RENAME TO successor");
          await finish();
        }
        if (kind === "drift")
          await sql("CREATE TABLE mainnet.extra(id integer)");
        if (kind === "digest")
          await sql(
            `INSERT INTO ${ledger("mainnet")}(id,checksum,migration_name,rolled_back_at) VALUES($1,$2,'foreign',now())`,
            [randomUUID(), digest("foreign")],
          );
        if (moved) {
          // A moved Mainnet registers its history in a new ledger table.
          await sql(
            `CREATE TABLE ${ledger("mainnet")} (LIKE ${ledger("public")} INCLUDING ALL)`,
          );
          await sql(
            `INSERT INTO ${ledger("mainnet")}(id,checksum,migration_name,finished_at) VALUES($1,$2,$3,now())`,
            [
              randomUUID(),
              artifact.roles.mainnet.migrations[0].checksum,
              first,
            ],
          );
          await finish();
        }
        if (kind === "move-extra")
          await sql("CREATE TABLE mainnet.extra(id integer)");
        const before = await takeSnapshot();
        const code = await reconcile(["--close"]);
        expect(code).toBe(
          kind === "renamed" || kind === "move-extra"
            ? 1
            : kind === "drift" || kind === "digest"
              ? 2
              : 0,
        );
        const after = await placement();
        if (code) {
          expect(after.payload.checkpoint?.role).toBe("mainnet");
          expect(await takeSnapshot()).toBe(before);
          return;
        }
        expect(after.payload.checkpoint).toBeNull();
        expect(after.payload.receipts.mainnet).toBe(
          moved ? "pending" : "resolved on move",
        );
        await placed(async (db) => {
          const state = await record.readPlacement(db, destination());
          expect(state.state).toBe(moved ? "pending" : "ready");
        });
      },
      deadline,
    );

    it.each(["name", "count", "action"])(
      "refuses a resolution that does not name the single unfinished migration (%s)",
      async (kind) => {
        await failedMainnet();
        if (kind === "count") await attempt("20261203000001_other");
        const before = await takeSnapshot();
        const args =
          kind === "name"
            ? ["--rolled-back", "20261203000001_other"]
            : kind === "count"
              ? ["--rolled-back", next]
              : ["--close"];
        expect(await reconcile(args)).toBe(2);
        expect(await takeSnapshot()).toBe(before);
        expect(await rows(next)).toMatchObject([
          { finished: false, rolledBack: false },
        ]);
      },
      deadline,
    );

    it.each(["--rolled-back", "--applied", "--close"])(
      "refuses %s over a corrupt ledger that holds the named attempt",
      async (flag) => {
        await failedMainnet();
        await sql(
          `INSERT INTO ${ledger("mainnet")}(id,checksum,migration_name,rolled_back_at) VALUES($1,upper(repeat('a',64)),'corrupt',now())`,
          [randomUUID()],
        );
        const before = await takeSnapshot();
        expect(
          await reconcile(flag === "--close" ? [flag] : [flag, next]),
        ).toBe(2);
        expect(lines.at(-1)).toContain("L-CORRUPT");
        expect(await takeSnapshot()).toBe(before);
        expect(await checkpointRole()).toBe("mainnet");
      },
      deadline,
    );

    it(
      "rolls back a failed attempt with a repaired artifact and lets the next deployment apply it",
      async () => {
        await failedMainnet();
        await migration("network", next, createTable);
        expect(await reconcile(["--rolled-back", next])).toBe(0);
        expect(await rows(next)).toMatchObject([
          { finished: false, rolledBack: true },
        ]);
        expect(await checkpointRole()).toBeNull();
        expect(await deploy()).toBe(0);
        expect(await rows(next)).toMatchObject([
          { finished: false, rolledBack: true },
          {
            finished: true,
            rolledBack: false,
            checksum: artifact.roles.mainnet.migrations[1].checksum,
          },
        ]);
        expect(await checkpointRole()).toBeNull();
      },
      deadline,
    );

    it.each(["--rolled-back", "--applied"])(
      "refuses %s when a repaired artifact changes a finished migration",
      async (flag) => {
        await failedMainnet();
        await migration("network", first, createTable);
        const before = await takeSnapshot();
        expect(await reconcile([flag, next])).toBe(2);
        expect(lines.at(-1)).toContain("finished prefix mismatch");
        expect(await takeSnapshot()).toBe(before);
        expect(await checkpointRole()).toBe("mainnet");
      },
      deadline,
    );

    it(
      "refuses to roll back an attempt that left a table behind",
      async () => {
        await layout();
        await migration("network", next, createTable);
        await open();
        await attempt(next);
        await sql("CREATE TABLE mainnet.applied(id integer PRIMARY KEY)");
        const before = await takeSnapshot();
        expect(await reconcile(["--rolled-back", next])).toBe(2);
        expect(lines.at(-1)).toContain("partial effects");
        expect(await takeSnapshot()).toBe(before);
        expect(await rows(next)).toMatchObject([
          { finished: false, rolledBack: false },
        ]);
      },
      deadline,
    );

    it.each(["ledger", "replaced"])(
      "refuses to roll back over any membership drift before any child, leaving the ledger unchanged (%s)",
      async (kind) => {
        await layout("ready", "mainnet");
        await open();
        await sql(
          `CREATE TABLE ${ledger("mainnet")} (LIKE ${ledger("public")} INCLUDING ALL)`,
        );
        await attempt(first);
        if (kind === "replaced")
          await sql(
            "DROP TABLE mainnet.sentinel; CREATE TABLE mainnet.sentinel(value text)",
          );
        const before = await takeSnapshot();
        const resolve = vi.fn(runResolveChild);
        expect(await reconcile(["--rolled-back", first], { resolve })).toBe(2);
        expect(resolve).not.toHaveBeenCalled();
        expect(await takeSnapshot()).toBe(before);
        expect(await rows(first)).toMatchObject([
          { finished: false, rolledBack: false },
        ]);
        expect(await checkpointRole()).toBe("mainnet");
      },
      deadline,
    );

    it(
      "marks a manually completed attempt applied while the schemas are held",
      async () => {
        await layout();
        await migration("network", next, createTable);
        await open();
        await attempt(next);
        await sql("CREATE TABLE mainnet.applied(id integer PRIMARY KEY)");
        const peer = await connect(database);
        const peerPid = (
          await peer.query("SELECT pg_catalog.pg_backend_pid() AS pid")
        ).rows[0].pid;
        let renaming: Promise<unknown> | undefined;
        const held: typeof runResolveChild = async (options) => {
          renaming = peer
            .query("ALTER SCHEMA mainnet RENAME TO moved")
            .catch((error: { code?: string }) => error.code);
          await expect
            .poll(
              async () =>
                (
                  await admin.query(
                    "SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND NOT granted",
                    [peerPid],
                  )
                ).rowCount,
              { timeout: 30_000 },
            )
            .toBe(1);
          const result = await runResolveChild(options);
          await admin.query("SELECT pg_catalog.pg_cancel_backend($1)", [
            peerPid,
          ]);
          return result;
        };
        try {
          expect(await reconcile(["--applied", next], { resolve: held })).toBe(
            0,
          );
          expect(await renaming).toBe("57014");
        } finally {
          await peer.end();
        }
        expect(await rows(next)).toMatchObject([
          { finished: false, rolledBack: true },
          {
            finished: true,
            rolledBack: false,
            checksum: artifact.roles.mainnet.migrations[1].checksum,
          },
        ]);
        const after = await placement();
        expect(after.payload.checkpoint).toBeNull();
        expect(await deploy()).toBe(0);
        expect(lines).toContain("step=mainnet status=up-to-date");
      },
      deadline,
    );

    it.each(["renamed", "skipped", "rolled-back", "left-unfinished", "failed"])(
      "keeps the checkpoint open unless the applied resolution verifies (%s)",
      async (kind) => {
        await layout();
        await migration("network", next, createTable);
        if (kind === "skipped") await migration("network", later, createTable);
        await open();
        await attempt(kind === "skipped" ? later : next);
        if (kind === "renamed")
          await sql("ALTER TABLE mainnet.sentinel RENAME TO successor");
        const before = await takeSnapshot();
        const resolve: typeof runResolveChild = async (options) => {
          if (kind === "failed")
            return { ...(await runResolveChild(options)), code: 1 };
          if (kind === "rolled-back")
            return runResolveChild({ ...options, mode: "rolled-back" });
          if (kind === "left-unfinished") {
            await sql(
              `INSERT INTO ${ledger("mainnet")}(id,checksum,migration_name,finished_at) VALUES($1,$2,$3,now())`,
              [
                randomUUID(),
                artifact.roles.mainnet.migrations[1].checksum,
                next,
              ],
            );
            return { code: 0, signal: null, output: "", retryable: false };
          }
          return runResolveChild(options);
        };
        expect(
          await reconcile(["--applied", kind === "skipped" ? later : next], {
            resolve,
          }),
        ).toBe(kind === "skipped" ? 2 : 1);
        expect(await checkpointRole()).toBe("mainnet");
        if (kind === "skipped") expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it.each(["applied", "noop"])(
      "keeps the checkpoint open unless the rolled-back resolution verifies (%s)",
      async (kind) => {
        await failedMainnet();
        await migration("network", next, createTable);
        const before = await takeSnapshot();
        const resolve: typeof runResolveChild = async (options) =>
          kind === "applied"
            ? runResolveChild({ ...options, mode: "applied" })
            : { code: 0, signal: null, output: "", retryable: false };
        expect(await reconcile(["--rolled-back", next], { resolve })).toBe(1);
        expect(await checkpointRole()).toBe("mainnet");
        if (kind === "noop") expect(await takeSnapshot()).toBe(before);
        else
          expect(await rows(next)).toMatchObject([
            { finished: false, rolledBack: true },
            { finished: true, rolledBack: false },
          ]);
      },
      deadline,
    );

    it(
      "fails with unknown outcome when a ledger read rejects on a live session",
      async () => {
        await failedMainnet();
        const id = (
          await sql(
            `SELECT id FROM ${ledger("mainnet")} WHERE migration_name=$1`,
            [next],
          )
        ).rows[0].id;
        const before = await takeSnapshot();
        const decode = pg.types.getTypeParser(pg.types.builtins.VARCHAR);
        pg.types.setTypeParser(pg.types.builtins.VARCHAR, (value: string) => {
          if (value === id) throw new Error("Row decoding failed.");
          return decode(value);
        });
        try {
          expect(await reconcile(["--rolled-back", next])).toBe(1);
        } finally {
          pg.types.setTypeParser(pg.types.builtins.VARCHAR, decode);
        }
        expect(lines.at(-1)).toContain("outcome unknown");
        expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it.each(["child", "close"])(
      "keeps the checkpoint open when the placement session ends during the %s",
      async (kind) => {
        await failedMainnet();
        await migration("network", next, createTable);
        const terminate = async () =>
          expect(
            (await sql(placementSession)).rows.some(({ ended }) => ended),
          ).toBe(true);
        const resolve: typeof runResolveChild = async (options) => {
          const result = await runResolveChild(options);
          if (kind === "child") await terminate();
          return result;
        };
        if (kind === "close") {
          const stepEnd = record.stepEnd;
          vi.spyOn(record, "stepEnd").mockImplementation(async (...args) => {
            const result = await stepEnd(...args);
            await terminate();
            return result;
          });
        }
        expect(await reconcile(["--rolled-back", next], { resolve })).toBe(1);
        expect(lines.at(-1)).toContain("outcome unknown");
        expect(await checkpointRole()).toBe("mainnet");
      },
      deadline,
    );
  },
);
