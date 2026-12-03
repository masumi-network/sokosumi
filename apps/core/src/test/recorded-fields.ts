/** Paths are declared by each fixture adapter; no field name is implicitly discarded. */
export function withoutRecordedFields(
  value: unknown,
  paths: readonly string[],
): unknown {
  function visit(item: unknown, remaining: readonly string[][]): unknown {
    if (item === null || typeof item !== "object" || item instanceof Date)
      return item;
    if (Array.isArray(item))
      return item.map((row, i) =>
        visit(
          row,
          remaining
            .filter(([key]) => key === "*" || key === String(i))
            .map((path) => path.slice(1)),
        ),
      );
    return Object.fromEntries(
      Object.entries(item).flatMap(([key, child]) => {
        const matching = remaining
          .filter(([head]) => head === key || head === "*")
          .map((path) => path.slice(1));
        return matching.some((path) => path.length === 0)
          ? []
          : [[key, visit(child, matching)]];
      }),
    );
  }
  return visit(
    value,
    paths.map((path) => path.split(".")),
  );
}

/** SQL bindings may introduce an ID before it appears in the business results. */
export function renumberRecordedIds(value: unknown): unknown {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, item]) => [key, sorted(item)]),
          )
        : value;
  const ids = new Map<string, string>();
  return JSON.parse(
    JSON.stringify(sorted(value)).replace(/<id \d+>/g, (id) => {
      if (!ids.has(id)) ids.set(id, `<id ${ids.size + 1}>`);
      return ids.get(id) ?? id;
    }),
  );
}
