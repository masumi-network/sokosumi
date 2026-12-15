import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Client } from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { connect } from "../baseline-reference/replay-fixture.js";
import {
  type CatalogObject,
  objectKey,
  quote,
  readSplitCatalog,
} from "../network-rehearsal/catalog.js";
import { readAssetOutcome } from "../network-rehearsal/outcome.js";
import recorded from "../network-rehearsal/split-outcome.json" with {
  type: "json",
};
import {
  buildArtifact,
  packageRoot,
  type Role,
  roles,
  verifyArtifact,
} from "./artifact.js";
import { copyBaselines } from "./baseline-fixture.js";
import { generateBaselines } from "./baseline-generator.js";
import { childEnvironment } from "./child.js";

const source = process.env.NETWORK_DEPLOY_TEST_DATABASE_URL;
const opposite = process.env.NETWORK_BASELINE_OTHER_REFERENCE_URL;
const migration = "20261207000000_baseline";
const prisma = join(packageRoot, "node_modules/.bin/prisma");

async function withClient<T>(url: URL, run: (db: Client) => Promise<T>) {
  const db = await connect(url);
  try {
    return await run(db);
  } finally {
    await db.end();
  }
}

async function serverMajor(db: Client) {
  return Math.floor(
    Number(
      (await db.query("SHOW server_version_num")).rows[0].server_version_num,
    ) / 10000,
  );
}

function command(program: string, args: string[], env = process.env) {
  const result = spawnSync(program, args, {
    cwd: packageRoot,
    env,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 240_000,
  });
  if (result.error || result.signal || result.status === null)
    throw Error(`Fixture command did not finish: ${program}`);
  return result;
}

function deployResult(url: URL, dir: string, schema: string) {
  const target = new URL(url);
  target.searchParams.set("schema", schema);
  const side = schema === "shared" ? "shared" : "network";
  return command(
    prisma,
    ["migrate", "deploy", "--config", join(dir, side, "prisma.config.ts")],
    { ...process.env, NETWORK_DEPLOY_TARGET: target.href },
  );
}

function deploy(url: URL, dir: string, schema: string) {
  return deployResult(url, dir, schema).status;
}

/** A failed deploy reports Prisma's stderr, with any connection string removed. */
function deployOk(url: URL, dir: string, schema: string) {
  const { status, stderr } = deployResult(url, dir, schema);
  const reason = String(stderr).replace(/\S+:\/\/\S+/g, "<url>");
  assert.equal(status, 0, `deploy ${schema}: ${reason}`);
}

function deployAll(url: URL, dir: string) {
  for (const role of roles) deployOk(url, dir, role);
}

async function catalog(url: URL) {
  return withClient(url, async (db) => {
    await db.query("BEGIN READ ONLY");
    const rows = await readSplitCatalog(db);
    return rows.filter(
      (r) =>
        r.table !== "_prisma_migrations" &&
        (r.kind !== "table" || r.name !== "_prisma_migrations"),
    );
  });
}

function sameCatalog(expected: CatalogObject[], actual: CatalogObject[]) {
  const items = new Map(actual.map((row) => [objectKey(row), row]));
  for (const row of expected) {
    assert.deepEqual(items.get(objectKey(row)), row, objectKey(row));
    items.delete(objectKey(row));
  }
  assert.deepEqual([...items.keys()], []);
}

async function ledgers(url: URL) {
  return withClient(url, async (db) => {
    const rows = [];
    for (const role of roles)
      rows.push(
        (
          await db.query(
            `SELECT to_jsonb(m) AS migration FROM ${quote(role)}._prisma_migrations m ORDER BY id`,
          )
        ).rows,
      );
    return rows;
  });
}

async function files(dir: string) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}

