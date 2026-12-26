import type { Prisma } from "@sokosumi/database";
import { COMPENSATED_SPEND_CONSUMPTIONS_SELECT } from "@/helpers/compensating-refund";
import { requireWrittenRow } from "@/helpers/prisma";
import { chargesCredits } from "@/lib/credits/policy";
import { refund } from "@/lib/credits/refund";
import type { NetworkDb, NetworkScope } from "@/lib/db/network-scope";

/**
 * Creates a refund transaction and source credit bucket for a job when the job
 * paid for a failed or refunded on-chain outcome. Core job sync is the only caller.
 */
export async function refundJob(
  scope: NetworkScope,
  jobId: string,
  tx: NetworkDb,
): Promise<void> {
  if (!chargesCredits(scope.network)) return;

  const job = await tx.job.findUnique({
    where: { id: jobId },
    select: {
      refundedTransaction: true,
      transaction: { include: COMPENSATED_SPEND_CONSUMPTIONS_SELECT },
    },
  });

  if (job?.refundedTransaction) {
    return;
  }

  const transaction = job?.transaction;

  if (!transaction) {
    throw new Error("Transaction not found");
  }

  const refundId = await refund({
    // On split the refund's shared Cuso check uses raw SQL on this connection.
    scope,
    // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
    tx: tx as unknown as Prisma.TransactionClient,
    charge: transaction,
    referenceId: jobId,
  });
  if (refundId === null) return;
  requireWrittenRow(
    await tx.job.update({
      where: { id: jobId },
      data: { refundedTransaction: { connect: { id: refundId } } },
    }),
  );
}
