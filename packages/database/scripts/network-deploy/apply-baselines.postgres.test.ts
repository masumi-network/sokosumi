import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { quote, readSplitCatalog } from "../network-rehearsal/catalog.js";
import { assertSplitCrossingKeys } from "../network-rehearsal/crossing-keys.js";
import { buildArtifact, packageRoot } from "./artifact.js";
import { runBootstrapDeploy } from "./bootstrap.js";
import { runDeploySupervisor } from "./supervisor.js";

const hookDeadline = 240_000;
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const notEmpty =
  "apply-baselines refused: the database is not empty. Use a new, empty database. For an agent database run pnpm db:down --force, then pnpm db:up.";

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
  "apply-baselines builds an empty database like a bootstrap deploy",
  () => {
    let server: ReturnType<typeof spawn>, closed: Promise<unknown>;
    let output: AsyncIterator<string>;
    let root: string, port: number;
    let ssl: { ca: Buffer } | false;
    let admin: pg.Client;
    let reference: Awaited<ReturnType<typeof read>>;
    const owned: string[] = [];

    async function connect(database: string) {
      const db = new pg.Client({
        host: "127.0.0.1",
        port,
        user: "canary_user",
        password: "canary_pw",
        database,
        ssl,
        connectionTimeoutMillis: 5000,
      });
      await db.connect();
      return db;
    }
    async function create() {
      const name = `apply_${randomUUID().replaceAll("-", "")}`;
      await admin.query(`CREATE DATABASE ${quote(name)} TEMPLATE template0`);
      owned.push(name);
      return name;
    }
    async function read(database: string) {
      const db = await connect(database);
      try {
        await db.query("BEGIN READ ONLY");
        // Ledgers record when each history ran; the placement record is the bootstrap's own bookkeeping.
        const catalog = (await readSplitCatalog(db)).filter(
          (r) =>
            ![r.table, r.kind === "table" && r.name].some(
              (name) =>
                name === "_prisma_migrations" ||
                name === "sokosumi_network_placement",
            ),
        );
        const vendors = await db.query<{ id: string }>(
          "SELECT id FROM shared.vendor ORDER BY id",
        );
        return { catalog, vendors: vendors.rows.map((row) => row.id) };
      } finally {
        await db.end();
      }
    }
    async function relations(database: string) {
      const db = await connect(database);
      try {
        return (
          await db.query(
            "SELECT n.nspname, c.relname FROM pg_catalog.pg_namespace n LEFT JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema' ORDER BY 1, 2",
          )
        ).rows;
      } finally {
        await db.end();
      }
    }
    function apply(database: string, schemaNames: Record<string, string>) {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !key.startsWith("DATABASE_SCHEMA_"),
        ),
      );
      return spawnSync(
        "pnpm",
        [
          "exec",
          "tsx",
          "scripts/network-deploy/apply-baselines.ts",
          `postgresql://canary_user:canary_pw@127.0.0.1:${port}/${database}`,
        ],
        {
          cwd: packageRoot,
          env: { ...env, ...schemaNames },
          encoding: "utf8",
          timeout: 180_000,
        },
      );
    }

    beforeAll(async () => {
      root = await mkdtemp(join(packageRoot, ".network-deploy-apply-"));
      port = await freePort();
      server = spawn(
        "bash",
        [
          join(import.meta.dirname, "__fixtures__", "postgres.sh"),
          String(port),
        ],
        { stdio: ["pipe", "pipe", "inherit"] },
      );
      closed = once(server, "close");
      output = createInterface({ input: server.stdout! })[
        Symbol.asyncIterator
      ]();
      const first = await output.next();
      if (first.done || !first.value.startsWith("CA "))
        throw new Error("Missing test CA.");
      const ca = Buffer.from(first.value.slice(3), "base64");
      const cert = join(root, "ca.pem");
      await writeFile(cert, ca);
      vi.stubEnv("NETWORK_DEPLOY_CA_FILE", cert);
      server.stdin!.write("match\n");
      if ((await output.next()).value !== "READY")
        throw new Error("TLS fixture unavailable.");
      ssl = { ca };
      admin = await connect("postgres");
      const [bootstrapped, template] = [await create(), await create()];
      const url = (name: string) =>
        `postgresql://canary_user:canary_pw@127.0.0.1:${port}/${name}?sslmode=verify-full&channel_binding=require`;
      expect(
        await runBootstrapDeploy({
          env: {
            ...names,
            DATABASE_URL_UNPOOLED: url(bootstrapped),
            NETWORK_BOOTSTRAP_TEMPLATE_URL: url(template),
          },
          log: () => {},
        }),
      ).toBe(0);
      reference = await read(bootstrapped);

      // Start at the deployed history. A fresh replay cannot detect a rename
      // or replacement of a table already bound to a placement record.
      const base = process.env.MIGRATION_UPGRADE_BASE || "origin/main";
      const archive = join(root, "base.tar");
      execFileSync(
        "git",
        ["archive", "-o", archive, base, "--", "network-migrations"],
        { cwd: packageRoot },
      );
      execFileSync("tar", ["-xf", archive, "-C", root]);
      const dir = join(root, "network-migrations");
      const upgrade = await create();
      const env = { ...names, DATABASE_URL_UNPOOLED: url(upgrade) };
      expect(
        await runBootstrapDeploy({
          artifact: buildArtifact(join(dir, "shared"), join(dir, "network")),
          env: { ...env, NETWORK_BOOTSTRAP_TEMPLATE_URL: url(template) },
        }),
      ).toBe(0);
      expect(
        await runDeploySupervisor({ env }),
        "Guarded upgrade failed. Check table renames, replacements and cross-schema dependencies.",
      ).toBe(0);
      expect((await read(upgrade)).catalog).toEqual(reference.catalog);
      // The entry is a local tool: the rest runs on the same server without TLS.
      await admin.end();
      server.stdin!.write("plain\n");
      if ((await output.next()).value !== "READY")
        throw new Error("Plain fixture unavailable.");
      ssl = false;
      admin = await connect("postgres");
    }, hookDeadline);

    afterAll(async () => {
      vi.unstubAllEnvs();
      try {
        for (const name of owned)
          await admin?.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
        await admin?.end();
      } finally {
        server?.stdin?.end();
        await closed;
        await rm(root, { recursive: true, force: true });
      }
    }, hookDeadline);

    it("installs all Network-to-shared keys twice and shared-to-Mainnet keys once", () => {
      // Core's crossing-keys.test.ts checks this manifest against the full Prisma schema.
      assertSplitCrossingKeys(reference.catalog);
    });

    it(
      "builds the bootstrap catalog on all three schemas, seeds the same vendors, and refuses a second run",
      async () => {
        const database = await create();
        expect(apply(database, names).status).toBe(0);
        const applied = await read(database);
        expect(applied.catalog).toEqual(reference.catalog);
        expect(applied.vendors.length).toBe(reference.vendors.length);
        expect(
          applied.vendors.every((id) => reference.vendors.includes(id)),
        ).toBe(true);
        const before = await relations(database);
        const again = apply(database, names);
        expect(again.status).toBe(2);
        expect(again.stderr).toContain(notEmpty);
        expect(await relations(database)).toEqual(before);
      },
      hookDeadline,
    );

    it.each(["sokosumi_network_placement", "_prisma_migrations"])(
      "refuses a database holding public.%s before any write",
      async (table) => {
        const database = await create();
        const db = await connect(database);
        await db.query(`CREATE TABLE public.${quote(table)} (id integer)`);
        await db.end();
        const before = await relations(database);
        const result = apply(database, names);
        expect(result.status).toBe(2);
        expect(result.stderr).toContain(notEmpty);
        expect(await relations(database)).toEqual(before);
      },
      hookDeadline,
    );

    it.each([{}, { ...names, DATABASE_SCHEMA_PREPROD: "public" }])(
      "refuses unless the three schema names are the literal names, before any write",
      async (schemaNames) => {
        const database = await create();
        const before = await relations(database);
        const result = apply(database, schemaNames);
        expect(result.status).toBe(2);
        expect(result.stderr).toContain(
          "apply-baselines refused: DATABASE_SCHEMA_SHARED, DATABASE_SCHEMA_MAINNET and DATABASE_SCHEMA_PREPROD must be shared, mainnet and preprod.",
        );
        expect(await relations(database)).toEqual(before);
      },
      hookDeadline,
    );
  },
);
