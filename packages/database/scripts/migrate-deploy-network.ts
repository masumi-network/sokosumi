/**
 * The deploy of the split layout: `shared`, then Mainnet's schema, then
 * Preprod's, each after a read-only guard (`src/helpers/network-deploy.ts`).
 * Not called by any build yet. Today's layout deploys with
 * `prisma:migrate:deploy`, and this command refuses it.
 *
 *   tsx scripts/migrate-deploy-network.ts --shared-config PATH --network-config PATH
 *
 * Reads DATABASE_URL_UNPOOLED (never DATABASE_URL) and the three
 * DATABASE_SCHEMA_* names from the environment.
 */

import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { Client } from "pg";

import type { MigrateDeployRun } from "../src/helpers/migrate-deploy-retry.js";
import {
  deployNetworkLayout,
  type NetworkDeployStep,
} from "../src/helpers/network-deploy.js";

const { values } = parseArgs({
  options: {
    "shared-config": { type: "string" },
    "network-config": { type: "string" },
  },
  strict: true,
});
const sharedConfig = values["shared-config"];
const networkConfig = values["network-config"];
if (!sharedConfig || !networkConfig) {
  console.error(
    "usage: migrate-deploy-network.ts --shared-config PATH --network-config PATH",
  );
  process.exit(1);
}

/** The migration directory a Prisma config names, relative to the config. */
async function migrationsDir(configPath: string) {
  const path = resolve(configPath);
  const { default: config } = (await import(pathToFileURL(path).href)) as {
    default: { migrations?: { path?: string } };
  };
  const directory = config.migrations?.path;
  if (!directory) throw new Error(`${configPath} names no migrations.path`);
  return resolve(dirname(path), directory);
}

// The spawn of `migrate-deploy.ts`, copied rather than shared so that file
// stays as it is; this one passes the config and the step's URL.
function runPrismaMigrateDeploy(
  step: NetworkDeployStep,
  url: string,
): Promise<MigrateDeployRun> {
  return new Promise((resolve, reject) => {
    // `pnpm run` and `pnpm exec` put node_modules/.bin on PATH.
    const child = spawn(
      "prisma",
      ["migrate", "deploy", "--config", step.config],
      {
        stdio: ["inherit", "pipe", "pipe"],
        // Whichever variable the config reads, it gets this step's URL.
        env: { ...process.env, DATABASE_URL_UNPOOLED: url, DATABASE_URL: url },
      },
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

const shared = {
  config: sharedConfig,
  migrationsDir: await migrationsDir(sharedConfig),
};
const network = {
  config: networkConfig,
  migrationsDir: await migrationsDir(networkConfig),
};

process.exitCode = await deployNetworkLayout({
  env: process.env,
  steps: [
    { step: "shared", ...shared },
    { step: "mainnet", ...network },
    { step: "preprod", ...network },
  ],
  runStep: runPrismaMigrateDeploy,
  connect: async (url) => {
    const client = new Client({ connectionString: url });
    await client.connect();
    return client;
  },
  wait: (ms) => wait(ms),
  log: (message) => console.warn(message),
});
