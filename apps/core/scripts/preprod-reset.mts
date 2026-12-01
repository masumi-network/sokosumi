// Run from the repository root with Core's environment and PREPROD_RESET_URL
// set to the database to plan for:
// pnpm --dir apps/core exec tsx --env-file=.env scripts/preprod-reset.mts plan --allow-host HOST [--output-dir PATH]
// Reads only; writes plan.json and plan.md after its read-only snapshot
// committed. Exit code 0 with a plan, 1 on a refusal that names its check.
import process from "node:process";
import {
  type PlanConfig,
  prismaModels,
  runPreprodReset,
  taggedSharedTables,
} from "@sokosumi/database/preprod-reset";
import { z } from "zod";
import { getEnv } from "../src/config/env.js";
import { networkLayoutShape } from "../src/config/network-layout.js";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "../src/helpers/preprod-control.js";
import { networkKey } from "../src/lib/network.js";
import { PURCHASE_DIFF_SYNC_METADATA_KEY } from "../src/services/job-purchase-diff.service.js";
import { SETTLED_TURN_STATUSES } from "../src/services/soko-bot-lab-scenario.service.js";

/**
 * Everything the plan reads comes from the code Core runs, never from an
 * argument. The schema names are read without the layout check, so the
 * plan's own row 2 names a layout that has no Preprod schema.
 */
export function preprodResetConfig(
  env: NodeJS.ProcessEnv = process.env,
): PlanConfig {
  const layout = z.object(networkLayoutShape).parse(env);
  return {
    schemas: {
      shared: layout.DATABASE_SCHEMA_SHARED,
      mainnet: layout.DATABASE_SCHEMA_MAINNET,
      preprod: layout.DATABASE_SCHEMA_PREPROD,
    },
    keyPrefix: networkKey("preprod", ""),
    pauseKey: PREPROD_PAUSE_KEY,
    generationKey: PREPROD_GENERATION_KEY,
    purchaseDiffKey: networkKey("preprod", PURCHASE_DIFF_SYNC_METADATA_KEY),
    taggedTables: taggedSharedTables(prismaModels()),
    settledTurnStatuses: SETTLED_TURN_STATUSES,
    lockTimeoutMs: getEnv().LOCK_TIMEOUT,
  };
}

if (import.meta.main) {
  process.exitCode = await runPreprodReset(
    process.argv.slice(2),
    process.env.PREPROD_RESET_URL,
    preprodResetConfig(),
  );
  // Core's modules keep handles open; the plan's own connection is closed.
  process.exit();
}
