import { sharedTable } from "@sokosumi/database/sql-tables";
import { convertCentsToCredits } from "@sokosumi/utils";

import {
  createNetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";

export async function splitTaskChargeUnits(taskIds: readonly string[]) {
  const charged = new Map<string, bigint>();
  if (taskIds.length === 0) return charged;
  const scope = createNetworkScope("mainnet");
  const events = await scope.networkDb.$queryRaw<
    { taskId: string; amount: bigint }[]
  >`
    SELECT event."taskId", debit.amount
    FROM ${sharedTable("taskEvent")} event
    JOIN ${scope.networkTable("task_event_charge")} link ON link."taskEventId" = event.id
    JOIN ${scope.networkTable("Transaction")} debit ON debit.id = link."transactionId"
    WHERE event."taskId" = ANY(${[...taskIds]}::text[])
      AND (event.network IS NULL OR event.network = 'mainnet')
      AND debit.amount < 0
  `;
  for (const { taskId, amount } of events) {
    charged.set(taskId, (charged.get(taskId) ?? 0n) - amount);
  }
  return charged;
}

/**
 * Credits actually charged on each Task, from the debits its events carry
 * (the same sum the Task page shows). A bot compares this with what the owner
 * approved; nothing on the platform stops a Coworker at a stated cap.
 */
export async function taskCreditsCharged(
  taskIds: readonly string[],
): Promise<Map<string, number>> {
  if (!networkUsesSharedSchema()) {
    const totals = await splitTaskChargeUnits(taskIds);
    return new Map(
      [...totals].map(([id, units]) => [id, convertCentsToCredits(units)]),
    );
  }
  const charged = new Map<string, number>();
  if (taskIds.length === 0) return charged;
  const events = await prisma.taskEvent.findMany({
    where: {
      taskId: { in: [...taskIds] },
      charge: { transaction: { amount: { lt: 0 } } },
    },
    select: {
      taskId: true,
      charge: { select: { transaction: { select: { amount: true } } } },
    },
  });
  for (const event of events) {
    const amount = event.charge?.transaction.amount;
    if (amount == null) continue;
    charged.set(
      event.taskId,
      (charged.get(event.taskId) ?? 0) + convertCentsToCredits(-amount),
    );
  }
  return charged;
}

/** Two decimals: what a person reads, not a float's tail. */
export function roundCredits(credits: number): number {
  return Math.round(credits * 100) / 100;
}
