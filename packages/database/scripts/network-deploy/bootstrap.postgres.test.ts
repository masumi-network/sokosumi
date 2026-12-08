import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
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
import { SERVICEPLAN_VENDOR_ID } from "../../src/constants/vendor.js";
import {
  digest,
  mainnetCatalogPath,
  qualified,
  quote,
} from "../network-rehearsal/catalog.js";
import { admitDestination } from "../network-rehearsal/destination.js";
import { lockSchemas } from "../network-rehearsal/placement.js";
import { withPlacement } from "../network-rehearsal/placement-session.js";
import * as record from "../network-rehearsal/record.js";
import {
  buildArtifact,
  type DeployArtifact,
  packageRoot,
  type Role,
  roles,
} from "./artifact.js";
import { runBootstrapDeploy } from "./bootstrap.js";
import { inspectLedger } from "./ledger.js";
import { runDeploySupervisor } from "./supervisor.js";

const fixtures = join(import.meta.dirname, "__fixtures__");
const deadline = 75_000;
const hookDeadline = 120_000;
const ledger = (role: Role | "public") => qualified(role, "_prisma_migrations");
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const vendorTableSql = `
CREATE TABLE "shared_fixture" (id integer PRIMARY KEY);
CREATE TABLE "sync_metadata" (key TEXT PRIMARY KEY, "cursorId" TEXT);
CREATE TABLE "vendor" (
  "id" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "logoLight" TEXT,
  "logoDark" TEXT,
  "listed" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "vendor_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "vendor_slug_key" ON "vendor"("slug");
`;
const expectedVendors = [
  {
    id: SERVICEPLAN_VENDOR_ID,
    name: "Serviceplan",
    slug: "serviceplan",
    logoLight: "/images/logos/serviceplan-logo.png",
    logoDark: "/images/logos/serviceplan-logo-white.png",
  },
  {
    id: "01960001-0001-7001-8001-000000000002",
    name: "utxo AG",
    slug: "utxo-ag",
    logoLight: null,
    logoDark: null,
  },
  {
    id: "01960001-0001-7001-8001-000000000003",
    name: "Masumi",
    slug: "masumi",
    logoLight: "/images/logos/masumi-logo-black.svg",
    logoDark: "/images/logos/masumi-logo-white.svg",
  },
];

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
  "empty-origin bootstrap deployment",
  () => {
    let server: ReturnType<typeof spawn>, closed: Promise<unknown>;
    let root: string, dir: string, port: number, ca: Buffer;
    let database: string, templateDb: string, artifact: DeployArtifact;
    let admin: pg.Client, env: NodeJS.ProcessEnv;
    let lines: string[];

    const tlsUrl = (dbName: string) =>
      `postgresql://canary_user:canary_pw@127.0.0.1:${port}/${dbName}?sslmode=verify-full&channel_binding=require`;

    async function connect(name: string, applicationName?: string) {
      const db = new pg.Client({
        database: name,
        host: "127.0.0.1",
        port,
        user: "canary_user",
        password: "canary_pw",
        ssl: { ca },
        connectionTimeoutMillis: 5000,
        ...(applicationName ? { application_name: applicationName } : {}),
      });
      await db.connect();
      return db;
    }
    async function witness<T>(
      work: (db: pg.Client) => Promise<T>,
      name = database,
    ) {
      const db = await connect(name);
      try {
        return await work(db);
      } finally {
        await db.end();
      }
    }
    const sql = (statement: string, params?: unknown[], name = database) =>
      witness((db) => db.query(statement, params), name);
    const destination = () => admitDestination("deploy", "shared", env);
    const run = (options?: Parameters<typeof runBootstrapDeploy>[0]) =>
      runBootstrapDeploy({
        artifact,
        env,
        log: (line) => lines.push(line),
        ...options,
      });

    async function setBaselineSql(sharedSql: string, networkSql?: string) {
      await writeFile(
        join(
          dir,
          "shared",
          "migrations",
          "20261202000000_shared",
          "migration.sql",
        ),
        sharedSql,
      );
      if (networkSql !== undefined) {
        await writeFile(
          join(
            dir,
            "network",
            "migrations",
            "20261202000000_network",
            "migration.sql",
          ),
          networkSql,
        );
      }
      artifact = buildArtifact(join(dir, "shared"), join(dir, "network"));
    }

    async function takeSnapshot() {
      return witness(async (db) => {
        const schemas = (
          await db.query<{ nspname: string }>(
            "SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname=ANY($1::text[]) ORDER BY 1",
            [["public", ...roles]],
          )
        ).rows;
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
        return digest(JSON.stringify([schemas, tables, contents]));
      });
    }

    async function readFreshPlacement() {
      const target = destination();
      const result = await withPlacement(target, async ({ state }) => state);
      if (result.outcome !== "done")
        throw new Error(`Expected placement read, got ${result.outcome}`);
      return result.value;
    }

    async function setupMoveLayout(stage: "ready" | "pending" | "unrecorded") {
      await witness(async (db) => {
        await db.query(
          "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
        );
        const target = destination();
        const previous = await record.readPlacement(db, target);
        await db.query(`CREATE TABLE ${ledger("public")}(id varchar(36) PRIMARY KEY,
          checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL,
          logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(),
          applied_steps_count integer NOT NULL DEFAULT 0)`);
        for (const role of roles) {
          const first = artifact.roles[role].migrations[0];
          await db.query(`CREATE SCHEMA ${quote(role)}; CREATE TABLE ${ledger(role)} (LIKE ${ledger("public")} INCLUDING ALL);
            CREATE TABLE ${qualified(role, "sentinel")}(value text); INSERT INTO ${qualified(role, "sentinel")} VALUES ('mainnet-preserved')`);
          await db.query(
            `INSERT INTO ${ledger(role)}(id,checksum,finished_at,migration_name) VALUES($1,$2,now(),$3)`,
            [randomUUID(), first.checksum, first.name],
          );
        }
        if (stage !== "unrecorded") {
          const runId = randomUUID();
          await record.createRecord(db, target, previous, runId, {
            keys: [],
            path: mainnetCatalogPath,
            quoting: "off",
            indexes: [],
            functions: [],
          });
          if (stage === "ready") {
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
          }
        }
        await db.query("COMMIT");
      });
    }

    async function openCheckpoint(role: Role) {
      await witness(async (db) => {
        await db.query(
          "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
        );
        const target = destination();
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

    beforeAll(async () => {
      root = await mkdtemp(join(packageRoot, ".network-deploy-bootstrap-"));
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
      const id = randomUUID().replaceAll("-", "");
      database = "bootstrap_" + id;
      templateDb = "bootstrap_tpl_" + id;
      await admin.query(
        `CREATE DATABASE ${quote(database)} TEMPLATE template0`,
      );
      await admin.query(
        `CREATE DATABASE ${quote(templateDb)} TEMPLATE template0`,
      );
      env = {
        ...names,
        DATABASE_URL_UNPOOLED: tlsUrl(database),
        NETWORK_BOOTSTRAP_TEMPLATE_URL: tlsUrl(templateDb),
      };
      lines = [];
      vi.spyOn(console, "info").mockImplementation((...values) =>
        lines.push(values.join(" ")),
      );
      dir = await mkdtemp(join(root, "history-"));
      for (const kind of ["shared", "network"])
        await cp(join(fixtures, kind), join(dir, kind), { recursive: true });
      await setBaselineSql(vendorTableSql);
    }, hookDeadline);

    afterEach(async () => {
      vi.restoreAllMocks();
      const targetName = database;
      const tplName = templateDb;
      if (database)
        await admin.query(`DROP DATABASE ${quote(database)} WITH (FORCE)`);
      if (templateDb)
        await admin.query(`DROP DATABASE ${quote(templateDb)} WITH (FORCE)`);
      database = "";
      templateDb = "";
      const output = lines.join("\n");
      expect(
        ["127.0.0.1", "canary_user", "canary_pw", targetName, tplName].some(
          (value) => value && output.includes(value),
        ),
      ).toBe(false);
    }, hookDeadline);

    afterAll(async () => {
      await admin?.end();
      server?.stdin?.end();
      await closed;
      vi.unstubAllEnvs();
      if (root) await rm(root, { recursive: true, force: true });
    }, hookDeadline);

    it(
      "bootstraps an empty database to ready with bound ledgers and canonical vendors, then deploy is a no-op",
      async () => {
        expect(await run()).toBe(0);
        const state = await readFreshPlacement();
        expect(state.state).toBe("ready");
        if (state.state !== "ready") return;
        expect(state.record.origin).toBe("empty");
        expect(state.record.checkpoint).toBeNull();
        expect(state.record.delta).toBeNull();
        expect(state.record.bindings.ledgerOid).toBeNull();
        expect(state.record.receipts).toEqual({
          shared: "applied on empty",
          mainnet: "applied on empty",
          preprod: "applied on empty",
        });
        for (const role of roles) {
          const oid = (
            await sql(
              `SELECT c.oid::text AS oid FROM pg_catalog.pg_class c
               JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
               WHERE n.nspname=$1 AND c.relname='_prisma_migrations'`,
              [role],
            )
          ).rows[0]?.oid;
          expect(state.record.splitLedgerOids?.[role]).toBe(oid);
        }
        const inspected = await withPlacement(
          destination(),
          async ({ db, state: current }) => {
            await db.query("BEGIN ISOLATION LEVEL READ COMMITTED");
            try {
              await db.query("SET LOCAL row_security = off");
              await lockSchemas(db);
              if (current.state !== "ready")
                throw new Error("Expected ready placement");
              const states: Record<string, string> = {};
              for (const role of roles) {
                states[role] = (
                  await inspectLedger(
                    db,
                    current.record,
                    role,
                    artifact.roles[role].migrations,
                  )
                ).state;
              }
              return states;
            } finally {
              await db.query("ROLLBACK");
            }
          },
        );
        expect(inspected).toEqual({
          outcome: "done",
          value: {
            shared: "L-CURRENT",
            mainnet: "L-CURRENT",
            preprod: "L-CURRENT",
          },
        });
        const vendors = (
          await sql(
            'SELECT id, name, slug, "logoLight", "logoDark" FROM "shared"."vendor" ORDER BY id',
          )
        ).rows;
        expect(vendors).toEqual(expectedVendors);
        const beforeSupervisor = await takeSnapshot();
        const revBefore = state.record.revision;
        expect(
          await runDeploySupervisor({
            artifact,
            env,
            log: (line) => lines.push(line),
          }),
        ).toBe(0);
        expect(await takeSnapshot()).toBe(beforeSupervisor);
        const afterSupervisor = await readFreshPlacement();
        expect(
          afterSupervisor.state === "ready" && afterSupervisor.record.revision,
        ).toBe(revBefore);
      },
      deadline,
    );

    it.each(["empty", "populated"] as const)(
      "refuses old-public (%s) without a template and leaves it unchanged",
      async (mode) => {
        if (mode === "populated")
          await sql(
            "CREATE TABLE public.mainnet_data(value text); INSERT INTO public.mainnet_data VALUES ('keep')",
          );
        const before = await takeSnapshot();
        const { NETWORK_BOOTSTRAP_TEMPLATE_URL: _, ...noTemplate } = env;
        expect(await run({ env: noTemplate })).toBe(2);
        expect(await takeSnapshot()).toBe(before);
        if (mode === "populated") {
          expect(
            (await sql("SELECT value FROM public.mainnet_data")).rows,
          ).toEqual([{ value: "keep" }]);
        }
      },
      deadline,
    );

    it.each(["target function", "target table", "dirty template"] as const)(
      "refuses non-empty %s with zero schemas and zero record created",
      async (kind) => {
        if (kind === "target function")
          await sql(
            "CREATE FUNCTION public.keep_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'",
          );
        else if (kind === "target table")
          await sql(
            "CREATE TABLE public.existing(v text); INSERT INTO public.existing VALUES ('keep')",
          );
        else
          await sql("CREATE TABLE public.dirty(id int)", undefined, templateDb);
        const before = await takeSnapshot();
        expect(await run()).toBe(2);
        expect(await takeSnapshot()).toBe(before);
        const schemas = (
          await sql(
            "SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname=ANY($1::text[])",
            [roles],
          )
        ).rows;
        expect(schemas).toEqual([]);
        if (kind === "target table")
          expect((await sql("SELECT v FROM public.existing")).rows).toEqual([
            { v: "keep" },
          ]);
      },
      deadline,
    );

    it.each([
      "unrecorded-split",
      "invalid",
      "ready",
      "ready empty",
      "open checkpoint (ready)",
      "open checkpoint (step)",
      "pending move",
      "pending empty",
    ] as const)(
      "refuses %s placement and leaves catalog, record, and rows unchanged",
      async (kind) => {
        if (kind === "unrecorded-split") await setupMoveLayout("unrecorded");
        else if (kind === "invalid") {
          await setupMoveLayout("ready");
          await sql(
            "ALTER SCHEMA mainnet RENAME TO tmp_m; ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA tmp_m RENAME TO preprod",
          );
        } else if (kind === "ready") await setupMoveLayout("ready");
        else if (kind === "ready empty") {
          expect(await run()).toBe(0);
          lines = [];
        } else if (kind === "open checkpoint (ready)") {
          await setupMoveLayout("ready");
          await openCheckpoint("mainnet");
        } else if (kind === "open checkpoint (step)") {
          await setupMoveLayout("ready");
          await openCheckpoint("mainnet");
          await sql("CREATE TABLE mainnet.extra(id integer)");
        } else if (kind === "pending move") {
          await setupMoveLayout("pending");
        } else if (kind === "pending empty") {
          const target = destination();
          const tpl = admitDestination("deploy", "shared", {
            ...names,
            DATABASE_URL_UNPOOLED: env.NETWORK_BOOTSTRAP_TEMPLATE_URL,
          });
          await withPlacement(target, ({ db }) =>
            record.bootstrapEmpty(db, target, tpl, randomUUID()),
          );
        }
        const expectedReason: Record<typeof kind, string> = {
          "unrecorded-split": "refused unrecorded-split",
          invalid: "refused invalid",
          ready: "refused ready",
          "ready empty": "refused ready",
          "open checkpoint (ready)": "refused open checkpoint",
          "open checkpoint (step)": "refused open checkpoint",
          "pending move": "refused move origin",
          "pending empty": "refused unfinished bootstrap",
        };
        const before = await takeSnapshot();
        expect(await run()).toBe(2);
        expect(lines).toContain(`step=shared status=${expectedReason[kind]}`);
        expect(await takeSnapshot()).toBe(before);
        if (kind === "pending move") {
          expect(
            (await sql("SELECT value FROM mainnet.sentinel")).rows,
          ).toEqual([{ value: "mainnet-preserved" }]);
        }
      },
      deadline,
    );

    it(
      "stops on a failing Mainnet baseline without running Preprod and refuses a second bootstrap",
      async () => {
        await setBaselineSql(vendorTableSql, "SELECT 1 / 0;");
        expect(await run()).toBe(1);
        expect(lines.join("\n")).toContain("bootstrap not finished");
        expect(lines).toContain("step=preprod status=not-run");
        const state = await readFreshPlacement();
        expect(state.state).toBe("step");
        if (state.state !== "step") return;
        expect(state.record.origin).toBe("empty");
        expect(state.record.receipts).toEqual({
          shared: "applied on empty",
          mainnet: "pending",
          preprod: "pending",
        });
        expect(state.record.checkpoint?.role).toBe("mainnet");
        expect(
          (await sql('SELECT id FROM "shared"."vendor" ORDER BY id')).rowCount,
        ).toBe(3);
        expect(
          (
            await sql(
              "SELECT to_regclass('preprod._prisma_migrations') IS NOT NULL AS present",
            )
          ).rows[0].present,
        ).toBe(false);
        const beforeSecond = await takeSnapshot();
        lines = [];
        expect(await run()).toBe(2);
        expect(lines.join("\n")).toContain("refused unfinished bootstrap");
        expect(await takeSnapshot()).toBe(beforeSecond);
      },
      deadline,
    );

    it.each(["missing vendor table", "conflicting vendor slug"] as const)(
      "rolls back Shared sealing when vendor seeding fails (%s)",
      async (mode) => {
        if (mode === "missing vendor table")
          await setBaselineSql(
            'CREATE TABLE "shared_fixture" (id integer PRIMARY KEY);',
          );
        else
          await setBaselineSql(
            vendorTableSql +
              `INSERT INTO "vendor" (id, name, slug, "updatedAt") VALUES ('01960001-0001-7001-8001-000000000099', 'Other', 'masumi', CURRENT_TIMESTAMP);`,
          );
        expect(await run()).toBe(1);
        expect(lines.join("\n")).toContain("bootstrap not finished");
        const state = await readFreshPlacement();
        expect(state.state).toBe("step");
        if (state.state !== "step") return;
        expect(state.record.receipts.shared).toBe("pending");
        expect(state.record.checkpoint?.role).toBe("shared");
        for (const role of ["mainnet", "preprod"] as const) {
          expect(
            (
              await sql(
                `SELECT to_regclass('${role}._prisma_migrations') IS NOT NULL AS present`,
              )
            ).rows[0].present,
          ).toBe(false);
        }
      },
      deadline,
    );

    it(
      "returns 75 when another session holds the placement lock",
      async () => {
        const before = await takeSnapshot();
        const holder = await connect(database);
        try {
          await holder.query("SELECT pg_catalog.pg_advisory_lock(40, 45)");
          expect(await run()).toBe(75);
        } finally {
          await holder.end();
        }
        expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it.each(["prismaLocks", "sokosumiBackends", "placementLocks"] as const)(
      "refuses with exit 2 when the database is not quiescent (%s)",
      async (counter) => {
        const before = await takeSnapshot();
        if (counter === "prismaLocks") {
          const peer = await connect(database);
          try {
            await peer.query("SELECT pg_catalog.pg_advisory_lock(72707369)");
            expect(await run()).toBe(2);
          } finally {
            await peer.end();
          }
        } else if (counter === "sokosumiBackends") {
          const peer = await connect(database, "sokosumi-deploy:orphan");
          try {
            expect(await run()).toBe(2);
          } finally {
            await peer.end();
          }
        } else {
          const holder = await connect(database);
          const waiter = await connect(database);
          let waiting: Promise<unknown> | undefined;
          let running: Promise<number> | undefined;
          try {
            const holderPid = (
              await holder.query("SELECT pg_catalog.pg_backend_pid() AS pid")
            ).rows[0].pid;
            const waiterPid = (
              await waiter.query("SELECT pg_catalog.pg_backend_pid() AS pid")
            ).rows[0].pid;
            await holder.query(
              "BEGIN; ALTER SCHEMA public RENAME TO public_blocked",
            );
            running = run();
            await expect
              .poll(
                async () =>
                  (
                    await admin.query(
                      `SELECT FROM pg_catalog.pg_stat_activity a JOIN pg_catalog.pg_locks l ON a.pid=l.pid
                       WHERE a.datname=$1 AND a.application_name='network-rehearsal' AND l.locktype='object'
                         AND NOT l.granted AND $2=ANY(pg_catalog.pg_blocking_pids(a.pid))`,
                      [database, holderPid],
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
                      `SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND locktype='advisory'
                         AND (classid,objid,objsubid)=(40,45,2) AND NOT granted`,
                      [waiterPid],
                    )
                  ).rowCount,
                { timeout: 30_000 },
              )
              .toBe(1);
            await holder.query("ROLLBACK");
            expect(await running).toBe(2);
            await waiting;
          } finally {
            await holder.query("ROLLBACK").catch(() => {});
            await holder.end();
            await waiter.end();
            await running?.catch(() => {});
            await waiting?.catch(() => {});
          }
        }
        expect(lines.join("\n")).toContain(`not quiescent (${counter}=1)`);
        expect(await takeSnapshot()).toBe(before);
      },
      deadline,
    );

    it(
      "exits 1 with unknown outcome when a ledger read rejects on a live session",
      async () => {
        const sharedName = artifact.roles.shared.migrations[0].name;
        const decode = pg.types.getTypeParser(pg.types.builtins.VARCHAR);
        pg.types.setTypeParser(pg.types.builtins.VARCHAR, (value: string) => {
          if (value === sharedName) throw new Error("Row decoding failed.");
          return decode(value);
        });
        try {
          expect(await run()).toBe(1);
        } finally {
          pg.types.setTypeParser(pg.types.builtins.VARCHAR, decode);
        }
        expect(lines.join("\n")).toContain(
          "deployment outcome unknown; bootstrap not finished",
        );
        const state = await readFreshPlacement();
        expect(state.state).toBe("step");
        if (state.state !== "step") return;
        expect(state.record.receipts.shared).toBe("pending");
        expect(state.record.checkpoint?.role).toBe("shared");
        expect(
          (
            await sql(
              "SELECT to_regclass('mainnet._prisma_migrations') IS NOT NULL AS present",
            )
          ).rows[0].present,
        ).toBe(false);
        expect((await sql("SELECT 1")).rowCount).toBe(1);
      },
      deadline,
    );
  },
);
