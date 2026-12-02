import { spawnSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import files from "../src/test/parity-baseline-files.json" with {
  type: "json",
};
import {
  type CaseInventory,
  recordedCaseChanges,
} from "../src/test/parity-case-keys";
import { parsePending } from "../src/test/split-layout-pending";

if (process.env.CI !== undefined)
  throw new Error("RECORD_BASE is refused when CI is set.");
if (process.env.RECORD_BASE !== "1")
  throw new Error("Set RECORD_BASE=1 to replace a recorded parity fixture.");
const file = process.argv[2];
const acceptBusiness = process.argv[3] === "--accept-business-changes";
if (
  (process.argv.length !== 3 &&
    !(process.argv.length === 4 && acceptBusiness)) ||
  !files.includes(file)
)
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
const scratch = mkdtempSync(join(tmpdir(), "parity-record-"));
const report = join(scratch, "business-changes.jsonl");
const casesReport = join(scratch, "case-keys.jsonl");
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
  const layouts: { name: string; env: NodeJS.ProcessEnv }[] = [];
  for (const layout of ["today", "split"]) {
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
      PARITY_RECORD_PHASE: "check",
      PARITY_RECORD_REPORT: report,
      PARITY_RECORD_CASES: casesReport,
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
    if (layout === "split") {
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
      Object.assign(env, {
        DATABASE_SCHEMA_SHARED: "shared",
        DATABASE_SCHEMA_MAINNET: "mainnet",
        DATABASE_SCHEMA_PREPROD: "preprod",
      });
    }
    layouts.push({ name, env });
  }
  const test = (env: NodeJS.ProcessEnv) =>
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
  for (const { env } of layouts) test(env);
  const changes = existsSync(report)
    ? readFileSync(report, "utf8").trim().split("\n").filter(Boolean)
    : [];
  const caseChanges = recordedCaseChanges(
    existsSync(casesReport)
      ? readFileSync(casesReport, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line): CaseInventory => JSON.parse(line))
      : [],
    beforeFixtures,
  );
  const changedKeys = caseChanges.filter(
    ({ added, removed }) => added.length || removed.length,
  );
  if (changes.length || changedKeys.length) {
    console.log(
      "Business / transaction grouping changes (case and paths only):",
    );
    for (const change of changes) {
      const entry = JSON.parse(change);
      console.log(
        `${entry.file}: ${entry.caseName}: ${entry.paths.join(", ")} differs`,
      );
    }
    for (const { fixture, parent, added, removed } of changedKeys) {
      const location = `${fixture}${parent.length ? ` (${parent.join(".")})` : ""}`;
      for (const key of added)
        console.log(`${location}: added case ${JSON.stringify(key)}`);
      for (const key of removed)
        console.log(`${location}: removed case ${JSON.stringify(key)}`);
      if (added.length && removed.length)
        console.log(
          `${location}: renamed case keys (review removed -> added): ${JSON.stringify(removed)} -> ${JSON.stringify(added)}`,
        );
    }
    if (!acceptBusiness)
      throw new Error(
        "Refusing to replace business results. Check the business result first; use --accept-business-changes only to explicitly accept the listed changes.",
      );
  }
  for (const { name, env } of layouts) {
    // Start recording from the same empty database as the read-only comparison.
    await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
    await admin.query(
      `CREATE DATABASE ${quote(name)} TEMPLATE ${quote(template.pathname.slice(1))}`,
    );
    if (env.DATABASE_SCHEMA_SHARED)
      run(
        "bash",
        [
          resolve(
            core,
            "../../packages/database/scripts/split-network-layout.sh",
          ),
          env.DATABASE_URL!,
        ],
        env,
      );
    test({ ...env, PARITY_RECORD_PHASE: "write" });
  }
  for (const { fixture, parent, removed } of changedKeys) {
    const path = resolve(core, fixture);
    const value = JSON.parse(readFileSync(path, "utf8"));
    let target = value;
    for (const key of parent) target = target?.[key];
    if (target) for (const key of removed) delete target[key];
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  }
  const written = globSync("src/**/*.json", { cwd: core }).filter(
    (path) =>
      !beforeFixtures.get(path)?.equals(readFileSync(resolve(core, path))),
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
  rmSync(scratch, { recursive: true });
  const { rows } = await admin.query<{ datname: string }>(
    "SELECT datname FROM pg_database WHERE starts_with(datname, $1)",
    [prefix + "_"],
  );
  for (const { datname } of rows)
    await admin.query(`DROP DATABASE ${quote(datname)} WITH (FORCE)`);
  await admin.end();
}
