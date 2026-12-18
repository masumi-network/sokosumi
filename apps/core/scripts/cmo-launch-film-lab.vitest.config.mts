import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Only the two keys a film needs, from `.env` even when the shell sets its
// own: the rest of `.env` (database, Blob store, mail) stays out, so a lab
// run cannot write anywhere but its output folder.
const KEYS = ["AI_GATEWAY_API_KEY", "FAL_KEY"];
const local = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
const MAC_CHROME =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["scripts/cmo-launch-film-lab.test.ts"],
    setupFiles: ["src/test/setup.ts"],
    pool: "forks",
    silent: false,
    env: {
      ...Object.fromEntries(
        KEYS.flatMap((key) => (local[key] ? [[key, local[key]]] : [])),
      ),
      ...(!process.env.CHROMIUM_EXECUTABLE_PATH && existsSync(MAC_CHROME)
        ? { CHROMIUM_EXECUTABLE_PATH: MAC_CHROME }
        : {}),
    },
  },
});
