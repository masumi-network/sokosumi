/**
 * `prisma migrate deploy`, run again while the database is not reachable yet.
 *
 *   pnpm --filter @sokosumi/database prisma:migrate:deploy
 */

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import {
  type MigrateDeployRun,
  migrateDeployWithRetry,
} from "../src/helpers/migrate-deploy-retry.js";

const PLACED_MARKER = "SOKOSUMI_LEGACY_DEPLOY_PLACED_DATABASE";
const PLACED_MESSAGE =
  "legacy deploy refused: placed database\nThis database already uses the Network layout. Merge main into this branch after the Network switch has merged, then deploy again.";
const MISSING_DATABASE_LINE = /^Error: P1003(?::|\r?$)/m;
const CHECK_PLACEMENT_SQL = `BEGIN; DO $$ DECLARE absent pg_catalog.bool := false; BEGIN
  SELECT NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace WHERE n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name AND c.relname OPERATOR(pg_catalog.=) 'sokosumi_network_placement'::pg_catalog.name) INTO STRICT absent;
  IF absent IS NOT TRUE THEN RAISE EXCEPTION USING MESSAGE = '${PLACED_MARKER}'; END IF;
  PERFORM pg_catalog.set_config('sokosumi.placement_absent', '1', true); END $$;
SELECT 1 OPERATOR(pg_catalog./) (CASE WHEN pg_catalog.current_setting('sokosumi.placement_absent', true) OPERATOR(pg_catalog.=) '1'::pg_catalog.text THEN 1 ELSE 0 END); COMMIT;`;

function runPrisma(args: string[], stdin?: string) {
  return new Promise<MigrateDeployRun & { stdout: string; stderr: string }>(
    (resolve, reject) => {
      // `pnpm run` puts node_modules/.bin on PATH.
      const child = spawn("prisma", args, {
        stdio: [stdin === undefined ? "inherit" : "pipe", "pipe", "pipe"],
      });
      let [stdout, stderr] = ["", ""];
      child.stdout?.on("data", (c: Buffer) => {
        stdout += c;
        if (stdin === undefined) process.stdout.write(c);
      });
      child.stderr?.on("data", (c: Buffer) => {
        stderr += c;
        if (stdin === undefined) process.stderr.write(c);
      });
      child.on("error", reject);
      // A signal leaves `code` null: report that as a failure.
      child.on("close", (code) => {
        const output = `${stdout}\n${stderr}`;
        resolve({ code: code ?? 1, stdout, stderr, output });
      });
      if (stdin !== undefined) child.stdin?.on("error", () => {}).end(stdin);
    },
  );
}

export async function runDeployAttempt(
  runCheck = () => runPrisma(["db", "execute", "--stdin"], CHECK_PLACEMENT_SQL),
  runDeploy: () => Promise<MigrateDeployRun> = () =>
    runPrisma(["migrate", "deploy", ...process.argv.slice(2)]),
): Promise<MigrateDeployRun> {
  const check = await runCheck();
  if (check.code === 0) return runDeploy();
  const clean = stripVTControlCharacters(check.output);
  if (clean.includes(PLACED_MARKER)) {
    console.error(PLACED_MESSAGE);
    return { code: 1, output: "" };
  }
  // A missing database holds no placement record; Prisma creates it on deploy.
  if (MISSING_DATABASE_LINE.test(clean)) return runDeploy();
  if (check.stdout) process.stdout.write(check.stdout);
  if (check.stderr) process.stderr.write(check.stderr);
  return { code: check.code, output: check.output };
}

const entry = process.argv[1] && realpathSync(process.argv[1]);
if (entry === realpathSync(fileURLToPath(import.meta.url)))
  process.exitCode = await migrateDeployWithRetry({
    run: runDeployAttempt,
    wait: (ms) => wait(ms),
    log: (message) => console.warn(message),
  });
