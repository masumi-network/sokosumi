import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { repo } from "./studio-image-evals-data.mjs";

export async function useLocalEvalEnvironment(out: string) {
  // Use only unrelated local development defaults; never import database or store settings.
  const { sanitizeEnvContents } = await import(
    new URL("../../../scripts/local-env/bootstrap.mjs", import.meta.url).href
  );
  const defaults = parseEnv(
    sanitizeEnvContents(
      await readFile(join(repo, "apps/core/.env.example"), "utf8"),
    ),
  );
  for (const [key, value] of Object.entries(defaults)) {
    if (
      /^(GOOGLE_CLIENT|MICROSOFT_CLIENT|STRIPE_|ABLY_|LOCK_TIMEOUT|RESEND_|SIGNUP_BONUS_|(?:MAINNET|PREPROD)_(?:PAYMENT|REGISTRY))/.test(
        key,
      ) ||
      [
        "CRON_SECRET",
        "INSTANCE_ID",
        "APP_SIGNING_SECRET",
        "SHOW_AGENTS_BY_DEFAULT",
        "MAINTENANCE_MODE",
        "JOB_FAILURE_NOTIFICATION_EMAILS",
        "BETTER_AUTH_RP_ID",
        "MASUMI_DESIGN_MD_API_KEY",
      ].includes(key)
    ) {
      process.env[key] ??= key.endsWith("_URL") ? "http://127.0.0.1" : value;
    }
  }
  process.env.BETTER_AUTH_SECRET ??= randomBytes(32).toString("hex");
  process.env.BETTER_AUTH_URL = "http://127.0.0.1";
  process.env.IMAGE_STUDIO_AGENT_SECRET = randomBytes(32).toString("hex");
  process.env.AD_EVALS_ENABLED = "false";
  delete process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN;
  process.env.NETWORK = "Mainnet";
  process.env.EVAL_LOCAL_STUDIO_STORE_DIR = join(out, "private-store");
  delete process.env.IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = "local-eval-fixture";
  process.env.REFERENCE_LIBRARY_READ_WRITE_TOKEN = "local-eval-fixture";
  const { installLocalBlob } = await import("@/lib/evals/install-local-blob");
  installLocalBlob(join(out, "drive-store"));
}
