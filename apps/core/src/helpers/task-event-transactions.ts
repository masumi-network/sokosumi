import type { SharedDb } from "@sokosumi/database";
import { netTable } from "@sokosumi/database/sql-tables";

import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import { isPreprodOn, type Network, requireNetwork } from "@/lib/network";

type TaskEventDebitLink = {
  transactionId: string | null;
  network: string | null;
};
type TaskEventDebit = { amount: bigint } | null;

/**
 * A Task event's include for its readers. On today's layout it is the
 * include as given, with its `transaction` relation. On the split layout the
 * event's debit is in the schema of the event's own Network, which a shared
 * relation cannot reach: the relation is left out here and
 * `withTaskEventTransactions` reads it after, by the event's stored Network.
 * Typed as given, because that call puts the same field back.
 */
export function taskEventReadInclude<I extends { transaction: unknown }>(
  include: I,
): I {
  if (networkUsesSharedSchema()) return include;
  const { transaction: _transaction, ...withoutTransaction } = include;
  return withoutTransaction as I;
}

/**
 * Puts each event's debit back (`transaction: { amount }`, or null), read on
 * the split layout from the event's stored Network (no Network: Mainnet's, a
 * receipt written before the column), one statement per Network and page, on
 * the caller's client or open transaction. Today's layout returns the events
 * as read: their relation already holds the debit. A Preprod debit is read
 * only while Preprod is on; while it is off its event keeps null, as no
 * reader counts it (`taskEventCountsOn`).
 */
export async function withTaskEventTransactions<E extends TaskEventDebitLink>(
  db: SharedDb,
  events: E[],
): Promise<(E & { transaction: TaskEventDebit })[]> {
  if (networkUsesSharedSchema()) {
    return events as (E & { transaction: TaskEventDebit })[];
  }
  const idsByNetwork = new Map<Network, Set<string>>();
  for (const { transactionId, network } of events) {
    if (transactionId === null) continue;
    const eventNetwork = requireNetwork(network ?? "mainnet");
    if (eventNetwork === "preprod" && !isPreprodOn()) continue;
    const ids = idsByNetwork.get(eventNetwork) ?? new Set<string>();
    ids.add(transactionId);
    idsByNetwork.set(eventNetwork, ids);
  }
  const amounts = new Map<string, bigint>();
  for (const [eventNetwork, ids] of idsByNetwork) {
    const rows = await db.$queryRaw<{ id: string; amount: bigint }[]>`
      SELECT id, amount FROM ${netTable(eventNetwork, "Transaction")}
      WHERE id = ANY(${[...ids]}::text[])`;
    for (const { id, amount } of rows)
      amounts.set(`${eventNetwork}:${id}`, amount);
  }
  return events.map((event) => {
    const amount =
      event.transactionId === null
        ? undefined
        : amounts.get(`${event.network ?? "mainnet"}:${event.transactionId}`);
    return {
      ...event,
      transaction: amount === undefined ? null : { amount },
    };
  });
}
