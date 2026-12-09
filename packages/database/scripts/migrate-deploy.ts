/**
 * `prisma migrate deploy`, run again while the database is not reachable yet.
 *
 *   pnpm --filter @sokosumi/database prisma:migrate:deploy
 */

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

import {
  type MigrateDeployRun,
  migrateDeployWithRetry,
} from "../src/helpers/migrate-deploy-retry.js";

export const PLACED_MARKER = "SOKOSUMI_LEGACY_DEPLOY_PLACED_DATABASE";
const PLACED_MESSAGE =
  "legacy deploy refused: placed database\nThis database already uses the Network layout. Merge main into this branch after the Network switch has merged, then deploy again.";
const MISSING_DATABASE = /^(?:(?!Error: ).*\n)*Error: P1003(?::|\r?\n|$)/;
const PLACEMENT_READ = `${import.meta.dirname}/read-network-placement.sql`;
const args = process.argv.slice(2);
// Both children read the same `--config`; Prisma reads no option after `--`.
const end = args.includes("--") ? args.indexOf("--") : args.length;
const configArgs = args.filter(
  (arg, i) =>
    i < end && (/^--config(=|$)/.test(arg) || args[i - 1] === "--config"),
);

function runPrisma(args: string[], capture = false) {
  return new Promise<MigrateDeployRun & { stdout: string; stderr: string }>(
    (resolve, reject) => {
      // `pnpm run` puts node_modules/.bin on PATH.
      const child = spawn("prisma", args, {
        stdio: ["inherit", "pipe", "pipe"],
      });
      let [stdout, stderr] = ["", ""];
      child.stdout?.on("data", (c: Buffer) => {
        stdout += c;
        if (!capture) process.stdout.write(c);
      });
      child.stderr?.on("data", (c: Buffer) => {
        stderr += c;
        if (!capture) process.stderr.write(c);
      });
      child.on("error", reject);
      // A signal leaves `code` null: report that as a failure.
      child.on("close", (code) => {
        const output = `${stdout}\n${stderr}`;
        resolve({ code: code ?? 1, stdout, stderr, output });
      });
    },
  );
}

export async function runDeployAttempt(
  runCheck = () =>
    runPrisma(["db", "execute", "--file", PLACEMENT_READ, ...configArgs], true),
  runDeploy: () => Promise<MigrateDeployRun> = () =>
    runPrisma(["migrate", "deploy", ...args]),
): Promise<MigrateDeployRun> {
  const check = await runCheck();
  if (check.code === 0) return runDeploy();
  const clean = stripVTControlCharacters(check.output);
  if (clean.includes(PLACED_MARKER)) {
    console.error(PLACED_MESSAGE);
    return { code: 1, output: "" };
  }
  // Prisma's first error header names a missing database: no record; deploy creates it.
  if (MISSING_DATABASE.test(clean)) return runDeploy();
  if (check.stdout) process.stdout.write(check.stdout);
  if (check.stderr) process.stderr.write(check.stderr);
  return { code: check.code, output: check.output };
}

const entry = process.argv[1] && realpathSync(process.argv[1]);
if (entry === realpathSync(import.meta.filename))
  process.exitCode = await migrateDeployWithRetry({
    run: runDeployAttempt,
    wait: (ms) => wait(ms),
    log: (message) => console.warn(message),
  });
