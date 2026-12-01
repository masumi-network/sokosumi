import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  digest,
  quote,
  readCatalog,
  readSplitCatalog,
} from "../../scripts/network-rehearsal/catalog.js";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURES_ROOT = fileURLToPath(
  new URL("./__fixtures__/prisma-subsets", import.meta.url),
);
const PRISMA_BIN = path.join(PACKAGE_ROOT, "node_modules/.bin/prisma");
const baseDatabaseUrl = process.env.PRISMA_SUBSETS_TEST_DATABASE_URL;

type Phase = "current" | "retired";

interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface RecordedStatement {
  text: string;
  values: unknown[];
}

interface RecordedErrorIdentity {
  name: string;
  code: string | null;
  modelName: string | null;
  driverErrorKind: string | null;
  originalCode: string | null;
  constraint: string | null;
}

const FIXTURE_SHARED_TABLES = new Set([
  "workspace",
  "taskEvent",
  "competitor_check",
  "soko_bot_delegation",
]);
const FIXTURE_NETWORK_TABLES = new Set([
  "Job",
  "Transaction",
  "task_event_charge",
  "soko_bot_delegation_job",
]);

function fixtureTableSide(table: string): "shared" | "network" | "unknown" {
  if (FIXTURE_SHARED_TABLES.has(table)) return "shared";
  if (FIXTURE_NETWORK_TABLES.has(table)) return "network";
  return "unknown";
}

function extractPrismaErrorIdentity(error: unknown): RecordedErrorIdentity {
  const err = error as {
    name?: unknown;
    code?: unknown;
    meta?: {
      modelName?: unknown;
      driverAdapterError?: {
        cause?: {
          kind?: unknown;
          originalCode?: unknown;
          constraint?: { index?: unknown };
        };
      };
    };
  };
  const cause = err?.meta?.driverAdapterError?.cause;
  return {
    name: typeof err?.name === "string" ? err.name : String(err?.name ?? ""),
    code: typeof err?.code === "string" ? err.code : null,
    modelName:
      typeof err?.meta?.modelName === "string" ? err.meta.modelName : null,
    driverErrorKind: typeof cause?.kind === "string" ? cause.kind : null,
    originalCode:
      typeof cause?.originalCode === "string" ? cause.originalCode : null,
    constraint:
      typeof cause?.constraint?.index === "string"
        ? cause.constraint.index
        : null,
  };
}

