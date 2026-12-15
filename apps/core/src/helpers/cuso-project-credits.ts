import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { writeOff } from "@/lib/credits/write-off";
import {
  createNetworkScope,
  type NetworkDb,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import { LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";

/**
 * Project credits end with the live Cuso (ADR 0067). Call it in the
 * transaction that archives or deletes the bot, before that write.
 * Any other bot leaves the Project's credits alone, so archiving another bot
 * of a CMO Project forfeits nothing.
 *
 * Writes off what is left (`writeOff`): one spend per bucket for its
 * remaining amount, the way a leftover member period is drained, so the
 * bucket's history stays intact. Pool buckets and other Projects' buckets
 * are untouched.
 */
export async function forfeitCusoProjectCredits(
  sokoBotId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  const cuso = await tx.sokoBot.findFirst({
    where: { id: sokoBotId, ...LIVE_CUSO_WHERE },
    select: { projectId: true },
  });
  if (!cuso?.projectId) return;
  await writeOffProjectCredits(cuso.projectId, tx);
}

/**
 * A version change that takes Cuso off CMO ends him, so it forfeits his
 * Project credits; a move between CMO versions keeps them. Call it before
 * the version write, like `forfeitCusoProjectCredits`.
 */
export async function forfeitCusoProjectCreditsIfLeavingCmo(
  sokoBotId: string,
  versionId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  if (CMO_SOKO_BOT_VERSION_IDS.includes(versionId)) return;
  await forfeitCusoProjectCredits(sokoBotId, tx);
}

/**
 * For a refund that lands in a Project: writes its credits off unless the
 * Project still has a live Cuso.
 *
 * The check is a write to Cuso's row, not a read, so it serializes with
 * `forfeitCusoProjectCredits`. Callers run Read Committed: if an archive or
 * version change commits first, the UPDATE rechecks its WHERE on the new row
 * and matches nothing. If the refund commits first, the Serializable archive
 * fails on the row it then writes and retries on a snapshot with the refund.
 * A FOR UPDATE alone would let that archive go on with its stale snapshot.
 *
 * On the split layout a refund hands in a Network-side transaction, where
 * the model call would name `soko_bot` in the Network's schema: the same
 * write goes to the shared table in raw SQL (`touchLiveCuso`).
 */
export async function writeOffUnlessLiveCuso(
  projectId: string,
  tx: Prisma.TransactionClient | NetworkDb,
): Promise<void> {
  if (!networkUsesSharedSchema() || !("sokoBot" in tx)) {
    const count = await touchLiveCuso(projectId, tx);
    if (count === 0) await writeOffProjectCredits(projectId, tx);
    return;
  }
  const { count } = await tx.sokoBot.updateMany({
    where: { ...LIVE_CUSO_WHERE, projectId },
    data: { updatedAt: new Date() },
  });
  if (count === 0) await writeOffProjectCredits(projectId, tx);
}

/**
 * The statement Prisma sends for `updateMany({ where: { ...LIVE_CUSO_WHERE,
 * projectId } })`, with the table's schema: the Project's equality replaces
 * `projectId IS NOT NULL`. Returns the rows it matched; none is a count, not
 * an error, so the transaction goes on.
 */
async function touchLiveCuso(
  projectId: string,
  tx: Pick<Prisma.TransactionClient, "$executeRaw">,
): Promise<number> {
  const bot = sharedTable("soko_bot");
  return await tx.$executeRaw`UPDATE ${bot} SET "updatedAt" = ${new Date()} WHERE (${bot}."versionId" IN (${PrismaRaw.join(LIVE_CUSO_WHERE.versionId.in)}) AND ${bot}."userId" IS NULL AND ${bot}."projectId" = ${projectId} AND ${bot}."deletedAt" IS NULL AND ${bot}."archivedAt" IS NULL)`;
}

/**
 * Writes off what is left of one Project's credits. Also used for a refund
 * that lands after the Project lost its live Cuso, and for a version change
 * that takes Cuso off CMO. A Cuso's credits are Mainnet's: CMO runs there
 * only.
 */
async function writeOffProjectCredits(
  projectId: string,
  tx: Prisma.TransactionClient | NetworkDb,
): Promise<void> {
  await writeOff({
    scope: createNetworkScope("mainnet"),
    tx,
    of: { projectId },
  });
}
