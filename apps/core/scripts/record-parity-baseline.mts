import { spawnSync } from "node:child_process";
import { globSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import files from "../src/test/parity-baseline-files.json" with {
  type: "json",
};
import { parsePending } from "../src/test/split-layout-pending";
import { recordingSummary } from "./parity-recording-summary";

if (process.env.CI !== undefined)
  throw new Error("RECORD_BASE is refused when CI is set.");
if (process.env.RECORD_BASE !== "1")
  throw new Error("Set RECORD_BASE=1 to replace a recorded parity fixture.");
const file = process.argv[2];
if (process.argv.length !== 3 || !Object.hasOwn(files, file))
  throw new Error(
    "Pass exactly one complete src/...postgres.test.ts path listed in src/test/parity-baseline-files.json.",
  );
const template = new URL(process.env.DATABASE_URL ?? "postgresql://missing");
if (!["localhost", "127.0.0.1", "[::1]"].includes(template.hostname))
  throw new Error(
    "DATABASE_URL must explicitly name a migrated, empty local PostgreSQL test template.",
  );
const core = fileURLToPath(new URL("..", import.meta.url));
const beforeFixtures = new Map(
  globSync("src/**/*.json", { cwd: core }).map((path) => [
    path,
    readFileSync(resolve(core, path)),
  ]),
);
let completed = false;
const adminUrl = new URL(template);
adminUrl.pathname = "/postgres";
const admin = new Client({ connectionString: adminUrl.toString() });
await admin.connect();
const prefix = `record_baseline_${process.pid}`;
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(command, args, { cwd: core, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${basename(command)} failed (${result.status}); fixture changes have been rolled back.`,
    );
}
try {
  const pending = parsePending(
    readFileSync(
      new URL("../src/test/split-layout-pending.txt", import.meta.url),
      "utf8",
    ),
  );
  // prisma:apply-baselines already creates both Networks. Keep the legacy
  // recordings untouched when the template has no public layout to replay.
  const source = new Client({ connectionString: template.toString() });
  await source.connect();
  let splitTemplate: boolean;
  try {
    const { rows } = await source.query<{ split: boolean }>(
      "SELECT to_regnamespace('shared') IS NOT NULL AND to_regnamespace('mainnet') IS NOT NULL AND to_regnamespace('preprod') IS NOT NULL AS split",
    );
    splitTemplate = rows[0].split;
  } finally {
    await source.end();
  }
  for (const layout of splitTemplate ? ["split"] : ["today", "split"]) {
    if (layout === "split" && pending.has(file)) {
      console.log(
        `${file}: split layout is pending ticket ${pending.get(file)}; keeping its expected failure.`,
      );
      continue;
    }
    const name = `${prefix}_${layout}`;
    await admin.query(
      `CREATE DATABASE ${quote(name)} TEMPLATE ${quote(template.pathname.slice(1))}`,
    );
    const database = new URL(template);
    database.pathname = `/${name}`;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PARITY_RECORD_RUN: `${process.pid}:${file}`,
      RUN_DATABASE_INTEGRATION_TESTS: "true",
      POSTGRES_TEST_DATABASE_PER_WORKER: "true",
      DATABASE_URL: database.toString(),
      DATABASE_URL_UNPOOLED: database.toString(),
    };
    for (const key of [
      "CHARGE_TRACE_DIRECTORY",
      "JOB_READS_TRACE_PATH",
      "JOB_WRITES_RAW_PATH",
      "JOB_WRITES_RACE_PATH",
      "JOB_RENAME_RACE_PATH",
      "SOKO_BOT_NETWORK_READ_RECORDING",
    ])
      delete env[key];
    delete env.DATABASE_SCHEMA_SHARED;
    delete env.DATABASE_SCHEMA_MAINNET;
    delete env.DATABASE_SCHEMA_PREPROD;
    delete env.SPLIT_LAYOUT_RUN;
    delete env.FIRST_RULE_TODAY_DATABASE_URL;
    delete env.POSTGRES_TEST_TEMPLATE_URL;
    if (layout === "split" && !splitTemplate) {
      run(
        "bash",
        [
          resolve(
            core,
            "../../packages/database/scripts/split-network-layout.sh",
          ),
          database.toString(),
        ],
        env,
      );
    }
    if (layout === "split") {
      Object.assign(env, {
        DATABASE_SCHEMA_SHARED: "shared",
        DATABASE_SCHEMA_MAINNET: "mainnet",
        DATABASE_SCHEMA_PREPROD: "preprod",
      });
    }
    run(
      "pnpm",
      [
        "exec",
        "vitest",
        "run",
        file,
        "--maxWorkers=2",
        "--passWithNoTests=false",
      ],
      env,
    );
  }
  const written = globSync("src/**/*.json", { cwd: core }).filter(
    (path) =>
      !beforeFixtures.get(path)?.equals(readFileSync(resolve(core, path))),
  );
  const fixtures: Record<string, readonly string[]> = files;
  const unlisted = written.filter((path) => !fixtures[file].includes(path));
  if (unlisted.length)
    throw new Error(
      `List these fixtures for ${file} in src/test/parity-baseline-files.json: ${unlisted.join(", ")}`,
    );
  if (written.length)
    run(
      "pnpm",
      [
        "exec",
        "biome",
        "format",
        "--write",
        "--files-max-size=20000000",
        "--error-on-warnings",
        ...written,
      ],
      process.env,
    );
  for (const path of written) {
    const { business, sql } = recordingSummary(
      path,
      beforeFixtures.get(path),
      readFileSync(resolve(core, path)),
    );
    console.log(
      `${path}\n  Business: ${business.join(", ") || "none"}\n  SQL only: ${sql.join(", ") || "none"}`,
    );
  }
  if (!written.length) console.log("No recorded cases changed.");
  completed = true;
} finally {
  if (!completed) {
    for (const path of globSync("src/**/*.json", { cwd: core })) {
      const before = beforeFixtures.get(path);
      if (before) {
        if (!before.equals(readFileSync(resolve(core, path))))
          writeFileSync(resolve(core, path), before);
      } else rmSync(resolve(core, path));
    }
  }
  const { rows } = await admin.query<{ datname: string }>(
    "SELECT datname FROM pg_database WHERE starts_with(datname, $1)",
    [prefix + "_"],
  );
  for (const { datname } of rows)
    await admin.query(`DROP DATABASE ${quote(datname)} WITH (FORCE)`);
  await admin.end();
}
