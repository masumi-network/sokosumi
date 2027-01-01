import { TaskPaymentClaimStatus } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";

import type { NetworkScope } from "@/lib/db/network-scope";

/**
 * Moves a purchased claim to DISPUTE_REQUESTED while its requester still
 * exists. The lock on their row orders this against account deletion, which
 * clears what they wrote: without it a delayed request would write it back.
 * Returns false when the requester or the eligible claim is gone.
 */
export async function markTaskPaymentDisputeRequested(
  networkScope: Pick<NetworkScope, "netTransactionOnce">,
  request: { claimId: string; userId: string; reason: string | null; at: Date },
): Promise<boolean> {
  return await networkScope.netTransactionOnce(
    async (tx) => {
      const [requester] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM ${sharedTable("user")}
        WHERE "id" = ${request.userId}
        FOR KEY SHARE
      `;
      if (!requester) return false;
      const { count } = await tx.taskPaymentClaim.updateMany({
        where: {
          id: request.claimId,
          status: TaskPaymentClaimStatus.PURCHASED,
          disputeRequestedAt: null,
        },
        data: {
          status: TaskPaymentClaimStatus.DISPUTE_REQUESTED,
          disputeRequestedAt: request.at,
          disputeRequestedById: request.userId,
          disputeReason: request.reason,
        },
      });
      return count === 1;
    },
    // Account deletion holds the User row for up to this long.
    { timeout: 30_000 },
  );
}
