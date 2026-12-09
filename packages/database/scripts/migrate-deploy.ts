/**
 * `prisma migrate deploy`, run again while the database is not reachable yet.
 *
 *   pnpm --filter @sokosumi/database prisma:migrate:deploy
 */

import "dotenv/config";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

import {
  type MigrateDeployRun,
  migrateDeployWithRetry,
} from "../src/helpers/migrate-deploy-retry.js";
import { refuseLegacyDeployOnPlacedDatabase } from "./network-deploy/legacy.js";

const PLACED = "legacy deploy refused: placed database";
const PLACED_OUT = `${PLACED}\nThis database already uses the Network layout. Merge main into this branch after the Network switch has merged, then deploy again.`;
const RETRYABLE =
  /^(?:E(?:CONN|TIMEDOUT|HOST|NET|NOTFOUND|AI_AGAIN|PIPE)|08|57|53300|timeout expired|Query read timeout|Connection terminated)/;
const isRetryable = (e: unknown): boolean =>
  e instanceof Error &&
  (RETRYABLE.test(String(("code" in e && e.code) || e.message)) ||
    (e instanceof AggregateError && e.errors.some(isRetryable)));

export async function runDeployAttempt(runPrisma = runPrismaMigrateDeploy) {
  let client: pg.Client | undefined;
  try {
    const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
    const parsed = new URL(url ?? "");
    const q = parsed.searchParams;
    if (/^(?:prefer|require|verify-ca)$/.test(q.get("sslmode") ?? ""))
      if (!q.has("uselibpqcompat")) q.set("sslmode", "verify-full");
    parsed.port ||= "5432";
    client = new pg.Client({
      ssl: false,
      connectionString: parsed.href,
      enableChannelBinding: q.get("channel_binding") === "require",
      connectionTimeoutMillis: 5_000,
      statement_timeout: 5_000,
      query_timeout: 10_000,
    }).on("error", () => {});
    await client.connect();
    await refuseLegacyDeployOnPlacedDatabase(client);
  } catch (error) {
    const placed = error instanceof Error && error.message === PLACED;
    console.error(placed ? PLACED_OUT : "[prisma] placement check failed");
    return { code: 1, output: "", retryable: !placed && isRetryable(error) };
  } finally {
    await client?.end().catch(() => {});
  }
  return runPrisma();
}

function runPrismaMigrateDeploy(): Promise<MigrateDeployRun> {
  return new Promise((resolve, reject) => {
    // `pnpm run` puts node_modules/.bin on PATH.
    const child = spawn(
      "prisma",
      ["migrate", "deploy", ...process.argv.slice(2)],
      { stdio: ["inherit", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk;
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk;
      process.stderr.write(chunk);
    });
    child.on("error", reject);
    // A signal leaves `code` null: report that as a failure.
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = await migrateDeployWithRetry({
    run: runDeployAttempt,
    wait: (ms) => wait(ms),
    log: (message) => console.warn(message),
  });
