import type { SharedDb } from "@sokosumi/database";
import { netTable } from "@sokosumi/database/sql-tables";

import { taskEventCountsOn } from "@/lib/credits/policy";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import { isPreprodOn } from "@/lib/network";

interface TaskEventDebitLink {
  id: string;
  charge?: TaskCharge | null;
  network: string | null;
}

type TaskEventDebit = { amount: bigint } | null;
export interface TaskCharge {
  transactionId: string;
  transaction: TaskEventDebit;
}

/**
 * A Task event's include for its readers. On today's layout it is the
 * include as given, with its `transaction` relation. On the split layout
 * the shared include cannot reach the ledger. Readers that use the debit
 * restore it with `withTaskEventTransactions`.
 */
export function taskEventReadInclude<I extends { charge: unknown }>(
  include: I,
): I | Omit<I, "charge"> {
  if (networkUsesSharedSchema()) return include;
  const { charge: _charge, ...withoutCharge } = include;
  return withoutCharge;
}

export async function withTaskEventTransactions<E extends TaskEventDebitLink>(
  db: SharedDb,
  events: E[],
) {
  const withCharge = (event: E, charge: TaskCharge | null) => ({
    ...event,
    charge,
    transactionId: charge?.transactionId ?? null,
    transaction: charge?.transaction ?? null,
  });
  if (networkUsesSharedSchema()) {
    return events.map((event) => withCharge(event, event.charge ?? null));
  }

  const byEvent = new Map<string, TaskCharge>();
  const idsFor = (network: "mainnet" | "preprod") =>
    events
      .filter((event) => taskEventCountsOn(event.network, network))
      .map((event) => event.id);
  const mainnet = idsFor("mainnet");
  if (mainnet.length) {
    const rows = await db.$queryRaw<
      { taskEventId: string; transactionId: string; amount: bigint }[]
    >`
      SELECT l."taskEventId", l."transactionId", d.amount
      FROM ${netTable("mainnet", "task_event_charge")} l
      JOIN ${netTable("mainnet", "Transaction")} d ON d.id = l."transactionId"
      WHERE l."taskEventId" = ANY(${mainnet}::text[])`;
    for (const { taskEventId, transactionId, amount } of rows) {
      byEvent.set(taskEventId, { transactionId, transaction: { amount } });
    }
  }
  const preprod = isPreprodOn() ? idsFor("preprod") : [];
  if (preprod.length) {
    const rows = await db.$queryRaw<
      { taskEventId: string; transactionId: string }[]
    >`
      SELECT "taskEventId", "transactionId" FROM ${netTable("preprod", "task_event_charge")}
      WHERE "taskEventId" = ANY(${preprod}::text[])`;
    for (const { taskEventId, transactionId } of rows) {
      byEvent.set(taskEventId, { transactionId, transaction: null });
    }
  }
  return events.map((event) =>
    withCharge(event, byEvent.get(event.id) ?? null),
  );
}
