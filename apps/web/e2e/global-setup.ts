import { seedCatalogAgent } from "./fixtures.ts";

/**
 * Web caches the agent catalog for all users, so the agent must exist before
 * any test reads it. A shard can start on a test that does not seed it.
 */
export default async function globalSetup() {
  // A preview run has no database to seed.
  if (process.env.DATABASE_URL) await seedCatalogAgent();
}
