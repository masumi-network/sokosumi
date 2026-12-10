import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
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
  readSplitCatalog,
} from "../network-rehearsal/catalog.js";
import { admitDestination } from "../network-rehearsal/destination.js";
import {
  matchesMoveMarker,
  move,
  recordTiming,
} from "../network-rehearsal/move.js";
import { readAssetOutcome } from "../network-rehearsal/outcome.js";
import {
  OUTSIDE_SURFACE_FORMAT,
  readOutsideSurface,
} from "../network-rehearsal/outside-surface.js";
import { lockSchemas, MEMBERS } from "../network-rehearsal/placement.js";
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
import { repositoryRoot } from "./check-baseline-source.js";
import { runResolveChild } from "./child.js";
import * as ledger from "./ledger.js";
import { runReconcile } from "./recovery.js";
import { archiveSource } from "./regenerate-baselines.js";
import { registerMoveBaselines } from "./resolve-move.js";
import { runDeploySupervisor } from "./supervisor.js";

const deadline = 75_000,
  hookDeadline = 120_000;
const fixtures = join(import.meta.dirname, "__fixtures__");
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const sharedSql = `
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
CREATE TABLE shared_fixture(id integer PRIMARY KEY);
CREATE TABLE sync_metadata(key text PRIMARY KEY, "cursorId" text);
CREATE TABLE vendor(id uuid PRIMARY KEY,"createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" timestamp(3) NOT NULL,name text NOT NULL,slug text NOT NULL UNIQUE,"logoLight" text,"logoDark" text,listed boolean NOT NULL DEFAULT true);
CREATE FUNCTION fixture_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER fixture_trigger BEFORE INSERT ON shared_fixture FOR EACH ROW EXECUTE FUNCTION fixture_trigger();
`;
const networkSql = `CREATE TABLE network_fixture(id integer PRIMARY KEY, shared_id integer REFERENCES shared.shared_fixture(id), value text DEFAULT 'preserved');`;
const ledgerSql = `CREATE TABLE public._prisma_migrations(id varchar(36) PRIMARY KEY,checksum varchar(64) NOT NULL,finished_at timestamptz,migration_name varchar(255) NOT NULL,logs text,rolled_back_at timestamptz,started_at timestamptz NOT NULL DEFAULT now(),applied_steps_count integer NOT NULL DEFAULT 0);`;
const ledgerName = (role: Role) => qualified(role, "_prisma_migrations");

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  try {
    await once(listener, "listening");
    const a = listener.address();
    if (!a || typeof a === "string") throw Error("Missing listener.");
    return a.port;
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
}

