/**
 * Evaluates the subset of a Prisma `where` that unit-test stores need:
 * equality, `in`, `lt`, `gte`, `not` and `OR`. Relation filters (`turn`) and
 * compound unique keys are left to the caller, so they always match here.
 */
export function matchesWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === "OR")
      return (expected as Record<string, unknown>[]).some((branch) =>
        matchesWhere(row, branch),
      );
    if (key === "turn" || key.includes("_")) return true;
    const actual = row[key];
    if (
      expected !== null &&
      typeof expected === "object" &&
      !(expected instanceof Date)
    ) {
      const filter = expected as {
        in?: unknown[];
        lt?: Date;
        gte?: Date;
        not?: unknown;
      };
      if ("not" in filter) return actual !== filter.not;
      if (filter.in) return filter.in.includes(actual);
      if (filter.lt) return (actual as Date) < filter.lt;
      if (filter.gte) return (actual as Date) >= filter.gte;
    }
    return actual === expected;
  });
}

/** A one-table store whose `updateMany` applies only where the row matches. */
export function rowStore<Row extends Record<string, unknown>>(rows: Row[]) {
  return {
    rows,
    findFirst: async ({ where }: { where: Record<string, unknown> }) =>
      rows.find((row) => matchesWhere(row, where)) ?? null,
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      rows.filter((row) => matchesWhere(row, where)),
    updateMany: async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Partial<Row>;
    }) => {
      const hit = rows.filter((row) => matchesWhere(row, where));
      for (const row of hit)
        Object.assign(row, data, { updatedAt: new Date() });
      return { count: hit.length };
    },
  };
}
