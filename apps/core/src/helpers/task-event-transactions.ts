import type { SharedDb } from "@sokosumi/database";
import { netTable } from "@sokosumi/database/sql-tables";

import { taskEventCountsOn } from "@/lib/credits/policy";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";

interface TaskEventDebitLink {
  transactionId: string | null;
  network: string | null;
}

type TaskEventDebit = { amount: bigint } | null;

/**
 * A Task event's include for its readers. On today's layout it is the
 * include as given, with its `transaction` relation. On the split layout
 * the shared include cannot reach the ledger. Readers that use the debit
 * restore it with `withTaskEventTransactions`.
 */
export function taskEventReadInclude<I extends { transaction: unknown }>(
  include: I,
): I | Omit<I, "transaction"> {
  if (networkUsesSharedSchema()) return include;
  const { transaction: _transaction, ...withoutTransaction } = include;
  return withoutTransaction;
}

export async function withTaskEventTransactions<E extends TaskEventDebitLink>(
  db: SharedDb,
  events: E[],
  usesDebit: (event: E) => boolean = () => true,
): Promise<(E & { transaction: TaskEventDebit })[]> {
  if (networkUsesSharedSchema()) {
    return events as (E & { transaction: TaskEventDebit })[];
  }
  const links = events.map((event) => ({
    event,
    id:
      event.transactionId !== null &&
      taskEventCountsOn(event.network, "mainnet") &&
      usesDebit(event)
        ? event.transactionId
        : null,
  }));
  const ids = [
    ...new Set(links.flatMap(({ id }) => (id === null ? [] : [id]))),
  ];
  const rows = ids.length
    ? await db.$queryRaw<{ id: string; amount: bigint }[]>`
        SELECT id, amount FROM ${netTable("mainnet", "Transaction")}
        WHERE id = ANY(${ids}::text[])`
    : [];
  const amounts = new Map(rows.map(({ id, amount }) => [id, amount]));
  return links.map(({ event, id }) => {
    const amount = id === null ? undefined : amounts.get(id);
    return { ...event, transaction: amount === undefined ? null : { amount } };
  });
}
