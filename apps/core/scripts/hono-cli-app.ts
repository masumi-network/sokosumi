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
 * Every key the unit tests define is overwritten with its test value before
 * Core loads, so a developer's `.env` cannot point a CLI run at production.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { envDefaults } from "../src/test/env-defaults";

if (process.env.VERCEL_ENV) {
  throw new Error("hono-cli-app runs only locally, never on Vercel");
}
for (const [key, value] of Object.entries(envDefaults)) {
  process.env[key] = value;
}

// A runtime path, so the CLI's bundler leaves Core unbundled.
const api = pathToFileURL(join(process.cwd(), "src/api.ts")).href;
const { app } = await import(api);

export default app;