function runPrisma(
  args: string[],
  cwd: string,
  envOverrides?: Record<string, string | undefined>,
): CommandResult {
  try {
    const stdout = execFileSync(PRISMA_BIN, args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...envOverrides },
      stdio: ["pipe", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failed = error as {
      status?: number | null;
      stdout?: string;
      stderr?: string;
    };
    return {
      status: failed.status ?? 1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

function renderTemplate(
  relativeFixturePath: string,
  replacements: Record<string, string>,
): string {
  let content = readFileSync(
    path.join(FIXTURES_ROOT, relativeFixturePath),
    "utf8",
  );
  for (const [token, value] of Object.entries(replacements)) {
    content = content.replaceAll(token, value);
  }
  return content;
}

function databaseUrlFor(
  baseUrl: string,
  dbName: string,
  schema?: string,
): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${dbName}`;
  if (schema) {
    parsed.searchParams.set("schema", schema);
  } else {
    parsed.searchParams.delete("schema");
  }
  return parsed.toString();
}

function pgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if ("code" in error && typeof error.code === "string") {
    return error.code;
  }
  if ("cause" in error) {
    return pgErrorCode(error.cause);
  }
  return undefined;
}

async function expectPgErrorCode(
  run: () => Promise<unknown>,
  allowedCodes: string[],
): Promise<string> {
  try {
    await run();
  } catch (error) {
    const code = pgErrorCode(error);
    expect(
      code,
      `expected PostgreSQL SQLSTATE in ${JSON.stringify(allowedCodes)}`,
    ).toBeDefined();
    expect(allowedCodes).toContain(code);
    return code as string;
  }
  throw new Error(
    `expected query to fail with SQLSTATE in ${JSON.stringify(allowedCodes)}`,
  );
}

function buildLinkedCombinedWorkspace(
  rootDir: string,
  phase: Phase,
): {
  workDir: string;
  unionDir: string;
  sourcesSharedFile: string;
  sourcesNetworkFile: string;
  migrationsDir: string;
  configPath: string;
} {
  const workDir = path.join(
    rootDir,
    `combined-${phase}-${randomBytes(3).toString("hex")}`,
  );
  const sourcesSharedDir = path.join(workDir, "sources/shared");
  const sourcesNetworkDir = path.join(workDir, "sources/network");
  const unionDir = path.join(workDir, "union");
  const migrationsDir = path.join(workDir, "migrations");
  mkdirSync(sourcesSharedDir, { recursive: true });
  mkdirSync(sourcesNetworkDir, { recursive: true });
  mkdirSync(unionDir, { recursive: true });
  mkdirSync(migrationsDir, { recursive: true });

  const sourcesSharedFile = path.join(sourcesSharedDir, "shared.prisma");
  const sourcesNetworkFile = path.join(sourcesNetworkDir, "network.prisma");
  cpSync(
    path.join(FIXTURES_ROOT, `${phase}/canonical-shared.prisma`),
    sourcesSharedFile,
  );
  cpSync(
    path.join(FIXTURES_ROOT, `${phase}/canonical-network.prisma`),
    sourcesNetworkFile,
  );

  writeFileSync(
    path.join(unionDir, "header.prisma"),
    renderTemplate("headers/combined-header.prisma", {
      __OUTPUT__: "../gen-combined",
    }),
  );
  symlinkSync(sourcesSharedFile, path.join(unionDir, "shared.prisma"));
  symlinkSync(sourcesNetworkFile, path.join(unionDir, "network.prisma"));

  const configPath = path.join(workDir, "combined.config.ts");
  writeFileSync(
    configPath,
    renderTemplate("configs/combined.config.ts.txt", {
      __SCHEMA_PATH__: "union",
      __MIGRATIONS_PATH__: "migrations",
    }),
  );

  return {
    workDir,
    unionDir,
    sourcesSharedFile,
    sourcesNetworkFile,
    migrationsDir,
    configPath,
  };
}

function generateFixtureClient(
  rootDir: string,
  label: string,
  schemaContent: string,
): string {
  const workDir = path.join(rootDir, label);
  mkdirSync(path.join(workDir, "schema"), { recursive: true });
  writeFileSync(
    path.join(workDir, "schema/header.prisma"),
    renderTemplate("headers/side-header.prisma", { __OUTPUT__: "../gen" }),
  );
  writeFileSync(path.join(workDir, "schema/models.prisma"), schemaContent);
  writeFileSync(
    path.join(workDir, "prisma.config.ts"),
    renderTemplate("configs/generate-only.config.ts.txt", {
      __SCHEMA_PATH__: "schema",
    }),
  );
  const res = runPrisma(
    ["generate", "--no-hints", "--config", "prisma.config.ts"],
    workDir,
  );
  expect(res.status, res.stderr).toBe(0);
  return path.join(workDir, "gen");
}

function createRecordingPool(connectionString: string): {
  pool: pg.Pool;
  statements: RecordedStatement[];
} {
  const pool = new pg.Pool({ connectionString, max: 2 });
  const statements: RecordedStatement[] = [];
  const wrappedClients = new WeakSet<pg.PoolClient>();

  const record = (queryArg: unknown, valuesArg?: unknown) => {
    if (typeof queryArg === "string") {
      statements.push({
        text: queryArg,
        values: Array.isArray(valuesArg) ? [...valuesArg] : [],
      });
    } else if (queryArg && typeof queryArg === "object" && "text" in queryArg) {
      const cfg = queryArg as { text: string; values?: unknown[] };
      statements.push({
        text: cfg.text,
        values: Array.isArray(cfg.values) ? [...cfg.values] : [],
      });
    }
  };

  pool.on("connect", (client) => {
    if (wrappedClients.has(client)) return;
    wrappedClients.add(client);
    const origClientQuery = client.query.bind(client) as (
      ...qArgs: unknown[]
    ) => unknown;
    client.query = ((...qArgs: unknown[]) => {
      record(qArgs[0], qArgs[1]);
      return origClientQuery(...qArgs);
    }) as typeof client.query;
  });

  return { pool, statements };
}

// Run with PRISMA_SUBSETS_TEST_DATABASE_URL pointing at a disposable PostgreSQL
// server. The suite creates and drops only its own uniquely named databases.
describe.skipIf(!baseDatabaseUrl)(
  "52-1: restricted Prisma client PostgreSQL contract",
  () => {
    let scratchRoot = "";
    const createdDbs: string[] = [];

    async function createTempDb(suffix: string): Promise<string> {
      const dbName = `prisma_subsets_${suffix}_${randomBytes(4).toString("hex")}`;
      const admin = new pg.Client({ connectionString: baseDatabaseUrl });
      await admin.connect();
      try {
        await admin.query(`CREATE DATABASE ${quote(dbName)}`);
        createdDbs.push(dbName);
        return dbName;
      } finally {
        await admin.end();
      }
    }

    async function dropTempDb(dbName: string): Promise<void> {
      const admin = new pg.Client({ connectionString: baseDatabaseUrl });
      await admin.connect();
      try {
        await admin.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [dbName],
        );
        await admin.query(`DROP DATABASE IF EXISTS ${quote(dbName)}`);
      } finally {
        await admin.end();
      }
    }

    async function deployPhaseToFreshDb(
      phase: Phase,
      suffix: string,
    ): Promise<{
      dbName: string;
      shadowDbName: string;
      dbUrl: string;
      shadowUrl: string;
      workspace: ReturnType<typeof buildLinkedCombinedWorkspace>;
    }> {
      const dbName = await createTempDb(`${phase}_${suffix}`);
      const shadowDbName = await createTempDb(`${phase}_${suffix}_shadow`);
      const dbUrl = databaseUrlFor(baseDatabaseUrl as string, dbName, "public");
      const shadowUrl = databaseUrlFor(
        baseDatabaseUrl as string,
        shadowDbName,
        "public",
      );
      const workspace = buildLinkedCombinedWorkspace(scratchRoot, phase);

      const env = {
        FIXTURE_DATABASE_URL: dbUrl,
        FIXTURE_SHADOW_DATABASE_URL: shadowUrl,
      };
      const initRes = runPrisma(
        ["migrate", "dev", "--name", "init", "--config", "combined.config.ts"],
        workspace.workDir,
        env,
      );
      expect(initRes.status, `${initRes.stdout}\n${initRes.stderr}`).toBe(0);

      // Append SQL-only literal CHECKs and view in a dedicated migration folder
      // and apply it through `prisma migrate deploy`.
      const sqlMigDir = path.join(
        workspace.migrationsDir,
        "20990101000000_literal_checks_and_view",
      );
      mkdirSync(sqlMigDir, { recursive: true });
      cpSync(
        path.join(FIXTURES_ROOT, "sql/checks-and-view-public.sql"),
        path.join(sqlMigDir, "migration.sql"),
      );
      const deployRes = runPrisma(
        ["migrate", "deploy", "--config", "combined.config.ts"],
        workspace.workDir,
        env,
      );
      expect(deployRes.status, `${deployRes.stdout}\n${deployRes.stderr}`).toBe(
        0,
      );

      return { dbName, shadowDbName, dbUrl, shadowUrl, workspace };
    }

    beforeAll(() => {
      scratchRoot = mkdtempSync(
        path.join(os.tmpdir(), "sokosumi-prisma-subsets-pg-"),
      );
      symlinkSync(
        path.join(PACKAGE_ROOT, "node_modules"),
        path.join(scratchRoot, "node_modules"),
      );
    }, 30_000);

    afterAll(async () => {
      for (const dbName of [...createdDbs].reverse()) {
        await dropTempDb(dbName);
      }
      if (scratchRoot && existsSync(scratchRoot)) {
        rmSync(scratchRoot, { recursive: true, force: true });
      }
    }, 60_000);

    it("keeps catalog equal across generation, applies both-side edits in one migration, and reports side-config drift", async () => {
      const { dbUrl, shadowUrl, workspace } = await deployPhaseToFreshDb(
        "current",
        "lifecycle",
      );
      const env = {
        FIXTURE_DATABASE_URL: dbUrl,
        FIXTURE_SHADOW_DATABASE_URL: shadowUrl,
      };

      // Combined status, diff, and repeated deploy from another working directory.
      const otherCwd = path.join(workspace.workDir, "other-cwd");
      mkdirSync(otherCwd, { recursive: true });
      const relConfig = path.relative(otherCwd, workspace.configPath);

      const statusRes = runPrisma(
        ["migrate", "status", "--config", relConfig],
        otherCwd,
        env,
      );
      expect(statusRes.status, statusRes.stderr).toBe(0);

      const diffRes = runPrisma(
        [
          "migrate",
          "diff",
          "--config",
          "combined.config.ts",
          "--from-config-datasource",
          "--to-schema",
          "union",
          "--exit-code",
        ],
        workspace.workDir,
        env,
      );
      expect(diffRes.status, `${diffRes.stdout}\n${diffRes.stderr}`).toBe(0);

      const client = new pg.Client({ connectionString: dbUrl });
      await client.connect();
      try {
        const migCountBefore = Number(
          (
            await client.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM "_prisma_migrations"`,
            )
          ).rows[0].count,
        );
        const secondDeploy = runPrisma(
          ["migrate", "deploy", "--config", relConfig],
          otherCwd,
          env,
        );
        expect(secondDeploy.status, secondDeploy.stderr).toBe(0);
        const migCountAfter = Number(
          (
            await client.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM "_prisma_migrations"`,
            )
          ).rows[0].count,
        );
        expect(migCountAfter).toBe(migCountBefore);

        // Catalog before and after generating candidate clients must be byte-equal.
        const catalogBefore = digest(
          JSON.stringify(await readCatalog(client, ["public"])),
        );
        const c1SharedSchema = readFileSync(
          path.join(FIXTURES_ROOT, "current/c1-shared.prisma"),
          "utf8",
        );
        const c2SharedSchema = readFileSync(
          path.join(FIXTURES_ROOT, "current/c2-shared.prisma"),
          "utf8",
        );
        const c2NetworkSchema = readFileSync(
          path.join(FIXTURES_ROOT, "current/c2-network.prisma"),
          "utf8",
        );
        generateFixtureClient(scratchRoot, "pg-c1-shared", c1SharedSchema);
        generateFixtureClient(scratchRoot, "pg-c2-shared", c2SharedSchema);
        generateFixtureClient(scratchRoot, "pg-c2-network", c2NetworkSchema);
        const catalogAfterGen = digest(
          JSON.stringify(await readCatalog(client, ["public"])),
        );
        expect(catalogAfterGen).toBe(catalogBefore);

        // Compare candidate side schemas against the retained-key catalog (read-only).
        const c1Diff = runPrisma(
          [
            "migrate",
            "diff",
            "--config",
            "combined.config.ts",
            "--from-config-datasource",
            "--to-schema",
            path.join(scratchRoot, "pg-c1-shared/schema"),
            "--script",
            "--exit-code",
          ],
          workspace.workDir,
          env,
        );
        expect(c1Diff.status, `${c1Diff.stdout}\n${c1Diff.stderr}`).toBe(0);

        // Candidate 2 subset configs propose dropping opposite tables and crossing FKs
        // when compared against the canonical database (fixed negative control).
        for (const sideDir of ["pg-c2-shared", "pg-c2-network"]) {
          const c2Diff = runPrisma(
            [
              "migrate",
              "diff",
              "--config",
              "combined.config.ts",
              "--from-config-datasource",
              "--to-schema",
              path.join(scratchRoot, sideDir, "schema"),
              "--script",
              "--exit-code",
            ],
            workspace.workDir,
            env,
          );
          expect(c2Diff.status).toBe(2);
          expect(c2Diff.stdout).toContain("DROP CONSTRAINT");
          expect(c2Diff.stdout).toContain("DROP TABLE");
        }
        expect(
          digest(JSON.stringify(await readCatalog(client, ["public"]))),
        ).toBe(catalogBefore);

        // Both-side edit in one combined migration using the separate shadow database.
        const migDirsBeforeEdit = readdirSync(workspace.migrationsDir).sort();
        writeFileSync(
          workspace.sourcesSharedFile,
          readFileSync(workspace.sourcesSharedFile, "utf8").replace(
            "model Workspace {\n",
            "model Workspace {\n  sharedNote String?\n",
          ),
        );
        writeFileSync(
          workspace.sourcesNetworkFile,
          readFileSync(workspace.sourcesNetworkFile, "utf8").replace(
            "model Job {\n",
            "model Job {\n  networkNote String?\n",
          ),
        );

        const bothEditRes = runPrisma(
          [
            "migrate",
            "dev",
            "--name",
            "add_both_side_notes",
            "--config",
            "combined.config.ts",
          ],
          workspace.workDir,
          env,
        );
        expect(
          bothEditRes.status,
          `${bothEditRes.stdout}\n${bothEditRes.stderr}`,
        ).toBe(0);

        const migDirsAfterEdit = readdirSync(workspace.migrationsDir).sort();
        const addedDirs = migDirsAfterEdit.filter(
          (name) => !migDirsBeforeEdit.includes(name),
        );
        expect(addedDirs).toHaveLength(1);

        // Verify both columns exist in pg_attribute.
        const cols = (
          await client.query<{ relname: string; attname: string }>(
            `SELECT c.relname, a.attname
               FROM pg_catalog.pg_class c
               JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
               JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
               WHERE n.nspname = 'public'
                 AND ((c.relname = 'workspace' AND a.attname = 'sharedNote')
                   OR (c.relname = 'Job' AND a.attname = 'networkNote'))
                 AND NOT a.attisdropped
               ORDER BY c.relname COLLATE "C", a.attname COLLATE "C"`,
          )
        ).rows;
        expect(cols).toEqual([
          { relname: "Job", attname: "networkNote" },
          { relname: "workspace", attname: "sharedNote" },
        ]);

        expect(
          runPrisma(
            ["migrate", "status", "--config", "combined.config.ts"],
            workspace.workDir,
            env,
          ).status,
        ).toBe(0);
        expect(
          runPrisma(
            [
              "migrate",
              "diff",
              "--config",
              "combined.config.ts",
              "--from-config-datasource",
              "--to-schema",
              "union",
              "--exit-code",
            ],
            workspace.workDir,
            env,
          ).status,
        ).toBe(0);

        const migCountAfterEdit = Number(
          (
            await client.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM "_prisma_migrations"`,
            )
          ).rows[0].count,
        );
        for (let i = 0; i < 2; i++) {
          const repeatDeploy = runPrisma(
            ["migrate", "deploy", "--config", "combined.config.ts"],
            workspace.workDir,
            env,
          );
          expect(repeatDeploy.status, repeatDeploy.stderr).toBe(0);
        }
        expect(
          Number(
            (
              await client.query<{ count: string }>(
                `SELECT count(*)::text AS count FROM "_prisma_migrations"`,
              )
            ).rows[0].count,
          ),
        ).toBe(migCountAfterEdit);
      } finally {
        await client.end();
      }
    }, 60_000);

    it.each<Phase>(["current", "retired"])(
      "enforces native crossing FKs, composite column order, and two-Network isolation (%s phase)",
      async (phase) => {
        const { dbUrl } = await deployPhaseToFreshDb(phase, "keys");
        const client = new pg.Client({ connectionString: dbUrl });
        await client.connect();
        try {
          // 1. Assert the COMPLETE expected crossing FK set (source/target
          //    column orders, nullabilities, onDelete, onUpdate, validated)
          //    and internal FK actions directly from pg_catalog.
          const catalog = await readCatalog(client, ["public"]);
          const fks = catalog
            .filter((row) => row.kind === "foreign key")
            .map((row) => ({
              table: row.table,
              name: row.name,
              ref: row.details.reference,
            }));
          const columnNotNull = new Map<string, boolean>();
          for (const row of catalog) {
            if (row.kind === "column") {
              columnNotNull.set(
                `${row.table}.${row.name}`,
                Boolean(row.details.notNull),
              );
            }
          }

          const actualCrossingFks = fks
            .filter(
              (fk) =>
                fk.ref &&
                fixtureTableSide(fk.table) !== fixtureTableSide(fk.ref.table),
            )
            .map((fk) => ({
              table: fk.table,
              sourceColumns: fk.ref?.sourceColumns ?? [],
              notNull: (fk.ref?.sourceColumns ?? []).map((col) =>
                columnNotNull.get(`${fk.table}.${col}`),
              ),
              targetTable: fk.ref?.table,
              targetColumns: fk.ref?.columns ?? [],
              onDelete: fk.ref?.onDelete,
              onUpdate: fk.ref?.onUpdate,
              validated: fk.ref?.validated,
            }))
            .sort((a, b) =>
              `${a.table}:${a.sourceColumns.join(",")}`.localeCompare(
                `${b.table}:${b.sourceColumns.join(",")}`,
              ),
            );

          const expectedCrossingFks = [
            {
              table: "Job",
              sourceColumns: ["workspaceId"],
              notNull: [true],
              targetTable: "workspace",
              targetColumns: ["id"],
              onDelete: "RESTRICT",
              onUpdate: "CASCADE",
              validated: true,
            },
            {
              table: "competitor_check",
              sourceColumns: ["transactionId"],
              notNull: [false],
              targetTable: "Transaction",
              targetColumns: ["id"],
              onDelete: "SET NULL",
              onUpdate: "CASCADE",
              validated: true,
            },
            {
              table: "soko_bot_delegation_job",
              sourceColumns: ["delegationId", "network"],
              notNull: [true, true],
              targetTable: "soko_bot_delegation",
              targetColumns: ["id", "network"],
              onDelete: "CASCADE",
              onUpdate: "NO ACTION",
              validated: true,
            },
            {
              table: "task_event_charge",
              sourceColumns: ["taskEventId", "network"],
              notNull: [true, true],
              targetTable: "taskEvent",
              targetColumns: ["id", "network"],
              onDelete: "CASCADE",
              onUpdate: "NO ACTION",
              validated: true,
            },
            ...(phase === "current"
              ? [
                  {
                    table: "soko_bot_delegation",
                    sourceColumns: ["jobId"],
                    notNull: [false],
                    targetTable: "Job",
                    targetColumns: ["id"],
                    onDelete: "SET NULL",
                    onUpdate: "CASCADE",
                    validated: true,
                  },
                  {
                    table: "taskEvent",
                    sourceColumns: ["transactionId"],
                    notNull: [false],
                    targetTable: "Transaction",
                    targetColumns: ["id"],
                    onDelete: "SET NULL",
                    onUpdate: "CASCADE",
                    validated: true,
                  },
                ]
              : []),
          ].sort((a, b) =>
            `${a.table}:${a.sourceColumns.join(",")}`.localeCompare(
              `${b.table}:${b.sourceColumns.join(",")}`,
            ),
          );

          expect(actualCrossingFks).toEqual(expectedCrossingFks);

          const findFk = (table: string, sourceColumns: string[]) =>
            fks.find(
              (fk) =>
                fk.table === table &&
                JSON.stringify(fk.ref?.sourceColumns) ===
                  JSON.stringify(sourceColumns),
            );

          // Internal Network FKs kept in both phases with both actions checked:
          const chargeTxFk = findFk("task_event_charge", ["transactionId"]);
          expect(chargeTxFk?.ref).toMatchObject({
            table: "Transaction",
            columns: ["id"],
            sourceColumns: ["transactionId"],
            onDelete: "CASCADE",
            onUpdate: "CASCADE",
            validated: true,
          });

          const delegJobJobFk = findFk("soko_bot_delegation_job", ["jobId"]);
          expect(delegJobJobFk?.ref).toMatchObject({
            table: "Job",
            columns: ["id"],
            sourceColumns: ["jobId"],
            onDelete: "CASCADE",
            onUpdate: "CASCADE",
            validated: true,
          });

          // 2. Behavioral native-FK enforcement on public layout.
          const wsId = uuidv7();
          const missingWsId = uuidv7();
          const jobId = uuidv7();
          const txCompId = uuidv7();
          const txChargeId = uuidv7();
          const evId = uuidv7();
          const compId = uuidv7();
          const delegId = uuidv7();

          // Job with missing Workspace -> refused (23503).
          await expectPgErrorCode(
            () =>
              client.query(
                `INSERT INTO "Job" ("id", "workspaceId") VALUES ($1, $2)`,
                [jobId, missingWsId],
              ),
            ["23503"],
          );

          await client.query(
            `INSERT INTO "workspace" ("id", "name") VALUES ($1, 'ws-1')`,
            [wsId],
          );
          await client.query(
            `INSERT INTO "Job" ("id", "workspaceId") VALUES ($1, $2)`,
            [jobId, wsId],
          );

          // Deleting referenced Workspace -> refused (23503 on PG17, 23001 on PG18).
          await expectPgErrorCode(
            () =>
              client.query(`DELETE FROM "workspace" WHERE "id" = $1`, [wsId]),
            ["23503", "23001"],
          );

          // Deleting Transaction used by CompetitorCheck sets transactionId to NULL.
          await client.query(
            `INSERT INTO "Transaction" ("id", "amountCents") VALUES ($1, 500)`,
            [txCompId],
          );
          await client.query(
            `INSERT INTO "competitor_check" ("id", "workspaceId", "day", "transactionId") VALUES ($1, $2, '2026-12-01', $3)`,
            [compId, wsId, txCompId],
          );
          await client.query(`DELETE FROM "Transaction" WHERE "id" = $1`, [
            txCompId,
          ]);
          const compAfter = (
            await client.query<{ transactionId: string | null }>(
              `SELECT "transactionId" FROM "competitor_check" WHERE "id" = $1`,
              [compId],
            )
          ).rows;
          expect(compAfter).toEqual([{ transactionId: null }]);

          // Charged TaskEvent: wrong tag refused; deleting event removes link, keeps debit.
          await client.query(
            `INSERT INTO "Transaction" ("id", "amountCents") VALUES ($1, 900)`,
            [txChargeId],
          );
          await client.query(
            `INSERT INTO "taskEvent" ("id", "workspaceId", "network") VALUES ($1, $2, 'mainnet')`,
            [evId, wsId],
          );
          await expectPgErrorCode(
            () =>
              client.query(
                `INSERT INTO "task_event_charge" ("taskEventId", "network", "transactionId") VALUES ($1, 'preprod', $2)`,
                [evId, txChargeId],
              ),
            ["23514", "23503"],
          );
          await client.query(
            `INSERT INTO "task_event_charge" ("taskEventId", "network", "transactionId") VALUES ($1, 'mainnet', $2)`,
            [evId, txChargeId],
          );
          await client.query(`DELETE FROM "taskEvent" WHERE "id" = $1`, [evId]);
          expect(
            (
              await client.query(
                `SELECT 1 FROM "task_event_charge" WHERE "taskEventId" = $1`,
                [evId],
              )
            ).rowCount,
          ).toBe(0);
          expect(
            (
              await client.query(
                `SELECT "id" FROM "Transaction" WHERE "id" = $1`,
                [txChargeId],
              )
            ).rowCount,
          ).toBe(1);

          // Delegation link: wrong tag refused; deleting delegation removes link, keeps Job.
          await client.query(
            `INSERT INTO "soko_bot_delegation" ("id", "workspaceId", "network") VALUES ($1, $2, 'mainnet')`,
            [delegId, wsId],
          );
          await expectPgErrorCode(
            () =>
              client.query(
                `INSERT INTO "soko_bot_delegation_job" ("delegationId", "network", "jobId") VALUES ($1, 'preprod', $2)`,
                [delegId, jobId],
              ),
            ["23514", "23503"],
          );
          await client.query(
            `INSERT INTO "soko_bot_delegation_job" ("delegationId", "network", "jobId") VALUES ($1, 'mainnet', $2)`,
            [delegId, jobId],
          );
          await client.query(
            `DELETE FROM "soko_bot_delegation" WHERE "id" = $1`,
            [delegId],
          );
          expect(
            (
              await client.query(
                `SELECT 1 FROM "soko_bot_delegation_job" WHERE "delegationId" = $1`,
                [delegId],
              )
            ).rowCount,
          ).toBe(0);
          expect(
            (
              await client.query(`SELECT "id" FROM "Job" WHERE "id" = $1`, [
                jobId,
              ])
            ).rowCount,
          ).toBe(1);
        } finally {
          await client.end();
        }

        // 3. Split layout with two Network schemas and equal IDs on both Networks.
        const split = await deployPhaseToFreshDb(phase, "split");
        const splitClient = new pg.Client({ connectionString: split.dbUrl });
        await splitClient.connect();
        try {
          await splitClient.query(
            readFileSync(
              path.join(FIXTURES_ROOT, "sql/split-fixture-layout.sql"),
              "utf8",
            ),
          );

          const splitCatalog = await readSplitCatalog(splitClient);
          const actualSplitCrossingFks = splitCatalog
            .filter(
              (row) =>
                row.kind === "foreign key" &&
                row.details.reference &&
                row.schema !== row.details.reference.schema,
            )
            .map((row) => ({
              schema: row.schema,
              table: row.table,
              sourceColumns: row.details.reference?.sourceColumns ?? [],
              targetSchema: row.details.reference?.schema,
              targetTable: row.details.reference?.table,
              targetColumns: row.details.reference?.columns ?? [],
              onDelete: row.details.reference?.onDelete,
              onUpdate: row.details.reference?.onUpdate,
              validated: row.details.reference?.validated,
            }))
            .sort((a, b) =>
              `${a.schema}.${a.table}:${a.sourceColumns.join(",")}`.localeCompare(
                `${b.schema}.${b.table}:${b.sourceColumns.join(",")}`,
              ),
            );

          const expectedSplitCrossingFks = [
            ...(["mainnet", "preprod"] as const).flatMap((net) => [
              {
                schema: net,
                table: "Job",
                sourceColumns: ["workspaceId"],
                targetSchema: "shared",
                targetTable: "workspace",
                targetColumns: ["id"],
                onDelete: "RESTRICT",
                onUpdate: "CASCADE",
                validated: true,
              },
              {
                schema: net,
                table: "soko_bot_delegation_job",
                sourceColumns: ["delegationId", "network"],
                targetSchema: "shared",
                targetTable: "soko_bot_delegation",
                targetColumns: ["id", "network"],
                onDelete: "CASCADE",
                onUpdate: "NO ACTION",
                validated: true,
              },
              {
                schema: net,
                table: "task_event_charge",
                sourceColumns: ["taskEventId", "network"],
                targetSchema: "shared",
                targetTable: "taskEvent",
                targetColumns: ["id", "network"],
                onDelete: "CASCADE",
                onUpdate: "NO ACTION",
                validated: true,
              },
            ]),
            {
              schema: "shared",
              table: "competitor_check",
              sourceColumns: ["transactionId"],
              targetSchema: "mainnet",
              targetTable: "Transaction",
              targetColumns: ["id"],
              onDelete: "SET NULL",
              onUpdate: "CASCADE",
              validated: true,
            },
            ...(phase === "current"
              ? [
                  {
                    schema: "shared",
                    table: "soko_bot_delegation",
                    sourceColumns: ["jobId"],
                    targetSchema: "mainnet",
                    targetTable: "Job",
                    targetColumns: ["id"],
                    onDelete: "SET NULL",
                    onUpdate: "CASCADE",
                    validated: true,
                  },
                  {
                    schema: "shared",
                    table: "taskEvent",
                    sourceColumns: ["transactionId"],
                    targetSchema: "mainnet",
                    targetTable: "Transaction",
                    targetColumns: ["id"],
                    onDelete: "SET NULL",
                    onUpdate: "CASCADE",
                    validated: true,
                  },
                ]
              : []),
          ].sort((a, b) =>
            `${a.schema}.${a.table}:${a.sourceColumns.join(",")}`.localeCompare(
              `${b.schema}.${b.table}:${b.sourceColumns.join(",")}`,
            ),
          );

          expect(actualSplitCrossingFks).toEqual(expectedSplitCrossingFks);

          const wsId = uuidv7();
          const equalJobId = uuidv7();
          const equalTxId = uuidv7();
          const evMainId = uuidv7();
          const evPreId = uuidv7();
          const delegMainId = uuidv7();
          const delegPreId = uuidv7();

          await splitClient.query(
            `INSERT INTO "shared"."workspace" ("id", "name") VALUES ($1, 'split-ws')`,
            [wsId],
          );
          await splitClient.query(
            `INSERT INTO "shared"."taskEvent" ("id", "workspaceId", "network") VALUES ($1, $2, 'mainnet'), ($3, $2, 'preprod')`,
            [evMainId, wsId, evPreId],
          );
          await splitClient.query(
            `INSERT INTO "shared"."soko_bot_delegation" ("id", "workspaceId", "network") VALUES ($1, $2, 'mainnet'), ($3, $2, 'preprod')`,
            [delegMainId, wsId, delegPreId],
          );

          for (const net of ["mainnet", "preprod"] as const) {
            await splitClient.query(
              `INSERT INTO ${quote(net)}."Transaction" ("id", "amountCents") VALUES ($1, 1000)`,
              [equalTxId],
            );
            await splitClient.query(
              `INSERT INTO ${quote(net)}."Job" ("id", "workspaceId") VALUES ($1, $2)`,
              [equalJobId, wsId],
            );
          }

          await splitClient.query(
            `INSERT INTO "mainnet"."task_event_charge" ("taskEventId", "network", "transactionId") VALUES ($1, 'mainnet', $2)`,
            [evMainId, equalTxId],
          );
          await splitClient.query(
            `INSERT INTO "preprod"."task_event_charge" ("taskEventId", "network", "transactionId") VALUES ($1, 'preprod', $2)`,
            [evPreId, equalTxId],
          );
          await splitClient.query(
            `INSERT INTO "mainnet"."soko_bot_delegation_job" ("delegationId", "network", "jobId") VALUES ($1, 'mainnet', $2)`,
            [delegMainId, equalJobId],
          );
          await splitClient.query(
            `INSERT INTO "preprod"."soko_bot_delegation_job" ("delegationId", "network", "jobId") VALUES ($1, 'preprod', $2)`,
            [delegPreId, equalJobId],
          );

          // Wrong-tag composite links refused on both Networks.
          await expectPgErrorCode(
            () =>
              splitClient.query(
                `INSERT INTO "mainnet"."task_event_charge" ("taskEventId", "network", "transactionId") VALUES ($1, 'preprod', $2)`,
                [evPreId, equalTxId],
              ),
            ["23514"],
          );
          await expectPgErrorCode(
            () =>
              splitClient.query(
                `INSERT INTO "preprod"."task_event_charge" ("taskEventId", "network", "transactionId") VALUES ($1, 'mainnet', $2)`,
                [evMainId, equalTxId],
              ),
            ["23514"],
          );

          // Deleting Preprod rows with equal IDs preserves all Mainnet rows and links.
          await splitClient.query(
            `DELETE FROM "preprod"."Job" WHERE "id" = $1`,
            [equalJobId],
          );
          await splitClient.query(
            `DELETE FROM "preprod"."Transaction" WHERE "id" = $1`,
            [equalTxId],
          );
          expect(
            (
              await splitClient.query(
                `SELECT "id" FROM "mainnet"."Job" WHERE "id" = $1`,
                [equalJobId],
              )
            ).rowCount,
          ).toBe(1);
          expect(
            (
              await splitClient.query(
                `SELECT "id" FROM "mainnet"."Transaction" WHERE "id" = $1`,
                [equalTxId],
              )
            ).rowCount,
          ).toBe(1);
          expect(
            (
              await splitClient.query(
                `SELECT 1 FROM "mainnet"."task_event_charge" WHERE "taskEventId" = $1`,
                [evMainId],
              )
            ).rowCount,
          ).toBe(1);
          expect(
            (
              await splitClient.query(
                `SELECT 1 FROM "mainnet"."soko_bot_delegation_job" WHERE "delegationId" = $1`,
                [delegMainId],
              )
            ).rowCount,
          ).toBe(1);
        } finally {
          await splitClient.end();
        }
      },
      60_000,
    );

    it("records byte-equal own-side driver statements across legacy, Candidate 1, and Candidate 2, and executes qualified split SQL", async () => {
      const legacyCombinedGen = (() => {
        const dir = path.join(scratchRoot, "stmt-legacy");
        mkdirSync(path.join(dir, "schema"), { recursive: true });
        writeFileSync(
          path.join(dir, "schema/header.prisma"),
          renderTemplate("headers/combined-header.prisma", {
            __OUTPUT__: "../gen",
          }),
        );
        cpSync(
          path.join(FIXTURES_ROOT, "current/canonical-shared.prisma"),
          path.join(dir, "schema/shared.prisma"),
        );
        cpSync(
          path.join(FIXTURES_ROOT, "current/canonical-network.prisma"),
          path.join(dir, "schema/network.prisma"),
        );
        writeFileSync(
          path.join(dir, "prisma.config.ts"),
          renderTemplate("configs/generate-only.config.ts.txt", {
            __SCHEMA_PATH__: "schema",
          }),
        );
        const res = runPrisma(
          ["generate", "--no-hints", "--config", "prisma.config.ts"],
          dir,
        );
        expect(res.status, res.stderr).toBe(0);
        return path.join(dir, "gen");
      })();

      const c1SharedGen = generateFixtureClient(
        scratchRoot,
        "stmt-c1-shared",
        readFileSync(
          path.join(FIXTURES_ROOT, "current/c1-shared.prisma"),
          "utf8",
        ),
      );
      const c1NetworkGen = generateFixtureClient(
        scratchRoot,
        "stmt-c1-network",
        readFileSync(
          path.join(FIXTURES_ROOT, "current/c1-network.prisma"),
          "utf8",
        ),
      );
      const c2SharedGen = generateFixtureClient(
        scratchRoot,
        "stmt-c2-shared",
        readFileSync(
          path.join(FIXTURES_ROOT, "current/c2-shared.prisma"),
          "utf8",
        ),
      );
      const c2NetworkGen = generateFixtureClient(
        scratchRoot,
        "stmt-c2-network",
        readFileSync(
          path.join(FIXTURES_ROOT, "current/c2-network.prisma"),
          "utf8",
        ),
      );

      const fixedIds = {
        wsId: "01950000-0000-7000-8000-000000000010",
        missingWsId: "01950000-0000-7000-8000-000000000099",
        evId: "01950000-0000-7000-8000-000000000011",
        txId: "01950000-0000-7000-8000-000000000012",
        jobId: "01950000-0000-7000-8000-000000000013",
        rollbackTxId: "01950000-0000-7000-8000-000000000014",
      };

      interface RunTrace {
        statements: RecordedStatement[];
        workspaceWithTasks: unknown;
        summaryRows: unknown;
        jobsByWorkspace: unknown;
        invalidJobError: RecordedErrorIdentity | null;
        rollbackPersistedCount: number;
      }

      async function runRecordedScenario(
        label: string,
        sharedClientDir: string,
        networkClientDir: string,
      ): Promise<RunTrace> {
        const { dbUrl } = await deployPhaseToFreshDb("current", label);
        const { pool, statements } = createRecordingPool(dbUrl);
        const SharedMod = (await import(
          pathToFileURL(path.join(sharedClientDir, "client.ts")).href
        )) as { PrismaClient: new (opts: { adapter: PrismaPg }) => any };
        const NetworkMod = (await import(
          pathToFileURL(path.join(networkClientDir, "client.ts")).href
        )) as { PrismaClient: new (opts: { adapter: PrismaPg }) => any };

        const sharedDb = new SharedMod.PrismaClient({
          adapter: new PrismaPg(pool, { schema: "public" }),
        });
        const networkDb = new NetworkMod.PrismaClient({
          adapter: new PrismaPg(pool, { schema: "public" }),
        });

        try {
          await sharedDb.workspace.create({
            data: { id: fixedIds.wsId, name: "alpha", role: "OWNER" },
          });
          await sharedDb.taskEvent.create({
            data: {
              id: fixedIds.evId,
              workspaceId: fixedIds.wsId,
              network: "mainnet",
            },
          });
          const workspaceWithTasks = await sharedDb.workspace.findUnique({
            where: { id: fixedIds.wsId },
            include: { tasks: true },
          });
          const summaryRows = await sharedDb.workspaceSummary.findMany({
            where: { id: fixedIds.wsId },
          });

          await networkDb.transaction.create({
            data: { id: fixedIds.txId, amountCents: 250n },
          });
          await networkDb.job.create({
            data: {
              id: fixedIds.jobId,
              workspaceId: fixedIds.wsId,
              kind: "PAID",
              transactionId: fixedIds.txId,
            },
          });
          await networkDb.taskEventCharge.create({
            data: {
              taskEventId: fixedIds.evId,
              network: "mainnet",
              transactionId: fixedIds.txId,
            },
          });
          const jobsByWorkspace = await networkDb.job.findMany({
            where: { workspaceId: fixedIds.wsId },
          });

          // Scalar-id write with missing shared parent must fail via PostgreSQL FK.
          let invalidJobError: RecordedErrorIdentity | null = null;
          try {
            await networkDb.job.create({
              data: {
                id: "01950000-0000-7000-8000-000000000098",
                workspaceId: fixedIds.missingWsId,
                kind: "FREE",
              },
            });
          } catch (error) {
            invalidJobError = extractPrismaErrorIdentity(error);
          }

          // Transaction rollback leaves zero persisted rows.
          const rollbackMarker = new Error("intentional rollback");
          await networkDb
            .$transaction(async (tx: any) => {
              await tx.transaction.create({
                data: { id: fixedIds.rollbackTxId, amountCents: 777n },
              });
              throw rollbackMarker;
            })
            .catch((err: unknown) => {
              if (err !== rollbackMarker) throw err;
            });

          const rollbackPersistedCount = await networkDb.transaction.count({
            where: { id: fixedIds.rollbackTxId },
          });

          return {
            statements,
            workspaceWithTasks,
            summaryRows,
            jobsByWorkspace,
            invalidJobError,
            rollbackPersistedCount,
          };
        } finally {
          await sharedDb.$disconnect();
          await networkDb.$disconnect();
          await pool.end();
        }
      }

      const legacyTrace = await runRecordedScenario(
        "rec_legacy",
        legacyCombinedGen,
        legacyCombinedGen,
      );
      const c1Trace = await runRecordedScenario(
        "rec_c1",
        c1SharedGen,
        c1NetworkGen,
      );
      const c2Trace = await runRecordedScenario(
        "rec_c2",
        c2SharedGen,
        c2NetworkGen,
      );

      expect(legacyTrace.statements.length).toBeGreaterThan(0);
      expect(legacyTrace.statements.some((s) => s.text === "ROLLBACK")).toBe(
        true,
      );
      expect(legacyTrace.invalidJobError).toEqual({
        name: "PrismaClientKnownRequestError",
        code: "P2003",
        modelName: "Job",
        driverErrorKind: "ForeignKeyConstraintViolation",
        originalCode: "23503",
        constraint: "Job_workspaceId_fkey",
      });
      expect(legacyTrace.rollbackPersistedCount).toBe(0);
      expect(c1Trace).toEqual(legacyTrace);
      expect(c2Trace).toEqual(legacyTrace);

      // Split-layout execution with Candidate 2 clients and qualified cross-side SQL.
      const split = await deployPhaseToFreshDb("retired", "stmt_split");
      const setupClient = new pg.Client({ connectionString: split.dbUrl });
      await setupClient.connect();
      try {
        await setupClient.query(
          readFileSync(
            path.join(FIXTURES_ROOT, "sql/split-fixture-layout.sql"),
            "utf8",
          ),
        );
      } finally {
        await setupClient.end();
      }

      const { pool: splitPool, statements: splitStmts } = createRecordingPool(
        split.dbUrl,
      );
      const C2Shared = (await import(
        pathToFileURL(path.join(c2SharedGen, "client.ts")).href
      )) as { PrismaClient: new (opts: { adapter: PrismaPg }) => any };
      const C2Network = (await import(
        pathToFileURL(path.join(c2NetworkGen, "client.ts")).href
      )) as { PrismaClient: new (opts: { adapter: PrismaPg }) => any };

      const sharedDb = new C2Shared.PrismaClient({
        adapter: new PrismaPg(splitPool, { schema: "shared" }),
      });
      const mainnetDb = new C2Network.PrismaClient({
        adapter: new PrismaPg(splitPool, { schema: "mainnet" }),
      });
      const preprodDb = new C2Network.PrismaClient({
        adapter: new PrismaPg(splitPool, { schema: "preprod" }),
      });

      try {
        await sharedDb.workspace.create({
          data: { id: fixedIds.wsId, name: "split-alpha", role: "OWNER" },
        });
        await mainnetDb.job.create({
          data: {
            id: fixedIds.jobId,
            workspaceId: fixedIds.wsId,
            kind: "PAID",
          },
        });
        await preprodDb.job.create({
          data: {
            id: fixedIds.jobId,
            workspaceId: fixedIds.wsId,
            kind: "FREE",
          },
        });

        const joined = await sharedDb.$queryRawUnsafe(
          `SELECT w."name", mj."kind"::text AS "mainnetKind", pj."kind"::text AS "preprodKind"
             FROM "shared"."workspace" w
             JOIN "mainnet"."Job" mj ON mj."workspaceId" = w."id"
             JOIN "preprod"."Job" pj ON pj."workspaceId" = w."id"
             WHERE w."id" = $1`,
          fixedIds.wsId,
        );
        expect(joined).toEqual([
          { name: "split-alpha", mainnetKind: "PAID", preprodKind: "FREE" },
        ]);

        const sqlTexts = splitStmts.map((s) => s.text).join("\n");
        expect(sqlTexts).toContain('"shared"."workspace"');
        expect(sqlTexts).toContain('"mainnet"."Job"');
        expect(sqlTexts).toContain('"preprod"."Job"');
      } finally {
        await sharedDb.$disconnect();
        await mainnetDb.$disconnect();
        await preprodDb.$disconnect();
        await splitPool.end();
      }
    }, 60_000);
  },
);
