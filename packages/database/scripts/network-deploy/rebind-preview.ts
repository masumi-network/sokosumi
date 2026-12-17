import { RehearsalError } from "../network-rehearsal/catalog.js";
import { admitDestination } from "../network-rehearsal/destination.js";
import { withPlacement } from "../network-rehearsal/placement-session.js";
import { rebindPreviewCopy } from "../network-rehearsal/record.js";
import { printDeploySummary, runDeploySupervisor } from "./supervisor.js";

const parentDigestVar = "NETWORK_PREVIEW_PARENT_DIGEST";
const digestFormat = /^[0-9a-f]{64}$/;

export interface RebindPreviewOptions {
  env?: NodeJS.ProcessEnv;
  listeners?: readonly string[];
  log?: (line: string) => void;
}

export async function runRebindPreview(
  options: RebindPreviewOptions = {},
): Promise<number> {
  const { env = process.env, listeners, log = console.info } = options;
  const finish = (word: string, code: number) => (log(word), code);
  let connecting = false;
  try {
    if (
      env.VERCEL_ENV === "production" ||
      process.env.VERCEL_ENV === "production"
    )
      return finish("refused", 2);
    const parentDigest = env[parentDigestVar];
    if (typeof parentDigest !== "string" || !digestFormat.test(parentDigest))
      return finish("refused", 2);
    const destination = admitDestination("deploy", "shared", env, listeners);
    if (destination.endpointDigest === parentDigest)
      return finish("refused", 2);
    connecting = true;
    const result = await withPlacement(destination, async ({ db }) => {
      await db.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      let outcome: "rebound" | "bound";
      try {
        await db.query("SET LOCAL row_security = off");
        outcome = await rebindPreviewCopy(db, { parentDigest }, destination);
      } catch (error) {
        await db.query("ROLLBACK").catch(() => {});
        if (error instanceof RehearsalError) return "refused" as const;
        throw error;
      }
      await db.query(outcome === "rebound" ? "COMMIT" : "ROLLBACK");
      return outcome;
    });
    if (result.outcome === "busy") return finish("busy", 75);
    if (result.outcome === "refused" || result.value === "refused")
      return finish("refused", 2);
    return finish(result.value, 0);
  } catch {
    return finish(connecting ? "unknown" : "refused", connecting ? 1 : 2);
  }
}

export async function runGuardedDeploy(
  options: Parameters<typeof runDeploySupervisor>[0] = {},
): Promise<number> {
  const env = options.env ?? process.env;
  const previewCopy = env[parentDigestVar] !== undefined;
  if (previewCopy) {
    const code = await runRebindPreview({
      env,
      listeners: options.listeners,
      log: options.log,
    });
    if (code !== 0 && !options.signal?.aborted) return code;
  }
  if (options.signal?.aborted) {
    const log = options.log ?? console.info;
    log("deployment outcome unknown");
    printDeploySummary(new Map(), log);
    return 1;
  }
  // A rebound copy of production may already hold migrations newer than this build.
  return runDeploySupervisor(
    previewCopy ? { ...options, previewCopy: true } : options,
  );
}