describe.skipIf(!process.env.NETWORK_DEPLOY_TEST_DATABASE_URL)(
  "move baseline registration",
  () => {
    let server: ReturnType<typeof spawn>, closed: Promise<unknown>;
    let root: string,
      port: number,
      ca: Buffer,
      artifact: DeployArtifact,
      reference: string,
      template: string,
      database: string;
    let admin: pg.Client,
      env: NodeJS.ProcessEnv,
      lines: string[],
      pgDump: string;
    let expectedOutcome: Awaited<ReturnType<typeof readAssetOutcome>>;
    const owned: string[] = [];
    const originalMainnet = new Map<string, string[]>();
    const url = (name: string) =>
      `postgresql://canary_user:canary_pw@127.0.0.1:${port}/${name}?sslmode=verify-full&channel_binding=require`;
    const environment = (name: string) => ({
      ...names,
      DATABASE_URL_UNPOOLED: url(name),
    });
    async function connect(name = database, application?: string) {
      const db = new pg.Client({
        host: "127.0.0.1",
        port,
        user: "canary_user",
        password: "canary_pw",
        database: name,
        ssl: { ca },
        enableChannelBinding: true,
        connectionTimeoutMillis: 5000,
        application_name: application,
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
    const sql = (text: string, values?: unknown[], name = database) =>
      witness((db) => db.query(text, values), name);
    async function create(prefix: string) {
      const name = prefix + randomUUID().replaceAll("-", "");
      await admin.query(`CREATE DATABASE ${quote(name)} TEMPLATE template0`);
      owned.push(name);
      return name;
    }
    const destination = () => admitDestination("deploy", "shared", env);
    async function placement(name = database) {
      const result = await withPlacement(
        admitDestination("deploy", "shared", environment(name)),
        async ({ state }) => state,
      );
      if (result.outcome !== "done") throw Error("Placement unavailable.");
      return result.value;
    }
    async function preserved(includeLedgers = false) {
      return witness(async (db) => {
        const tables = (
          await db.query<{ oid: string; name: string; schema: string }>(
            `SELECT c.oid::text,c.relname AS name,n.nspname AS schema FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE (n.nspname IN ('shared','mainnet','preprod','public') OR c.oid=ANY($1::oid[])) AND c.relkind IN ('r','p') AND c.relname <> 'sokosumi_network_placement' AND ($2::boolean OR NOT (n.nspname IN ('shared','mainnet','preprod') AND c.relname='_prisma_migrations')) ORDER BY n.nspname,c.relname`,
            [originalMainnet.get(database) ?? [], includeLedgers],
          )
        ).rows;
        const rows = [];
        for (const table of tables) {
          const data = await db.query(
            `SELECT pg_catalog.to_jsonb(t) AS row FROM ONLY ${qualified(table.schema, table.name)} t ORDER BY 1`,
          );
          rows.push({ ...table, digest: digest(JSON.stringify(data.rows)) });
        }
        return rows;
      });
    }
    async function run(
      options: Parameters<typeof registerMoveBaselines>[0] = {},
    ) {
      const before = await preserved();
      try {
        return await registerMoveBaselines({
          artifact,
          env,
          dump: { pgDump },
          expectedOutcome,
          log: (line) => lines.push(line),
          ...options,
        });
      } finally {
        expect(
          (await preserved()).filter((table) =>
            before.some(
              (old) => old.schema === table.schema && old.name === table.name,
            ),
          ),
        ).toEqual(before);
      }
    }
    async function unchangedRun(
      code: number,
      options: Parameters<typeof registerMoveBaselines>[0] = {},
    ) {
      const tables = await preserved(true);
      const before = await sql(
        "SELECT revision,payload FROM public.sokosumi_network_placement",
      );
      expect(await run(options)).toBe(code);
      expect(
        (
          await sql(
            "SELECT revision,payload FROM public.sokosumi_network_placement",
          )
        ).rows,
      ).toEqual(before.rows);
      expect(await preserved(true)).toEqual(tables);
    }
    async function checkpoint(role: Role, name = database) {
      const target = admitDestination("deploy", "shared", environment(name));
      const result = await withPlacement(target, async ({ db, state }) => {
        const placed = record.boundPlacement(state);
        await db.query("BEGIN; SET LOCAL row_security=off");
        try {
          const o = await ledger.inspectLedger(
            db,
            placed.record,
            role,
            artifact.roles[role].migrations,
            { allowUnbound: true },
          );
          await record.checkpoint(db, placed.record.revision, {
            destination: target,
            runId: randomUUID(),
            role,
            artifact: artifact.digest,
            ledger: o.digest!,
          });
          await db.query("COMMIT");
        } catch (e) {
          await db.query("ROLLBACK");
          throw e;
        }
      });
      expect(result.outcome).toBe("done");
    }
    async function ledgerRows(role: Role) {
      return (
        await sql(
          `SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NULL AS active FROM ${ledgerName(role)}`,
        )
      ).rows;
    }
    async function boundLedger(
      role: Role,
      kind: "empty" | "current" | "unfinished" | "mismatch" | "corrupt",
    ) {
      await checkpoint(role);
      await sql(
        `CREATE TABLE ${ledgerName(role)} (LIKE public._prisma_migrations INCLUDING ALL)`,
      );
      if (kind !== "empty") {
        const m = artifact.roles[role].migrations[0];
        await sql(
          `INSERT INTO ${ledgerName(role)}(id,checksum,finished_at,migration_name,applied_steps_count) VALUES($1,$2,${kind === "unfinished" ? "NULL" : "now()"},$3,$4)`,
          [
            randomUUID(),
            kind === "mismatch" ? "0".repeat(64) : m.checksum,
            m.name,
            kind === "corrupt" ? -1 : 0,
          ],
        );
      }
      if (kind === "empty" || kind === "current") {
        expect(
          await runReconcile(["--close"], {
            artifact,
            env,
            log: (line) => lines.push(line),
          }),
        ).toBe(0);
      } else {
        const result = await withPlacement(
          destination(),
          async ({ db, state }) => {
            const rec = record.boundPlacement(state).record,
              open = rec.checkpoint!;
            await db.query("BEGIN; SET LOCAL row_security=off");
            const step = {
              destination: destination(),
              runId: open.runId,
              role,
            };
            await record.reseal(db, rec.revision, {
              ...step,
              added: ["_prisma_migrations"],
              removed: [],
            });
            await record.stepEnd(db, String(BigInt(rec.revision) + 1n), step);
            await db.query("COMMIT");
          },
        );
        expect(result.outcome).toBe("done");
      }
    }

    async function setupMoved() {
      await witness(async (db) => {
        await db.query(
          "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
        );
        const previous = await record.readPlacement(db, destination());
        await db.query(ledgerSql);
        await db.query(
          "INSERT INTO public._prisma_migrations(id,checksum,finished_at,migration_name) VALUES($1,$2,now(),$3)",
          [randomUUID(), digest("legacy"), "legacy"],
        );
        await db.query(`
          CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
          CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
          CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
        `);
        const outside = await readOutsideSurface(db, { layout: "pre-move" });
        await record.createCanonicalSchemas(db);
        await db.query(`SET LOCAL search_path=shared,public; ${sharedSql}`);
        for (const role of ["mainnet", "preprod"])
          await db.query(
            `SET LOCAL search_path=${quote(role)},shared,public; ${networkSql}`,
          );
        await db.query("SET LOCAL search_path=pg_catalog");
        await record.createRecord(
          db,
          destination(),
          previous,
          randomUUID(),
          {
            keys: [],
            path: mainnetCatalogPath,
            quoting: "off",
            indexes: [],
            functions: [],
          },
          outside.witness,
        );
        await db.query("COMMIT");
        await db.query(
          "INSERT INTO shared.shared_fixture VALUES(1); INSERT INTO mainnet.network_fixture VALUES(1,1,'mainnet-preserved'); INSERT INTO preprod.network_fixture VALUES(2,1,'preprod-preserved')",
        );
      });
      originalMainnet.set(
        database,
        (await preserved()).map((table) => table.oid),
      );
    }

    beforeAll(async () => {
      root = await mkdtemp(join(packageRoot, ".network-register-"));
      port = await freePort();
      server = spawn("bash", [join(fixtures, "postgres.sh"), String(port)], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      closed = once(server, "close");
      let container = "",
        stderr = "";
      server.stderr!.on("data", (chunk) => {
        stderr += String(chunk);
        const match = /CONTAINER ([a-z0-9-]+)\r?\n/.exec(stderr);
        if (match) container = match[1];
      });
      const output = createInterface({ input: server.stdout! })[
        Symbol.asyncIterator
      ]();
      const first = await output.next();
      if (first.done || !first.value.startsWith("CA "))
        throw Error("Missing CA.");
      ca = Buffer.from(first.value.slice(3), "base64");
      const cert = join(root, "ca.pem");
      await writeFile(cert, ca);
      await chmod(cert, 0o644);
      vi.stubEnv("NETWORK_DEPLOY_CA_FILE", cert);
      server.stdin!.write("match\n");
      if ((await output.next()).value !== "READY")
        throw Error("Fixture unavailable.");
      pgDump = "pg_dump";
      if (process.platform === "linux") {
        if (!container) throw Error("Missing fixture container.");
        execFileSync("docker", [
          "exec",
          "--user",
          "root",
          container,
          "mkdir",
          "-p",
          dirname(cert),
        ]);
        execFileSync("docker", ["cp", cert, `${container}:${cert}`]);
        pgDump = `docker exec ${container} pg_dump`;
      }
      admin = await connect("postgres");
      const dir = join(root, "history");
      for (const side of ["shared", "network"])
        await cp(join(fixtures, side), join(dir, side), { recursive: true });
      await writeFile(
        join(dir, "shared/migrations/20261202000000_shared/migration.sql"),
        sharedSql,
      );
      await writeFile(
        join(dir, "network/migrations/20261202000000_network/migration.sql"),
        networkSql,
      );
      artifact = buildArtifact(join(dir, "shared"), join(dir, "network"));
      reference = await create("register_ref_");
      template = await create("register_tpl_");
      expect(
        await runBootstrapDeploy({
          artifact,
          env: {
            ...environment(reference),
            NETWORK_BOOTSTRAP_TEMPLATE_URL: url(template),
          },
          log: () => {},
        }),
      ).toBe(0);
      expectedOutcome = await witness(async (db) => {
        await db.query("BEGIN; SET LOCAL row_security=off");
        await readSplitCatalog(db);
        const value = await readAssetOutcome(db);
        await db.query("ROLLBACK");
        return value;
      }, reference);
    }, hookDeadline);
    beforeEach(async () => {
      lines = [];
      vi.spyOn(console, "info").mockImplementation((...values) =>
        lines.push(values.join(" ")),
      );
      database = await create("register_move_");
      env = {
        ...environment(database),
        NETWORK_MOVE_REFERENCE_URL: url(reference),
      };
      await setupMoved();
    }, hookDeadline);
    afterEach(async () => {
      vi.restoreAllMocks();
      const output = lines.join("\n");
      for (const privateValue of [
        "canary_user",
        "canary_pw",
        "127.0.0.1",
        database,
        reference,
      ])
        expect(output).not.toContain(privateValue);
      expect(output).not.toMatch(/discard|recreate|drop.*database/i);
      if (database) {
        await admin.query(`DROP DATABASE ${quote(database)} WITH (FORCE)`);
        owned.splice(owned.indexOf(database), 1);
      }
    }, hookDeadline);
    afterAll(async () => {
      try {
        for (const name of owned.toReversed())
          await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
      } finally {
        await admin?.end();
        server?.stdin!.end();
        await closed;
        if (root) await rm(root, { recursive: true, force: true });
        vi.unstubAllEnvs();
      }
    }, hookDeadline);

    it(
      "resolves all baselines, preserves Mainnet, and makes deploy a no-op",
      async () => {
        const publicBefore = (
          await sql("SELECT * FROM public._prisma_migrations")
        ).rows;
        expect(await run()).toBe(0);
        const state = record.boundPlacement(await placement());
        expect(state.state).toBe("ready");
        expect(state.record.checkpoint).toBeNull();
        for (const role of roles) {
          expect(state.record.receipts[role]).toBe("resolved on move");
          expect(
            (
              await sql("SELECT $1::regclass::oid::text AS oid", [
                `${role}._prisma_migrations`,
              ])
            ).rows[0].oid,
          ).toBe(state.record.splitLedgerOids![role]);
          const m = artifact.roles[role].migrations[0];
          expect(await ledgerRows(role)).toEqual([
            {
              migration_name: m.name,
              checksum: m.checksum,
              finished: true,
              active: true,
            },
          ]);
        }
        expect(
          (await sql("SELECT * FROM public._prisma_migrations")).rows,
        ).toEqual(publicBefore);
        expect(
          await runDeploySupervisor({
            artifact,
            env,
            log: (line) => lines.push(line),
          }),
        ).toBe(0);
        expect(record.boundPlacement(await placement()).record.revision).toBe(
          state.record.revision,
        );
        await unchangedRun(2);
        expect(lines.join("\n")).toContain("ready");
      },
      deadline,
    );

    it.each([
      ["catalog", "ALTER TABLE mainnet.network_fixture DROP COLUMN shared_id"],
      [
        "symmetry",
        "ALTER TABLE preprod.network_fixture ALTER COLUMN value SET DEFAULT 'drift'",
      ],
      [
        "outcome",
        "CREATE OR REPLACE FUNCTION shared.fixture_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.id:=2; RETURN NEW; END $$",
      ],
      ["dump", "ALTER TABLE shared.shared_fixture REPLICA IDENTITY FULL"],
    ])(
      "refuses %s drift without recording a step",
      async (_name, statement) => {
        await sql(statement);
        await unchangedRun(2);
        expect(
          (
            await sql(
              "SELECT count(*)::int AS count FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[]) AND c.relname='_prisma_migrations'",
              [roles],
            )
          ).rows[0].count,
        ).toBe(0);
        expect(record.boundPlacement(await placement()).record.revision).toBe(
          "0",
        );
      },
      deadline,
    );

    it(
      "refuses a reference equal to the target",
      async () => {
        await unchangedRun(2, {
          env: { ...env, NETWORK_MOVE_REFERENCE_URL: url(database) },
        });
      },
      deadline,
    );
    it(
      "refuses a move-origin reference with current ledgers",
      async () => {
        expect(await run()).toBe(0);
        await sql(
          "UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(payload,'{receipts}',$1::jsonb)",
          [
            JSON.stringify(
              Object.fromEntries(roles.map((r) => [r, "applied on empty"])),
            ),
          ],
        );
        const movedReference = database;
        const movedState = record.boundPlacement(await placement());
        expect(movedState.state).toBe("ready");
        expect(movedState.record.origin).toBe("move");
        database = await create("register_other_");
        env = {
          ...environment(database),
          NETWORK_MOVE_REFERENCE_URL: url(movedReference),
        };
        await setupMoved();
        await unchangedRun(2);
      },
      deadline,
    );
    it(
      "refuses a reference whose bound ledger is absent",
      async () => {
        try {
          await sql(
            "ALTER TABLE mainnet._prisma_migrations RENAME TO absent_ledger",
            undefined,
            reference,
          );
          await unchangedRun(2);
        } finally {
          await sql(
            "ALTER TABLE mainnet.absent_ledger RENAME TO _prisma_migrations",
            undefined,
            reference,
          );
        }
      },
      deadline,
    );
    it(
      "refuses an unavailable destination before writing a step",
      async () => {
        await unchangedRun(2, {
          env: {
            ...env,
            DATABASE_URL_UNPOOLED: url(
              "missing_" + randomUUID().replaceAll("-", ""),
            ),
          },
        });
      },
      deadline,
    );

    it.each(roles)(
      "refuses an inexact %s reference ledger",
      async (role) => {
        const m = artifact.roles[role].migrations[0];
        try {
          await sql(
            `UPDATE ${ledgerName(role)} SET checksum=$1`,
            ["0".repeat(64)],
            reference,
          );
          await unchangedRun(2);
        } finally {
          await sql(
            `UPDATE ${ledgerName(role)} SET checksum=$1`,
            [m.checksum],
            reference,
          );
        }
      },
      deadline,
    );
    it(
      "refuses a reference without empty-origin receipts",
      async () => {
        try {
          await sql(
            "UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(payload,'{receipts,shared}','\"resolved on move\"')",
            undefined,
            reference,
          );
          const ref = record.boundPlacement(await placement(reference));
          expect(ref.state).toBe("ready");
          expect(ref.record.origin).toBe("empty");
          expect(ref.record.receipts.shared).toBe("resolved on move");
          await unchangedRun(2);
        } finally {
          await sql(
            "UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(payload,'{receipts,shared}','\"applied on empty\"')",
            undefined,
            reference,
          );
        }
      },
      deadline,
    );

    it.each(["checkpoint", "pending"] as const)(
      "refuses an empty-origin reference with %s and current ledgers",
      async (kind) => {
        const original = (
          await sql(
            "SELECT payload FROM public.sokosumi_network_placement",
            undefined,
            reference,
          )
        ).rows[0].payload;
        try {
          if (kind === "checkpoint") await checkpoint("shared", reference);
          else
            await sql(
              "UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(payload,'{receipts,preprod}','\"pending\"')",
              undefined,
              reference,
            );
          const checked = await withPlacement(
            admitDestination("deploy", "shared", environment(reference)),
            async ({ db, state }) => {
              const ref = record.boundPlacement(state);
              expect(ref.state).toBe(
                kind === "checkpoint" ? "ready" : "pending",
              );
              expect(ref.record.origin).toBe("empty");
              expect(Boolean(ref.record.checkpoint)).toBe(
                kind === "checkpoint",
              );
              await db.query("BEGIN; SET LOCAL row_security=off");
              try {
                for (const role of roles)
                  expect(
                    (
                      await ledger.inspectLedger(
                        db,
                        ref.record,
                        role,
                        artifact.roles[role].migrations,
                      )
                    ).state,
                  ).toBe("L-CURRENT");
              } finally {
                await db.query("ROLLBACK");
              }
              return ref;
            },
          );
          expect(checked.outcome).toBe("done");
          await unchangedRun(2);
        } finally {
          await sql(
            "UPDATE public.sokosumi_network_placement SET revision=$1,payload=$2::jsonb",
            [original.revision, JSON.stringify(original)],
            reference,
          );
        }
      },
      deadline,
    );

    it(
      "fails a later ledger refusal after sealing a reconciled current ledger",
      async () => {
        await boundLedger("shared", "current");
        await boundLedger("mainnet", "mismatch");
        const before = record.boundPlacement(await placement()).record;
        const tables = await preserved(true);
        expect(
          await run({
            resolveChild: async () => {
              throw Error("No child required.");
            },
          }),
        ).toBe(1);
        const after = record.boundPlacement(await placement());
        expect(after.state).toBe("pending");
        expect(BigInt(after.record.revision)).toBeGreaterThan(
          BigInt(before.revision),
        );
        expect(after.record.checkpoint).toBeNull();
        expect(after.record.receipts).toEqual({
          shared: "resolved on move",
          mainnet: "pending",
          preprod: "pending",
        });
        expect(await preserved(true)).toEqual(tables);
        expect(lines.join("\n")).toContain("L-MISMATCH");
        expect(lines.join("\n")).toContain("step=preprod status=not-run");
      },
      deadline,
    );

    it(
      "fails when the final placement is pending after the last child",
      async () => {
        expect(
          await run({
            resolveChild: async (options) => {
              const result = await runResolveChild(options);
              if (options.destination.role === "preprod")
                await sql(
                  "UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(payload,'{receipts,shared}','\"pending\"')",
                );
              return result;
            },
          }),
        ).toBe(1);
        const final = record.boundPlacement(await placement());
        expect(final.state).toBe("pending");
        expect(final.record.checkpoint).toBeNull();
        expect(final.record.receipts).toEqual({
          shared: "pending",
          mainnet: "resolved on move",
          preprod: "resolved on move",
        });
        for (const role of roles)
          expect(await ledgerRows(role)).toEqual([
            {
              migration_name: artifact.roles[role].migrations[0].name,
              checksum: artifact.roles[role].migrations[0].checksum,
              finished: true,
              active: true,
            },
          ]);
      },
      deadline,
    );

    it(
      "refuses non-prefix sealed receipts without writes",
      async () => {
        await boundLedger("preprod", "current");
        await sql(
          "UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(payload,'{receipts,preprod}','\"resolved on move\"')",
        );
        const before = record.boundPlacement(await placement());
        expect(before.state).toBe("pending");
        expect(before.record.receipts).toEqual({
          shared: "pending",
          mainnet: "pending",
          preprod: "resolved on move",
        });
        await unchangedRun(2);
        expect(lines.join("\n")).toContain("non-prefix receipts");
      },
      deadline,
    );

    it.each([
      "old-public",
      "unrecorded-split",
      "invalid",
      "contradictory receipt",
    ])(
      "refuses %s placement unchanged",
      async (kind) => {
        if (kind === "old-public")
          await sql(
            "DROP TABLE public.sokosumi_network_placement; ALTER TABLE mainnet.network_fixture SET SCHEMA public; DROP SCHEMA shared CASCADE; DROP SCHEMA mainnet CASCADE; DROP SCHEMA preprod CASCADE",
          );
        else if (kind === "unrecorded-split")
          await sql("DROP TABLE public.sokosumi_network_placement");
        else if (kind === "invalid")
          await sql(
            "ALTER SCHEMA mainnet RENAME TO temp_network; ALTER SCHEMA preprod RENAME TO mainnet; ALTER SCHEMA temp_network RENAME TO preprod",
          );
        else
          await sql(
            "UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(payload,'{receipts,shared}','\"applied on empty\"')",
          );
        if (kind === "invalid")
          expect(
            (await preserved()).some(
              (table) =>
                table.schema === "preprod" &&
                originalMainnet.get(database)?.includes(table.oid),
            ),
          ).toBe(true);
        const before = await preserved();
        expect(await run()).toBe(2);
        expect(await preserved()).toEqual(before);
        expect(lines.join("\n")).toContain(
          kind === "contradictory receipt" ? "contradictory" : kind,
        );
      },
      deadline,
    );

    it(
      "refuses unfinished empty-origin bootstrap unchanged",
      async () => {
        const moved = database;
        database = await create("register_empty_");
        env = {
          ...environment(database),
          NETWORK_MOVE_REFERENCE_URL: url(reference),
        };
        const before = await preserved();
        expect(
          await runBootstrapDeploy({
            artifact,
            env: { ...env, NETWORK_BOOTSTRAP_TEMPLATE_URL: url(template) },
            child: async () => ({
              code: 1,
              signal: null,
              output: "",
              retryable: false,
            }),
            log: (line) => lines.push(line),
          }),
        ).toBe(1);
        expect(await run()).toBe(2);
        expect(await preserved()).toEqual(before);
        expect(lines.join("\n")).toContain("open checkpoint");
        expect(
          await runReconcile(["--close"], {
            artifact,
            env,
            log: (line) => lines.push(line),
          }),
        ).toBe(0);
        await unchangedRun(2);
        expect(lines.join("\n")).toContain("origin empty");
        await admin.query(`DROP DATABASE ${quote(moved)} WITH (FORCE)`);
        owned.splice(owned.indexOf(moved), 1);
      },
      deadline,
    );

    it(
      "refuses an empty-origin record with complete baseline schemas",
      async () => {
        database = await create("register_empty_complete_");
        env = {
          ...environment(database),
          NETWORK_MOVE_REFERENCE_URL: url(reference),
        };
        expect(
          await runBootstrapDeploy({
            artifact,
            env: { ...env, NETWORK_BOOTSTRAP_TEMPLATE_URL: url(template) },
            log: (line) => lines.push(line),
          }),
        ).toBe(0);
        await sql(
          "INSERT INTO shared.shared_fixture VALUES(1); INSERT INTO mainnet.network_fixture VALUES(1,1,'mainnet-preserved')",
        );
        await sql(
          "UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(payload,'{receipts}',$1::jsonb)",
          [
            JSON.stringify(
              Object.fromEntries(roles.map((role) => [role, "pending"])),
            ),
          ],
        );
        await unchangedRun(2);
        expect(lines.join("\n")).toContain("pending origin empty");
      },
      deadline,
    );

    it.each(["empty", "current"] as const)(
      "resumes a reconciled %s ledger and seals its receipt",
      async (kind) => {
        await boundLedger("shared", kind);
        expect(await run()).toBe(0);
        expect(record.boundPlacement(await placement()).state).toBe("ready");
      },
      deadline,
    );
    it.each(["unfinished", "mismatch", "corrupt"] as const)(
      "refuses a bound %s ledger before later roles",
      async (kind) => {
        await boundLedger("shared", kind);
        await unchangedRun(2);
        expect(lines.join("\n")).toContain(`L-${kind.toUpperCase()}`);
      },
      deadline,
    );

    it(
      "refuses a bound ledger with unreadable column types",
      async () => {
        await boundLedger("shared", "current");
        await sql(
          "ALTER TABLE shared._prisma_migrations ALTER COLUMN checksum TYPE text",
        );
        await unchangedRun(2);
        expect(lines.join("\n")).toContain("L-BAD");
      },
      deadline,
    );
    it(
      "keeps a successful resolve unsealed unless the baseline row exists",
      async () => {
        expect(
          await run({
            resolveChild: async () => ({
              code: 0,
              signal: null,
              output: "",
              retryable: false,
            }),
          }),
        ).toBe(1);
        const state = record.boundPlacement(await placement());
        expect(state.record.checkpoint?.role).toBe("shared");
        expect(state.record.receipts.shared).toBe("pending");
      },
      deadline,
    );
    it(
      "keeps a checkpoint open if the closing transaction loses its backend",
      async () => {
        const end = record.stepEnd;
        vi.spyOn(record, "stepEnd").mockImplementation(
          async (db, revision, step) => {
            await sql(
              "SELECT pg_catalog.pg_terminate_backend(pid,5000) FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND application_name='network-rehearsal'",
            );
            return end(db, revision, step);
          },
        );
        expect(await run()).toBe(1);
        const state = record.boundPlacement(await placement());
        expect(state.record.checkpoint?.role).toBe("shared");
        expect(state.record.receipts.shared).toBe("pending");
      },
      deadline,
    );

    it(
      "leaves failed resolve open, requires reconcile, and resumes sealed roles",
      async () => {
        expect(
          await run({
            resolveChild: async (options) =>
              options.destination.role === "mainnet"
                ? { code: 1, signal: null, output: "", retryable: false }
                : runResolveChild(options),
          }),
        ).toBe(1);
        let state = record.boundPlacement(await placement());
        expect(state.record.receipts.shared).toBe("resolved on move");
        expect(state.record.checkpoint?.role).toBe("mainnet");
        await unchangedRun(2);
        expect(lines.join("\n")).toContain("reconcile");
        expect(
          await runReconcile(["--close"], {
            artifact,
            env,
            log: (line) => lines.push(line),
          }),
        ).toBe(0);
        const shared = await ledgerRows("shared");
        expect(await run()).toBe(0);
        expect(await ledgerRows("shared")).toEqual(shared);
        state = record.boundPlacement(await placement());
        expect(state.state).toBe("ready");
      },
      deadline,
    );
    it(
      "seals a reconciled completed resolve without invoking it again",
      async () => {
        expect(
          await run({
            resolveChild: async (options) => {
              const outcome = await runResolveChild(options);
              return options.destination.role === "mainnet"
                ? { ...outcome, code: 1, retryable: false }
                : outcome;
            },
          }),
        ).toBe(1);
        await unchangedRun(2);
        expect(lines.join("\n")).toContain("reconcile");
        expect(
          await runReconcile(["--close"], {
            artifact,
            env,
            log: (line) => lines.push(line),
          }),
        ).toBe(0);
        expect(await run()).toBe(0);
        expect(record.boundPlacement(await placement()).state).toBe("ready");
      },
      deadline,
    );
    it(
      "refuses a changed ledger on an already sealed role",
      async () => {
        expect(
          await run({
            resolveChild: async (options) =>
              options.destination.role === "mainnet"
                ? { code: 1, signal: null, output: "", retryable: false }
                : runResolveChild(options),
          }),
        ).toBe(1);
        expect(
          await runReconcile(["--close"], {
            artifact,
            env,
            log: (line) => lines.push(line),
          }),
        ).toBe(0);
        await sql("UPDATE shared._prisma_migrations SET checksum=$1", [
          "0".repeat(64),
        ]);
        await unchangedRun(2);
      },
      deadline,
    );
    it(
      "refuses added application tables in the closing transaction",
      async () => {
        expect(
          await run({
            resolveChild: async (options) => {
              const result = await runResolveChild(options);
              if (options.destination.role === "mainnet")
                await sql("CREATE TABLE mainnet.stray(id int)");
              return result;
            },
          }),
        ).toBe(1);
        const state = record.boundPlacement(await placement());
        expect(state.record.receipts.mainnet).toBe("pending");
        expect(state.record.checkpoint?.role).toBe("mainnet");
        expect(
          (
            await sql(
              "SELECT pg_catalog.to_regclass('preprod._prisma_migrations') IS NULL AS absent",
            )
          ).rows[0].absent,
        ).toBe(true);
      },
      deadline,
    );

    it.each(["placement", "prisma", "backend"])(
      "refuses concurrent %s work without writes",
      async (kind) => {
        const peer = await connect(
          database,
          kind === "backend" ? "sokosumi-fixture" : undefined,
        );
        try {
          if (kind === "placement")
            await peer.query("SELECT pg_advisory_lock(40,45)");
          if (kind === "prisma")
            await peer.query("SELECT pg_advisory_lock(72707369)");
          await unchangedRun(kind === "placement" ? 75 : 2);
        } finally {
          await peer.end();
        }
      },
      deadline,
    );
    it(
      "keeps schema identity locked until the resolve child finishes",
      async () => {
        const peer = await connect();
        try {
          expect(
            await run({
              resolveChild: async (options) => {
                if (options.destination.role !== "mainnet")
                  return runResolveChild(options);
                const pid = (await peer.query("SELECT pg_backend_pid() AS pid"))
                  .rows[0].pid;
                const waiting = peer
                  .query(
                    "BEGIN; ALTER SCHEMA mainnet RENAME TO blocked_network; ROLLBACK",
                  )
                  .then(
                    () => null,
                    (error: unknown) => error,
                  );
                try {
                  const until = Date.now() + 10_000;
                  let blocked = false;
                  while (Date.now() < until) {
                    const result = await sql(
                      "SELECT EXISTS(SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND NOT granted) AS blocked",
                      [pid],
                    );
                    if (result.rows[0].blocked) {
                      blocked = true;
                      break;
                    }
                  }
                  expect(blocked).toBe(true);
                  expect(
                    (
                      await sql(
                        "SELECT pg_catalog.pg_cancel_backend($1) AS cancelled",
                        [pid],
                      )
                    ).rows[0].cancelled,
                  ).toBe(true);
                  expect(await waiting).toBeInstanceOf(Error);
                  await peer.query("ROLLBACK");
                  return await runResolveChild(options);
                } finally {
                  await sql("SELECT pg_catalog.pg_cancel_backend($1)", [pid]);
                  await waiting.catch(() => {});
                }
              },
            }),
          ).toBe(0);
          expect(record.boundPlacement(await placement()).state).toBe("ready");
        } finally {
          await peer.end();
        }
      },
      deadline,
    );
    it(
      "fails unknown when a live ledger inspection rejects",
      async () => {
        const original = ledger.inspectLedger;
        vi.spyOn(ledger, "inspectLedger").mockImplementation(
          async (db, rec, role, migrations, options) => {
            if (rec.origin === "move") throw Error("private-ledger-error");
            return original(db, rec, role, migrations, options);
          },
        );
        await unchangedRun(1);
        expect(lines.join("\n")).toContain("outcome unknown");
        expect(lines.join("\n")).not.toContain("private-ledger-error");
      },
      deadline,
    );
    it(
      "rolls back sealing if the move origin changes during a child",
      async () => {
        const before = await preserved();
        let changed: record.RecordState | undefined;
        expect(
          await registerMoveBaselines({
            artifact,
            env,
            dump: { pgDump },
            expectedOutcome,
            log: (line) => lines.push(line),
            resolveChild: async (options) => {
              const result = await runResolveChild(options);
              await witness(async (db) => {
                await db.query(
                  "BEGIN; ALTER TABLE public._prisma_migrations RENAME TO legacy_hidden",
                );
                const hash = (
                  await db.query(
                    `SELECT ${MEMBERS("'public'::regnamespace")} AS hash`,
                  )
                ).rows[0].hash;
                await db.query(
                  "UPDATE public.sokosumi_network_placement SET payload=pg_catalog.jsonb_set(pg_catalog.jsonb_set(pg_catalog.jsonb_set(pg_catalog.jsonb_set(payload - 'outside','{origin}','\"empty\"'),'{delta}','null'),'{bindings,ledgerOid}','null'),'{bindings,membership,public}',pg_catalog.to_jsonb($1::text))",
                  [hash],
                );
                await db.query("COMMIT");
              });
              changed = await witness(async (db) => {
                await db.query("BEGIN; SET LOCAL row_security=off");
                try {
                  await lockSchemas(db);
                  return await record.readPlacement(db, destination());
                } finally {
                  await db.query("ROLLBACK");
                }
              });
              return result;
            },
          }),
        ).toBe(1);
        expect(changed?.state).toBe("step");
        expect(changed && record.boundPlacement(changed).record.origin).toBe(
          "empty",
        );
        const payload = (
          await sql("SELECT payload FROM public.sokosumi_network_placement")
        ).rows[0].payload;
        expect(payload.origin).toBe("empty");
        expect(payload.receipts.shared).toBe("pending");
        expect(payload.checkpoint.role).toBe("shared");
        expect(await preserved()).toEqual(
          before
            .map((table) =>
              table.schema === "public" && table.name === "_prisma_migrations"
                ? { ...table, name: "legacy_hidden" }
                : table,
            )
            .sort(
              (a, b) =>
                a.schema.localeCompare(b.schema) ||
                a.name.localeCompare(b.name),
            ),
        );
      },
      deadline,
    );

    it(
      "leaves a checkpoint open after the holder backend is terminated",
      async () => {
        expect(
          await run({
            resolveChild: async () => {
              await sql(
                "SELECT pg_catalog.pg_terminate_backend(pid,5000) FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND application_name='network-rehearsal'",
              );
              return { code: 0, signal: null, output: "", retryable: false };
            },
          }),
        ).toBe(1);
        expect(
          record.boundPlacement(await placement()).record.checkpoint?.role,
        ).toBe("shared");
      },
      deadline,
    );

    it.each([
      ["preprod schema comment", "COMMENT ON SCHEMA preprod IS 'drift'"],
      [
        "non-marker mainnet schema comment",
        "COMMENT ON SCHEMA mainnet IS 'not a move marker'",
      ],
      [
        "forged mainnet schema marker",
        `COMMENT ON SCHEMA mainnet IS 'network-rehearsal-v1:${randomUUID()}:${"0".repeat(64)}'`,
      ],
      [
        "mainnet object comment",
        "COMMENT ON TABLE mainnet.network_fixture IS 'drift'",
      ],
    ])(
      "refuses %s drift without recording a step",
      async (_name, statement) => {
        await sql(statement);
        await unchangedRun(2);
      },
      deadline,
    );

    it("accepts a database moved by the real move with its mainnet schema marker", async () => {
      const tempDbs: string[] = [];
      const tempDir = await mkdtemp(join(root, "real-move-"));
      const createDb = async (prefix: string, sourceTemplate = "template0") => {
        const name = prefix + randomUUID().replaceAll("-", "");
        await admin.query(
          `CREATE DATABASE ${quote(name)} TEMPLATE ${quote(sourceTemplate)}`,
        );
        tempDbs.push(name);
        return name;
      };
      const dropDb = async (name: string) => {
        await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
        const index = tempDbs.indexOf(name);
        if (index >= 0) tempDbs.splice(index, 1);
      };
      try {
        // The legacy history comes from the commit the committed baselines record.
        const { commit } = JSON.parse(
          await readFile(
            join(packageRoot, "network-migrations/source.json"),
            "utf8",
          ),
        );
        execFileSync(
          "git",
          ["merge-base", "--is-ancestor", commit, "origin/main"],
          {
            cwd: repositoryRoot,
          },
        );
        const { prisma } = await archiveSource(repositoryRoot, commit, tempDir);
        const legacy = await createDb("register_legacy_");
        const legacyPrismaUrl = new URL(url(legacy));
        legacyPrismaUrl.searchParams.set("sslmode", "require");
        legacyPrismaUrl.searchParams.set("sslaccept", "strict");
        legacyPrismaUrl.searchParams.set("sslcert", join(root, "ca.pem"));
        execFileSync(
          join(packageRoot, "node_modules/.bin/prisma"),
          ["migrate", "deploy", "--config", join(prisma, "prisma.config.ts")],
          {
            cwd: packageRoot,
            env: {
              ...process.env,
              NETWORK_DEPLOY_TARGET: legacyPrismaUrl.href,
            },
            maxBuffer: 32 * 1024 * 1024,
            timeout: 240_000,
          },
        );

        const moved = await createDb("register_real_moved_", legacy);
        const movedRunId = randomUUID();
        const movedDestination = admitDestination(
          "deploy",
          "shared",
          environment(moved),
        );
        await witness(async (db) => {
          await move(
            db,
            recordTiming([]),
            "move",
            () => {},
            movedRunId,
            movedDestination.endpointDigest,
          );
          await db.query("BEGIN READ ONLY");
          try {
            expect(
              matchesMoveMarker(await readSplitCatalog(db), movedRunId),
            ).toBe(true);
          } finally {
            await db.query("ROLLBACK");
          }
        }, moved);
        await dropDb(legacy);

        // The reference is what the window builds: a bootstrap deploy of the committed baselines.
        const realRef = await createDb("register_real_ref_");
        const realTpl = await createDb("register_real_tpl_");
        expect(
          await runBootstrapDeploy({
            env: {
              ...environment(realRef),
              NETWORK_BOOTSTRAP_TEMPLATE_URL: url(realTpl),
            },
            log: () => {},
          }),
        ).toBe(0);

        expect(
          await registerMoveBaselines({
            env: {
              ...environment(moved),
              NETWORK_MOVE_REFERENCE_URL: url(realRef),
            },
            dump: { pgDump },
            log: (line) => lines.push(line),
          }),
        ).toBe(0);

        const finalState = record.boundPlacement(await placement(moved));
        expect(finalState.state).toBe("ready");
        for (const role of roles)
          expect(finalState.record.receipts[role]).toBe("resolved on move");
        const comment = (
          await sql(
            "SELECT pg_catalog.obj_description('mainnet'::regnamespace, 'pg_namespace') AS comment",
            undefined,
            moved,
          )
        ).rows[0].comment;
        expect(comment).toMatch(/^network-rehearsal-v1:/);
      } finally {
        for (const name of tempDbs.toReversed()) {
          await admin
            .query(`DROP DATABASE ${quote(name)} WITH (FORCE)`)
            .catch(() => {});
        }
        await rm(tempDir, { recursive: true, force: true });
      }
    }, 240_000);

    it(
      "refuses inherited outside child and enabled event hook in the reachable interval before any child, checkpoint, ledger, or receipt",
      async () => {
        // (1) Foreign inherited child attached to recorded mainnet relation after move commit.
        await sql(`
          CREATE SCHEMA reg_outside_ns;
          CREATE TABLE reg_outside_ns.inherited_child () INHERITS (mainnet.network_fixture);
        `);
        const childCalls: string[] = [];
        await unchangedRun(2, {
          resolveChild: async (opts) => {
            childCalls.push(opts.destination.role);
            return runResolveChild(opts);
          },
        });
        expect(childCalls).toEqual([]);
        expect(
          (
            await sql(
              "SELECT count(*)::int AS count FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[]) AND c.relname='_prisma_migrations'",
              [roles],
            )
          ).rows[0].count,
        ).toBe(0);
        const stateAfterInherit = record.boundPlacement(await placement());
        expect(stateAfterInherit.record.revision).toBe("0");
        expect(stateAfterInherit.record.checkpoint).toBeNull();
        expect(lines.join("\n")).toContain("drift source=boundary");

        // (2) Enabled event hook in the reachable interval on a fresh moved database.
        const hookDb = await create("register_hook_interval_");
        database = hookDb;
        env = {
          ...environment(hookDb),
          NETWORK_MOVE_REFERENCE_URL: url(reference),
        };
        lines = [];
        await witness(async (db) => {
          await db.query(
            "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
          );
          const previous = await record.readPlacement(db, destination());
          await db.query(ledgerSql);
          await db.query(
            "INSERT INTO public._prisma_migrations(id,checksum,finished_at,migration_name) VALUES($1,$2,now(),$3)",
            [randomUUID(), digest("legacy"), "legacy"],
          );
          await db.query(`
            CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
            CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
            CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
            CREATE SCHEMA hook_ns;
            CREATE FUNCTION hook_ns.noop_evt() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
            CREATE EVENT TRIGGER reg_interval_evt ON ddl_command_end EXECUTE FUNCTION hook_ns.noop_evt();
            ALTER EVENT TRIGGER reg_interval_evt DISABLE;
          `);
          const outside = await readOutsideSurface(db, { layout: "pre-move" });
          await record.createCanonicalSchemas(db);
          await db.query(`SET LOCAL search_path=shared,public; ${sharedSql}`);
          for (const role of ["mainnet", "preprod"])
            await db.query(
              `SET LOCAL search_path=${quote(role)},shared,public; ${networkSql}`,
            );
          await db.query("SET LOCAL search_path=pg_catalog");
          await record.createRecord(
            db,
            destination(),
            previous,
            randomUUID(),
            {
              keys: [],
              path: mainnetCatalogPath,
              quoting: "off",
              indexes: [],
              functions: [],
            },
            outside.witness,
          );
          await db.query("COMMIT");
          await db.query(
            "INSERT INTO shared.shared_fixture VALUES(1); INSERT INTO mainnet.network_fixture VALUES(1,1,'mainnet-sentinel'); INSERT INTO preprod.network_fixture VALUES(2,1,'preprod-sentinel')",
          );
          // Enable the hook in the interval between move commit and registration.
          await db.query("ALTER EVENT TRIGGER reg_interval_evt ENABLE");
        }, hookDb);
        originalMainnet.set(
          hookDb,
          (await preserved()).map((table) => table.oid),
        );

        await unchangedRun(2, {
          resolveChild: async (opts) => {
            childCalls.push(opts.destination.role);
            return runResolveChild(opts);
          },
        });
        expect(childCalls).toEqual([]);
        expect(
          (
            await sql(
              "SELECT count(*)::int AS count FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[]) AND c.relname='_prisma_migrations'",
              [roles],
            )
          ).rows[0].count,
        ).toBe(0);
        expect(record.boundPlacement(await placement()).record.revision).toBe(
          "0",
        );
        expect(lines.join("\n")).toContain("drift source=hooks");
      },
      deadline,
    );

    it(
      "refuses absent, malformed, wrong-digest outside witness, and stale reference artifact before any write",
      async () => {
        const childCalls: string[] = [];
        const spyChild: typeof runResolveChild = async (opts) => {
          childCalls.push(opts.destination.role);
          return runResolveChild(opts);
        };

        // (1) Older pending move-origin record lacking outside field: readable as pending, refused for registration.
        const savedPayload = (
          await sql("SELECT payload FROM public.sokosumi_network_placement")
        ).rows[0].payload;
        await sql(
          "UPDATE public.sokosumi_network_placement SET payload = payload - 'outside'",
        );
        const legacyState = await placement();
        expect(legacyState.state).toBe("pending");
        await unchangedRun(2, { resolveChild: spyChild });
        expect(lines.join("\n")).toContain("pending outside witness required");
        expect(childCalls).toEqual([]);

        // (2) Wrong-run / wrong-DB outside root digest.
        lines = [];
        await sql(
          "UPDATE public.sokosumi_network_placement SET payload = $1::jsonb",
          [
            JSON.stringify({
              ...savedPayload,
              outside: {
                format: OUTSIDE_SURFACE_FORMAT,
                root: "f".repeat(64),
              },
            }),
          ],
        );
        await unchangedRun(2, { resolveChild: spyChild });
        expect(lines.join("\n")).toContain("drift source=outside");
        expect(childCalls).toEqual([]);

        // (3) Malformed outside format in record -> invalid record format refusal.
        lines = [];
        await sql(
          "UPDATE public.sokosumi_network_placement SET payload = $1::jsonb",
          [
            JSON.stringify({
              ...savedPayload,
              outside: {
                format: "pg16-outside-surface-v0",
                root: "f".repeat(64),
              },
            }),
          ],
        );
        await unchangedRun(2, { resolveChild: spyChild });
        expect(lines.join("\n")).toContain("invalid record format");
        expect(childCalls).toEqual([]);

        // Restore valid payload and test stale reference artifact refusal before write.
        lines = [];
        await sql(
          "UPDATE public.sokosumi_network_placement SET payload = $1::jsonb",
          [JSON.stringify(savedPayload)],
        );
        const staleDir = await mkdtemp(join(root, "stale-artifact-"));
        for (const side of ["shared", "network"])
          await cp(join(fixtures, side), join(staleDir, side), {
            recursive: true,
          });
        await writeFile(
          join(
            staleDir,
            "shared/migrations/20261202000000_shared/migration.sql",
          ),
          `${sharedSql}\n-- stale migration bytes\n`,
        );
        await writeFile(
          join(
            staleDir,
            "network/migrations/20261202000000_network/migration.sql",
          ),
          networkSql,
        );
        const staleArtifact = buildArtifact(
          join(staleDir, "shared"),
          join(staleDir, "network"),
        );
        await unchangedRun(2, {
          artifact: staleArtifact,
          resolveChild: spyChild,
        });
        expect(childCalls).toEqual([]);
        expect(record.boundPlacement(await placement()).record.revision).toBe(
          "0",
        );
      },
      deadline,
    );

    it(
      "resolves a witnessed move with pre-existing outside objects and revalidates partial-resume against the original witness",
      async () => {
        const richDb = await create("register_rich_outside_");
        database = richDb;
        env = {
          ...environment(richDb),
          NETWORK_MOVE_REFERENCE_URL: url(reference),
        };
        lines = [];
        let capturedRoot = "";
        await witness(async (db) => {
          await db.query(
            "SET search_path=pg_catalog; SET row_security=off; SELECT pg_catalog.pg_advisory_lock(40,45); BEGIN",
          );
          const previous = await record.readPlacement(db, destination());
          await db.query(ledgerSql);
          await db.query(
            "INSERT INTO public._prisma_migrations(id,checksum,finished_at,migration_name) VALUES($1,$2,now(),$3)",
            [randomUUID(), digest("legacy"), "legacy"],
          );
          await db.query(`
            CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
            CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
            CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
            CREATE SCHEMA host_extra;
            CREATE EXTENSION hstore WITH SCHEMA host_extra;
            CREATE TABLE host_extra.items (id int PRIMARY KEY, note text DEFAULT 'ok');
            INSERT INTO host_extra.items VALUES (1, 'kept');
            CREATE VIEW public.host_ext_view AS SELECT id, note FROM host_extra.items;
            ALTER EXTENSION hstore ADD VIEW public.host_ext_view;
            CREATE FUNCTION host_extra.noop_evt() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
            CREATE EVENT TRIGGER host_disabled_evt ON ddl_command_end EXECUTE FUNCTION host_extra.noop_evt();
            ALTER EVENT TRIGGER host_disabled_evt DISABLE;
          `);
          const outside = await readOutsideSurface(db, { layout: "pre-move" });
          capturedRoot = outside.witness.root;
          await record.createCanonicalSchemas(db);
          await db.query(`SET LOCAL search_path=shared,public; ${sharedSql}`);
          for (const role of ["mainnet", "preprod"])
            await db.query(
              `SET LOCAL search_path=${quote(role)},shared,public; ${networkSql}`,
            );
          await db.query("SET LOCAL search_path=pg_catalog");
          await record.createRecord(
            db,
            destination(),
            previous,
            randomUUID(),
            {
              keys: [],
              path: mainnetCatalogPath,
              quoting: "off",
              indexes: [],
              functions: [],
            },
            outside.witness,
          );
          await db.query("COMMIT");
          await db.query(
            "INSERT INTO shared.shared_fixture VALUES(1); INSERT INTO mainnet.network_fixture VALUES(1,1,'mainnet-preserved'); INSERT INTO preprod.network_fixture VALUES(2,1,'preprod-preserved')",
          );
        }, richDb);
        originalMainnet.set(
          richDb,
          (await preserved()).map((table) => table.oid),
        );

        // Step 1: fail on mainnet after shared seals, then reconcile open checkpoint.
        expect(
          await run({
            resolveChild: async (opts) =>
              opts.destination.role === "mainnet"
                ? { code: 1, signal: null, output: "", retryable: false }
                : runResolveChild(opts),
          }),
        ).toBe(1);
        expect(
          await runReconcile(["--close"], {
            artifact,
            env,
            log: (line) => lines.push(line),
          }),
        ).toBe(0);
        const midState = record.boundPlacement(await placement());
        expect(midState.record.receipts).toEqual({
          shared: "resolved on move",
          mainnet: "pending",
          preprod: "pending",
        });
        expect(
          midState.record.origin === "move" && midState.record.outside?.root,
        ).toBe(capturedRoot);

        // Step 2: mutate outside before resume -> resume must refuse against original witness without advancing mainnet!
        await sql("CREATE TABLE host_extra.late_mutation (id int)");
        lines = [];
        await unchangedRun(2);
        expect(lines.join("\n")).toContain("drift source=outside");
        expect(
          (
            await sql(
              "SELECT pg_catalog.to_regclass('mainnet._prisma_migrations') IS NULL AS absent",
            )
          ).rows[0].absent,
        ).toBe(true);

        // Step 3: undo late mutation so outside matches original witness again -> resume completes cleanly!
        await sql("DROP TABLE host_extra.late_mutation");
        lines = [];
        expect(await run()).toBe(0);
        const finalState = record.boundPlacement(await placement());
        expect(finalState.state).toBe("ready");
        expect(
          finalState.record.origin === "move" &&
            finalState.record.outside?.root,
        ).toBe(capturedRoot);
        for (const role of roles)
          expect(finalState.record.receipts[role]).toBe("resolved on move");
      },
      deadline,
    );
  },
);
