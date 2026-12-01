// Run from the repository root with PREPROD_RESET_URL set to the database to
// plan for and Core's DATABASE_SCHEMA_* and LOCK_TIMEOUT as Core runs with:
// pnpm --dir apps/core exec tsx --env-file=.env scripts/preprod-reset.mts plan --allow-host HOST [--output-dir PATH]
// Reads only; publishes plan.json and plan.md into a new run directory under
// --output-dir after its read-only snapshot committed. Exit code 0 with a
// plan, 1 on a refusal that names its check.
//
// Imports nothing of Core's runtime: no database client, logger or telemetry
// starts. Arguments and the host are checked (row 1) before Core's layout
// reader, which loads only `zod`, is imported; the schema names (row 2)
// before any connection.
import process from "node:process";
import {
  type PlanConfig,
  prismaModels,
  runPreprodReset,
  taggedNetworkTables,
  taggedSharedTables,
} from "@sokosumi/database/preprod-reset";
import { z } from "zod";

/**
 * Copies of Core's values, so the command loads none of Core's runtime.
 * `scripts/__tests__/preprod-reset.test.ts` holds each equal to Core's own.
 */
export const CORE_VALUES = {
  /** `networkKey("preprod", "")`, `apps/core/src/lib/network.ts`. */
  keyPrefix: "preprod:",
  /** `PREPROD_PAUSE_KEY`, `apps/core/src/helpers/preprod-control.ts`. */
  pauseKey: "network-pause:preprod",
  /** `PREPROD_GENERATION_KEY`, `apps/core/src/helpers/preprod-control.ts`. */
  generationKey: "network-generation:preprod",
  /** `networkKey("preprod", PURCHASE_DIFF_SYNC_METADATA_KEY)`. */
  purchaseDiffKey: "preprod:purchase-diff-sync:v2",
  /** `SETTLED_TURN_STATUSES`, `soko-bot-lab-scenario.service.ts`. */
  settledTurnStatuses: ["COMPLETED", "FAILED", "CANCELLED"],
} as const;

/** `LOCK_TIMEOUT` as `apps/core/src/config/env.ts` reads it. */
const lockTimeout = z.coerce
  .number()
  .min(1 * 60 * 1000)
  .default(5 * 60 * 1000);

/**
 * Everything the plan reads comes from the code Core runs, never from an
 * argument. The schema names are read without the layout check, so the
 * plan's own row 2 names a layout that has no Preprod schema.
 */
export async function preprodResetConfig(
  env: NodeJS.ProcessEnv = process.env,
): Promise<PlanConfig> {
  const { networkLayoutShape } = await import(
    "../src/config/network-layout.js"
  );
  const layout = z.object(networkLayoutShape).parse(env);
  const models = prismaModels();
  return {
    schemas: {
      shared: layout.DATABASE_SCHEMA_SHARED,
      mainnet: layout.DATABASE_SCHEMA_MAINNET,
      preprod: layout.DATABASE_SCHEMA_PREPROD,
    },
    keyPrefix: CORE_VALUES.keyPrefix,
    pauseKey: CORE_VALUES.pauseKey,
    generationKey: CORE_VALUES.generationKey,
    purchaseDiffKey: CORE_VALUES.purchaseDiffKey,
    taggedTables: taggedSharedTables(models),
    networkTaggedTables: taggedNetworkTables(models),
    settledTurnStatuses: CORE_VALUES.settledTurnStatuses,
    lockTimeoutMs: lockTimeout.parse(env.LOCK_TIMEOUT),
  };
}

if (import.meta.main) {
  process.exitCode = await runPreprodReset(
    process.argv.slice(2),
    process.env.PREPROD_RESET_URL,
    () => preprodResetConfig(),
  );
}
