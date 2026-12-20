import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Only the Gateway key from `.env`, even when the shell sets its own: the
// rest of `.env` (database, Blob store, mail) stays out, so a bakeoff cannot
// write anywhere but its output folder. fal is left out on purpose: without
// `FAL_KEY` the picture harness designs in HTML and Muse only.
const local = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
const MAC_CHROME =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["scripts/cmo-model-bakeoff.test.ts"],
    setupFiles: ["src/test/setup.ts"],
    pool: "forks",
    silent: false,
    testTimeout: 6 * 60 * 60_000,
    env: {
      ...(local.AI_GATEWAY_API_KEY
        ? { AI_GATEWAY_API_KEY: local.AI_GATEWAY_API_KEY }
        : {}),
      // Local lab only: any Gateway model may run as the agent (model-policy.ts).
      SOKO_BOT_LAB_GLOBAL_MODELS: "true",
      ...(!process.env.CHROMIUM_EXECUTABLE_PATH && existsSync(MAC_CHROME)
        ? { CHROMIUM_EXECUTABLE_PATH: MAC_CHROME }
        : {}),
    },
  },
});