describe.skipIf(!source)("Network baselines", () => {
  let admin: Client,
    work: string,
    out: string,
    ref: URL,
    fresh: URL,
    major: number;
  const owned: string[] = [];

  async function create(template?: URL) {
    const name = "baseline_" + randomUUID().replaceAll("-", "");
    await admin.query(
      `CREATE DATABASE ${quote(name)} TEMPLATE ${quote(template?.pathname.slice(1) ?? "template0")}`,
    );
    owned.push(name);
    return new URL(name, source);
  }

  async function reference() {
    // A round trip: the reference is built from the committed baselines.
    const url = await create();
    deployAll(url, copyBaselines(work));
    // The split layout the generator reads has no ledger in its schemas.
    await withClient(url, async (db) => {
      for (const role of roles)
        await db.query(`DROP TABLE ${quote(role)}._prisma_migrations`);
    });
    return url;
  }

  beforeAll(async () => {
    admin = await connect(new URL(source!));
    major = await serverMajor(admin);
    work = await mkdtemp(join(packageRoot, ".baseline-"));
    out = join(work, "output");
    ref = await reference();
    await withClient(ref, (db) => generateBaselines(db, out, migration));
    fresh = await create();
    deployAll(fresh, out);
  }, 300_000);

  afterAll(async () => {
    try {
      for (const name of owned.toReversed())
        await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
    } finally {
      await admin?.end();
      if (work) await rm(work, { recursive: true, force: true });
    }
  }, 300_000);

  it(
    "B1 reproduces the complete split catalog",
    async () => sameCatalog(await catalog(ref), await catalog(fresh)),
    30_000,
  );

  it("B2 reproduces the recorded routines and triggers", async () => {
    const outcome = (url: URL) =>
      withClient(url, async (db) => {
        await db.query("BEGIN READ ONLY");
        await readSplitCatalog(db);
        return readAssetOutcome(db);
      });
    const result = await outcome(fresh);
    assert.deepEqual(result, recorded);
    assert.deepEqual(result, await outcome(ref));
  }, 30_000);

  it("B4 admits the generated histories with each role's child environment", async () => {
    vi.stubEnv("PG_DUMP", undefined);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const artifact = buildArtifact(join(out, "shared"), join(out, "network"));
    const dest = new URL(fresh);
    dest.searchParams.set("sslmode", "verify-full");
    const environment = (role: Role) =>
      childEnvironment(
        { role, transport: "tls", prismaUrl: dest.href },
        "baseline",
      );
    for (const role of ["shared", "network"]) {
      assert.deepEqual(
        await readFile(join(out, role, "prisma.config.ts")),
        await readFile(
          join(import.meta.dirname, "__fixtures__", role, "prisma.config.ts"),
        ),
      );
    }
    assert.deepEqual(
      await verifyArtifact(artifact, {
        shared: environment("shared"),
        mainnet: environment("mainnet"),
        preprod: environment("preprod"),
      }),
      artifact,
    );
  }, 30_000);

  it("writes only inside the output directory and cleans up a failed write", async () => {
    const parent = await mkdtemp(join(work, "parent-"));
    const dir = join(parent, "out");
    await mkdir(dir);
    await chmod(parent, 0o555);
    try {
      await withClient(ref, (db) => generateBaselines(db, dir, migration));
      assert.deepEqual(await readdir(parent), ["out"]);
      assert.deepEqual((await readdir(dir)).sort(), ["network", "shared"]);
    } finally {
      await chmod(parent, 0o755);
    }
    const failed = join(parent, "failed");
    await withClient(ref, async (db) => {
      await expect(
        generateBaselines(db, failed, "a".repeat(256)),
      ).rejects.toMatchObject({
        code: "ENAMETOOLONG",
      });
      assert.deepEqual(await readdir(failed), []);
      await expect(
        generateBaselines(db, join(parent, "missing", "out"), migration),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
      assert.deepEqual((await readdir(parent)).sort(), ["failed", "out"]);
    });
  }, 30_000);

  it("B5 a second deploy preserves every ledger row and the catalog", async () => {
    const target = await create(fresh);
    const before = await ledgers(target);
    const schema = await catalog(target);
    const next = join(work, "regenerated");
    await withClient(ref, (db) => generateBaselines(db, next, migration));
    deployAll(target, next);
    assert.deepEqual(await ledgers(target), before);
    sameCatalog(schema, await catalog(target));
  }, 30_000);

  it.each(["shared", "mainnet"] as const)(
    "%s checks SQL function bodies in the next migration of the same deploy",
    async (schema) => {
      const target = await create();
      if (schema === "mainnet") deployOk(target, out, "shared");
      const side = schema === "shared" ? "shared" : "network";
      const dir = await mkdtemp(join(work, "follow-up-"));
      await cp(join(out, side), join(dir, side), { recursive: true });
      const name = "20261207000001_bad_function";
      const followUp = join(dir, side, "migrations", name);
      await mkdir(followUp);
      await writeFile(
        join(followUp, "migration.sql"),
        "CREATE FUNCTION broken() RETURNS int LANGUAGE sql AS $$ SELECT id FROM missing_baseline_table $$;",
      );
      let message = "";
      try {
        deployOk(target, dir, schema);
      } catch (error) {
        message = String(error);
      }
      // The failure message carries Prisma's error and no connection string.
      expect(message).toContain(
        'relation "missing_baseline_table" does not exist',
      );
      expect(message).not.toContain("://");
      const failure = await withClient(target, (db) =>
        db.query(
          `SELECT logs FROM ${quote(schema)}._prisma_migrations WHERE migration_name = $1 AND finished_at IS NULL`,
          [name],
        ),
      );
      expect(failure.rows[0]?.logs).toContain(
        'relation "missing_baseline_table" does not exist',
      );
    },
    30_000,
  );

  it.each([
    ["B6", "other", true],
    ["D4", "mainnet", false],
  ] as const)(
    "%s enforces the deployment prerequisites",
    async (_, schema, shared) => {
      const target = await create();
      if (shared) deployOk(target, out, "shared");
      const status = deploy(target, out, schema);
      const tables = await withClient(target, (db) =>
        db.query(
          "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname=$1 AND tablename <> '_prisma_migrations'",
          [schema],
        ),
      );
      assert.deepEqual(tables.rows, []);
      expect(status).not.toBe(0);
    },
    30_000,
  );

  it.for([
    [
      "missing schema",
      "DROP SCHEMA preprod CASCADE",
      /split reference schemas/,
    ],
    ["extra schema", "CREATE SCHEMA other", /split reference schemas/],
    [
      "policy",
      "CREATE POLICY baseline_policy ON shared.vendor USING (true)",
      /policy/,
    ],
    [
      "reloptions",
      "ALTER TABLE shared.vendor SET (fillfactor=75)",
      /Unsupported attributes: .*vendor/,
    ],
    [
      "invalid index",
      "CREATE INDEX baseline_idx ON shared.vendor(slug); UPDATE pg_catalog.pg_index SET indisvalid = false WHERE indexrelid = 'shared.baseline_idx'::regclass",
      /Unsupported attributes: .*baseline_idx/,
    ],
    [
      "index that is not ready",
      "CREATE INDEX baseline_idx ON shared.vendor(slug); UPDATE pg_catalog.pg_index SET indisready = false WHERE indexrelid = 'shared.baseline_idx'::regclass",
      /Unsupported attributes: .*baseline_idx/,
    ],
    [
      "non-heap table access method",
      "CREATE ACCESS METHOD baseline_heap TYPE TABLE HANDLER heap_tableam_handler; ALTER TABLE shared.vendor SET ACCESS METHOD baseline_heap",
      /Unsupported attributes: .*vendor/,
    ],
    [
      "constraint-backed index options",
      "ALTER INDEX shared.vendor_pkey SET (fillfactor=75)",
      /Unsupported attributes: .*vendor_pkey/,
    ],
    [
      "NOT VALID on NOT NULL (PostgreSQL 18)",
      'ALTER TABLE shared.vendor ADD CONSTRAINT baseline_nn NOT NULL "logoLight" NOT VALID',
      /Unsupported attributes: .*baseline_nn/,
      18,
    ],
    [
      "NO INHERIT on NOT NULL (PostgreSQL 18)",
      "CREATE TABLE shared.baseline_extra(id int CONSTRAINT baseline_nn NOT NULL NO INHERIT)",
      /Unsupported attributes: .*baseline_nn/,
      18,
    ],
    [
      "comment",
      "COMMENT ON COLUMN shared.vendor.slug IS 'custom'",
      /Unsupported attributes: .*vendor.*slug/,
    ],
    [
      "ACL",
      "GRANT SELECT ON shared.vendor TO PUBLIC",
      /Unsupported attributes: .*vendor/,
    ],
    [
      "row type ACL",
      "REVOKE USAGE ON TYPE shared.vendor FROM PUBLIC",
      /Unsupported attributes: .*vendor/,
    ],
    [
      "owner",
      "ALTER TABLE shared.vendor OWNER TO pg_database_owner",
      /Unsupported attributes: .*vendor/,
    ],
    [
      "row security",
      "ALTER TABLE shared.vendor ENABLE ROW LEVEL SECURITY",
      /Unsupported attributes: .*vendor/,
    ],
    [
      "forced row security",
      "ALTER TABLE shared.vendor FORCE ROW LEVEL SECURITY",
      /Unsupported attributes: .*vendor/,
    ],
    [
      "trigger enablement",
      "ALTER TABLE shared.task DISABLE TRIGGER history_task_sync",
      /Unsupported attributes: .*history_task_sync/,
    ],
    [
      "persistence",
      "CREATE UNLOGGED TABLE shared.baseline_extra(id int)",
      /Unsupported attributes: .*baseline_extra/,
    ],
    [
      "default",
      "ALTER TABLE mainnet.\"CreditCost\" ALTER COLUMN unit SET DEFAULT 'mainnet'",
      /CreditCost/,
    ],
    [
      "one-sided relation",
      "CREATE TABLE preprod.baseline_extra(id int)",
      /baseline_extra/,
    ],
  ] as const)(
    "B7 refuses a reference with %s",
    { timeout: 30_000 },
    async ([, ddl, reason, onlyMajor], { skip }) => {
      skip(onlyMajor !== undefined && major !== onlyMajor);
      const copy = await create(ref);
      const dir = await mkdtemp(join(work, "refusal-"));
      await withClient(copy, async (db) => {
        await db.query(ddl);
        await expect(generateBaselines(db, dir, migration)).rejects.toThrow(
          reason,
        );
      });
      assert.deepEqual(await readdir(dir), []);
    },
  );

  it("preserves options on a plain index", async () => {
    const copy = await create(ref);
    const dir = join(work, "index-options");
    await withClient(copy, async (db) => {
      await db.query(
        "CREATE INDEX baseline_idx ON shared.vendor(slug) WITH (fillfactor=75)",
      );
      await generateBaselines(db, dir, migration);
    });
    const target = await create();
    deployOk(target, dir, "shared");
    const index = await withClient(target, (db) =>
      db.query(
        "SELECT reloptions FROM pg_catalog.pg_class WHERE oid = 'shared.baseline_idx'::regclass",
      ),
    );
    assert.deepEqual(index.rows[0].reloptions, ["fillfactor=75"]);
  }, 30_000);

  it("keeps a caller's transaction open", async () => {
    const dir = await mkdtemp(join(work, "transaction-"));
    await withClient(ref, async (db) => {
      await db.query("BEGIN");
      await expect(generateBaselines(db, dir, migration)).rejects.toThrow(
        /idle reference connection/,
      );
      assert.equal(db.getTransactionStatus(), "T");
      await db.query("ROLLBACK");
    });
    assert.deepEqual(await readdir(dir), []);
  }, 30_000);

  it("B7 validates template dollar tags", async () => {
    const copy = await create(ref);
    const dir = await mkdtemp(join(work, "refusal-"));
    const templates = join(work, "templates");
    await cp(
      join(packageRoot, "prisma/network-layout/network-trigger-bodies"),
      templates,
      { recursive: true },
    );
    await appendFile(
      join(templates, "3-history.sql"),
      "\n-- $network_template$\n",
    );
    await expect(
      withClient(copy, (db) =>
        generateBaselines(db, dir, migration, pathToFileURL(templates + "/")),
      ),
    ).rejects.toThrow(/dollar tag/);
    assert.deepEqual(await readdir(dir), []);
  }, 30_000);

  it.skipIf(!opposite)(
    "B8 deploys the opposite major's generated histories",
    async () => {
      const target = await create();
      const directory = join(work, "cross-version");
      await withClient(new URL(opposite!), async (db) => {
        assert.deepEqual([major, await serverMajor(db)].sort(), [17, 18]);
        await generateBaselines(db, directory, migration);
      });
      deployAll(target, directory);
      // PostgreSQL 17 records column nullability without a constraint name.

      const fromOtherMajor = (rows: CatalogObject[]) =>
        rows.map((row) =>
          major === 18 && row.details.constraintKind === "n"
            ? { ...row, name: "\0not-null:" + row.details.constraintColumn! }
            : row,
        );
      sameCatalog(
        fromOtherMajor(await catalog(ref)),
        fromOtherMajor(await catalog(target)),
      );
    },
    30_000,
  );

  describe("B9 independent references", () => {
    let independent: URL;
    beforeAll(async () => {
      independent = await reference();
    }, 300_000);
    it("generate byte-identical histories", async () => {
      const next = join(work, "independent");
      await withClient(independent, (db) =>
        generateBaselines(db, next, migration),
      );
      const paths = await files(out);
      assert.deepEqual(await files(next), paths);
      for (const path of paths) {
        const expected = await readFile(join(out, path));
        assert(expected.equals(await readFile(join(next, path))), path);
      }
    }, 30_000);
  });

  // B1 to B10 check this server's output; the committed bytes must be that output.
  it("the committed baselines are the PostgreSQL 17 output of this tree", async (context) => {
    const reference17 = major === 17 ? ref : opposite && new URL(opposite);
    if (!reference17) return context.skip();
    const committed = copyBaselines(work);
    const [name, ...others] = (
      await readdir(join(committed, "shared", "migrations"))
    ).filter((entry) => entry !== "migration_lock.toml");
    assert.deepEqual(others, []);
    const generated = join(work, "committed-name");
    await withClient(reference17, async (db) => {
      assert.equal(await serverMajor(db), 17);
      await generateBaselines(db, generated, name);
    });
    const paths = (await files(committed)).filter(
      (path) => path !== "source.json",
    );
    assert.deepEqual(await files(generated), paths);
    for (const path of paths) {
      const expected = await readFile(join(committed, path));
      assert(expected.equals(await readFile(join(generated, path))), path);
    }
  }, 30_000);

  // The freeze requires B10 on the exact output. It catches attributes absent from readCatalog.
  it("B10 matches the complete per-schema dumps", () => {
    const [program, ...prefix] = (process.env.PG_DUMP ?? "pg_dump").split(
      /\s+/,
    );
    for (const schema of [...roles, "public"]) {
      const dump = (url: URL) => {
        const args = [
          ...prefix,
          "--schema-only",
          `--schema=${schema}`,
          `--exclude-table=${schema}._prisma_migrations`,
          "--restrict-key=NetworkBaselines",
        ];
        if (schema === "public") args.push("--extension=*");
        if (major >= 18) args.push("--no-statistics");
        const result = command(program, [...args, url.href]);
        assert.equal(result.status, 0, `dump ${schema}`);
        return result.stdout;
      };
      const a = dump(ref),
        b = dump(fresh);
      assert(
        a.includes(schema === "public" ? "CREATE EXTENSION" : "CREATE TABLE"),
        schema,
      );
      assert(a.equals(b), `dump differs for ${schema}`);
    }
  }, 30_000);
});
