/**
 * The three-step deploy of the split layout: `shared`, then Mainnet's schema,
 * then Preprod's, each a `prisma migrate deploy` of its own migration set
 * after a read-only guard (`network-deploy-guard.ts`). It stops at the first
 * refusal or failure. It never renames, drops or resolves anything.
 */

import { readdir } from "node:fs/promises";
import {
  type MigrateDeployRun,
  migrateDeployWithRetry,
} from "./migrate-deploy-retry.js";
import {
  checkNetworkDeployLayout,
  checkNetworkDeployUrl,
  guardNetworkDeployStep,
  type NetworkDeployEnv,
  type NetworkDeployGuardDb,
  type NetworkDeployStepName,
} from "./network-deploy-guard.js";

export interface NetworkDeployStep {
  step: NetworkDeployStepName;
  /** The Prisma config of this step's migration set. */
  config: string;
  /** Its migration directory: one folder per migration. */
  migrationsDir: string;
}

export interface NetworkDeployConnection extends NetworkDeployGuardDb {
  end(): Promise<void>;
}

export interface NetworkDeployOptions {
  env: NetworkDeployEnv;
  /** Today: `shared`, `mainnet`, `preprod`, in this order. */
  steps: readonly NetworkDeployStep[];
  /** One `prisma migrate deploy` of `step.config` against `url`. */
  runStep: (step: NetworkDeployStep, url: string) => Promise<MigrateDeployRun>;
  /** A new connection to the direct URL, for one guard. */
  connect: (url: string) => Promise<NetworkDeployConnection>;
  wait: (ms: number) => Promise<void>;
  log: (message: string) => void;
  delaysMs?: readonly number[];
}

/** The direct URL with the step's schema as its only `schema` parameter. */
export function networkDeployStepUrl(directUrl: string, schema: string) {
  const url = new URL(directUrl);
  url.searchParams.set("schema", schema);
  return url.toString();
}

async function migrationNames(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map(({ name }) => name);
}

/** Resolves to the exit code: 0 when every step deployed. */
export async function deployNetworkLayout({
  env,
  steps,
  runStep,
  connect,
  wait,
  log,
  delaysMs,
}: NetworkDeployOptions): Promise<number> {
  const urlCheck = checkNetworkDeployUrl(env);
  if (!urlCheck.ok) {
    log(`[network-deploy] refused at row 1: ${urlCheck.message}`);
    return 1;
  }
  const layoutCheck = checkNetworkDeployLayout(env);
  if (!layoutCheck.ok) {
    log(`[network-deploy] refused at row 2: ${layoutCheck.message}`);
    return 1;
  }
  const { layout } = layoutCheck;
  const ran: string[] = [];
  let sharedDeployed = false;

  for (const [index, step] of steps.entries()) {
    const schema = layout[step.step];
    const notRun = () =>
      steps
        .slice(index + 1)
        .map((later) => later.step)
        .join(", ") || "none";

    let verdict: Awaited<ReturnType<typeof guardNetworkDeployStep>>;
    try {
      const names = await migrationNames(step.migrationsDir);
      // A new connection per step: no read of an earlier step is reused, and
      // it is closed before Prisma takes its advisory lock.
      const db = await connect(urlCheck.url);
      try {
        verdict = await guardNetworkDeployStep(db, {
          step: step.step,
          layout,
          migrationNames: names,
          sharedDeployed,
        });
      } finally {
        await db.end();
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log(
        `[network-deploy] refused for schema "${schema}" (${step.step}): the guard's read did not complete: ${reason}; not run: ${step.step}, ${notRun()}`,
      );
      return 1;
    }
    if (!verdict.ok) {
      log(
        `[network-deploy] refused at row ${verdict.row}: ${verdict.message}; not run: ${[step.step, ...steps.slice(index + 1).map((later) => later.step)].join(", ")}`,
      );
      return 1;
    }

    const url = networkDeployStepUrl(urlCheck.url, schema);
    const code = await migrateDeployWithRetry({
      run: () => runStep(step, url),
      wait,
      log,
      delaysMs,
    });
    if (code !== 0) {
      if (verdict.unfinished.length > 0) {
        log(
          `[network-deploy] schema "${schema}" (${step.step}) has an unfinished migration recorded: ${verdict.unfinished.join(", ")}. Compare the schema with that migration before resolving it either way.`,
        );
      }
      log(
        `[network-deploy] step ${step.step} failed with exit code ${code}; ran: ${ran.join(", ") || "none"}; failed: ${step.step}; not run: ${notRun()}`,
      );
      return code;
    }
    ran.push(step.step);
    if (step.step === "shared") sharedDeployed = true;
  }
  log(`[network-deploy] deployed: ${ran.join(", ")}`);
  return 0;
}
