/**
 * SOKO-5: move unsent social posts off a retired (disconnected) connection
 * onto the same account's active connection in the same Project.
 *
 * Disconnecting retires a row for good, so connecting the same account again
 * made a new row while unsent posts stayed on the retired one and kept asking
 * for a reconnect. Core now moves them on every connect; this repairs posts
 * stuck before that. Run after the Core release with the fix is serving, so
 * no old release can strand more posts behind it. Safe to run again.
 *
 *   pnpm --filter @sokosumi/database data-migration:repoint-reconnected-social-posts -- --dry-run
 *   pnpm --filter @sokosumi/database data-migration:repoint-reconnected-social-posts
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

import { createPrismaClient } from "../src/client.js";
import { repointReconnectedSocialPosts } from "../src/helpers/repoint-reconnected-social-posts.js";
import {
  configureSqlTables,
  sqlTableLayoutFromEnv,
} from "../src/sql-tables.js";

loadEnv({
  path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.env"),
});
// Raw SQL names the schemas the environment names, as Core does.
configureSqlTables(sqlTableLayoutFromEnv(process.env));

async function main(): Promise<void> {
  const databaseUrl =
    process.env.DATABASE_URL_UNPOOLED?.trim() ||
    process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required (packages/database/.env, same as prisma migrate)",
    );
  }

  const dryRun = process.argv.slice(2).includes("--dry-run");
  const prisma = createPrismaClient(databaseUrl);
  try {
    const count = await repointReconnectedSocialPosts(prisma, dryRun);
    console.log(
      dryRun
        ? `Dry run: ${count} stuck social post(s) to move.`
        : `Moved ${count} stuck social post(s) to the active connection.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
