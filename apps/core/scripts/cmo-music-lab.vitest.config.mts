import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Only the key music needs, from `.env` even when the shell sets its own:
// the rest of `.env` (database, Blob store, mail) stays out, so a lab run
// cannot write anywhere but its output folder.
const local = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["scripts/cmo-music-lab.test.ts"],
    setupFiles: ["src/test/setup.ts"],
    pool: "forks",
    silent: false,
    env: local.FAL_KEY ? { FAL_KEY: local.FAL_KEY } : {},
  },
});
