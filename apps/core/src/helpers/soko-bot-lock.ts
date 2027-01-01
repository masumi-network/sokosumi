import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";

/**
 * Locks the Soko Bot row for a per-bot limit: count and insert under it, in one
 * transaction. `NO KEY` keeps inserts of the bot's child rows elsewhere free.
 */
export async function lockSokoBot(
  tx: Prisma.TransactionClient,
  sokoBotId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM ${sharedTable("soko_bot")} WHERE "id" = ${sokoBotId}::uuid FOR NO KEY UPDATE`;
}
