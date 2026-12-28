type Lease = { submitLeaseAt?: Date | null };

/**
 * Wraps a mocked `projectImageJob.findMany` for the reservation sweep, which
 * reads fresh reservations (`submitLeaseAt: null`), then deferred ones
 * (`{ not: null }`). One mocked value answers both reads, as one table
 * would: the fresh read takes it, the deferred read reuses it without
 * calling the mock, and each keeps its own rows. Other reads pass through.
 */
export function withSubmitLeaseFilter(
  findMany: (args: unknown) => unknown,
): (args: { where?: { submitLeaseAt?: unknown } }) => Promise<unknown> {
  let table: Promise<unknown> = Promise.resolve([]);
  const keep = async (rows: Promise<unknown>, fresh: boolean) => {
    const read = await rows;
    return Array.isArray(read)
      ? read.filter((row: Lease) => (row.submitLeaseAt == null) === fresh)
      : [];
  };
  return async (args) => {
    const lease = args?.where?.submitLeaseAt;
    if (lease === null) {
      table = Promise.resolve(findMany(args));
      return keep(table, true);
    }
    if (
      typeof lease === "object" &&
      lease !== null &&
      "not" in lease &&
      lease.not === null
    ) {
      return keep(table, false);
    }
    return findMany(args);
  };
}
