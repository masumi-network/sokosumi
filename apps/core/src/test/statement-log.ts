/**
 * Reading what a pool sent while observed (`observing` in `spend-comparison`):
 * its statements in send order with their transactions, how reads outside a
 * transaction went out together, and what PostgreSQL plans for a statement.
 */
import { Client } from "pg";
import type { observing } from "./spend-comparison";

export type Sent = Awaited<ReturnType<typeof observing>>["log"][number];

/**
 * Each statement as sent, its text as the driver sent it, with the
 * transaction it ran in (numbered by its BEGIN) or `null` outside one, split
 * into runs: reads outside a transaction that follow each other form one run
 * (the tick sends three at once), every other statement is a run of its own.
 */
export function runsOf(log: readonly Sent[]) {
  const open = new Map<number, number>();
  let begun = 0;
  const entries = log.map((entry, index) => {
    let transaction = open.get(entry.connection) ?? null;
    if (/^\s*BEGIN\b/i.test(entry.text)) {
      transaction = begun++;
      open.set(entry.connection, transaction);
    } else if (/^\s*(COMMIT|ROLLBACK)\b/i.test(entry.text)) {
      open.delete(entry.connection);
    }
    return { index, entry, transaction };
  });
  const isLooseRead = (item: (typeof entries)[number]) =>
    item.transaction === null && /^\s*SELECT\b/i.test(item.entry.text);
  const runs: (typeof entries)[] = [];
  for (const item of entries) {
    const run = runs.at(-1);
    if (run && isLooseRead(item) && run.every(isLooseRead)) run.push(item);
    else runs.push([item]);
  }
  return runs;
}

/**
 * The statements in the order sent; within a run of reads outside a
 * transaction, whose order no caller depends on, sorted.
 */
export function inSendOrder(log: readonly Sent[]) {
  const key = (statement: unknown) => JSON.stringify(statement);
  return runsOf(log).flatMap((run) =>
    run
      .map(({ entry, transaction }) => ({
        text: entry.text,
        values: entry.values,
        transaction,
      }))
      .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)),
  );
}

/**
 * Each run of more than one read outside a transaction (the queue's three
 * reads): how many, on how many connections, and whether each was sent while
 * every earlier read of its run was still unanswered (`pendingAtSend`). Not
 * which connection: the pool's numbering changes as idle clients return.
 */
export function fanOutsOf(log: readonly Sent[]) {
  return runsOf(log)
    .filter((run) => run.length > 1)
    .map((run) => ({
      reads: run.length,
      connections: new Set(run.map(({ entry }) => entry.connection)).size,
      sentBeforeAnyAnswered: run.every(({ entry }, at) =>
        run
          .slice(0, at)
          .every(({ index }) => entry.pendingAtSend?.includes(index)),
      ),
    }));
}

/**
 * How each run of more than two reads outside a transaction went out (the
 * reads of a Prisma query with its relations, observed with
 * `trackResponses`): whether its first read was answered before the next was
 * sent (the relation reads need its rows), the most reads of the run in
 * flight at once, and whether every read in flight had its own connection.
 * Not which connection: the pool's numbering changes as idle clients return.
 */
export function concurrencyOf(log: readonly Sent[]) {
  return runsOf(log)
    .filter((run) => run.length > 2)
    .map((run) => {
      const ofRun = new Set(run.map(({ index }) => index));
      const inFlight = run.map(({ entry }) =>
        (entry.pendingAtSend ?? []).filter((index) => ofRun.has(index)),
      );
      const [first, next] = run;
      return {
        reads: run.length,
        firstAnsweredBeforeNext:
          first?.entry.answered != null &&
          next !== undefined &&
          first.entry.answered < next.entry.sent,
        mostInFlight: Math.max(
          ...inFlight.map((pending) => pending.length + 1),
        ),
        ownConnections: run.every(({ entry }, at) =>
          inFlight[at]?.every(
            (index) => log[index]?.connection !== entry.connection,
          ),
        ),
      };
    });
}

const qualifiedPlanners = new WeakSet<Client>();

/**
 * What PostgreSQL plans for a statement: the tables it writes and reads, and
 * each write's operation.
 */
export async function planOf(
  url: string,
  text: string,
  {
    requireQualified = false,
    client: suppliedClient,
  }: { requireQualified?: boolean; client?: Client } = {},
) {
  const client = suppliedClient ?? new Client({ connectionString: url });
  if (!suppliedClient) await client.connect();
  try {
    if (requireQualified && !qualifiedPlanners.has(client)) {
      await client.query("SET search_path TO ''");
      qualifiedPlanners.add(client);
    }
    // PREPARE in extended protocol rejects multiple commands without binding the inner parameters.
    const query = {
      text: `PREPARE __sokosumi_plan_check AS ${text}`,
      queryMode: "extended",
    };
    await client.query(query);
    await client.query("DEALLOCATE __sokosumi_plan_check");
    const { rows } = await client.query(
      `EXPLAIN (GENERIC_PLAN, VERBOSE, FORMAT JSON) ${text}`,
    );
    const writes: string[] = [];
    const reads: string[] = [];
    const modifies: { operation: string; table: string }[] = [];
    const locks: string[] = [];
    const walk = (plan: Record<string, unknown>, locked = false) => {
      locked ||= plan["Node Type"] === "LockRows";
      const relation = plan["Relation Name"];
      if (typeof relation === "string") {
        const name = `${String(plan.Schema)}.${relation}`;
        if (locked) locks.push(name);
        if (plan["Node Type"] === "ModifyTable") {
          writes.push(name);
          modifies.push({ operation: String(plan.Operation), table: name });
        } else reads.push(name);
      }
      for (const child of (plan.Plans as Record<string, unknown>[]) ?? [])
        walk(child, locked);
    };
    for (const entry of rows[0]["QUERY PLAN"] as { Plan: object }[])
      walk(entry.Plan as Record<string, unknown>);
    return { writes, reads, modifies, locks };
  } catch (cause) {
    throw new Error(
      `Cannot plan SQL: send one preparable statement at a time. ${String(cause)}`,
      { cause },
    );
  } finally {
    if (!suppliedClient) await client.end();
  }
}

/** Transaction control, which PostgreSQL does not plan. */
export const isControl = (text: string) =>
  /^(BEGIN|COMMIT|ROLLBACK)\b/i.test(text.trim());
