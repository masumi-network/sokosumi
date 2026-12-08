/**
 * The app for `@hono/cli` (`hono routes`, `request`, `batch`, `snapshot`).
 * Run it from `apps/core` through the package script, which adds the tsx
 * loader:
 *
 *   pnpm hono routes scripts/hono-cli-app.ts
 *
 * The CLI bundles its file argument into one ESM module, and Core's CommonJS
 * dependencies (`dotenv`, `@vercel/oidc`) fail inside that bundle. So Core is
 * imported at runtime by a path the bundler cannot follow, and tsx loads it.
 *
 * Core runs on test values only. The inherited environment is cleared down to
 * `INHERITED`, `.env` files are never read, and the database points at a
 * closed loopback port, so no shell or `.env` setting can reach an outside
 * service. `src/test/hono-cli-app.test.ts` is the canary.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { envDefaults } from "../src/test/env-defaults";

/** Process plumbing only. Anything else, service settings included, is dropped. */
const INHERITED = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "TZ",
  "TERM",
  "NO_COLOR",
  "FORCE_COLOR",
]);

if (process.env.VERCEL_ENV) {
  throw new Error("hono-cli-app runs only locally, never on Vercel");
}
for (const key of Object.keys(process.env)) {
  if (!INHERITED.has(key)) delete process.env[key];
}
Object.assign(process.env, envDefaults, {
  // Core's `import "dotenv/config"` reads this path instead of `./.env`.
  DOTENV_CONFIG_PATH: "/dev/null",
  // The test default is a remote host; nothing listens on the discard port.
  DATABASE_URL: "postgresql://hono-cli@127.0.0.1:9/hono_cli",
});

// A runtime path, so the CLI's bundler leaves Core unbundled.
const api = pathToFileURL(join(process.cwd(), "src/api.ts")).href;
const { app } = await import(api);

export default app;
