const STORED_KEY = "storedNotShown";

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A section's or list's own parts, without its stored list. */
function partsOf(value: unknown): [string | number, unknown][] {
  if (Array.isArray(value)) return value.map((item, index) => [index, item]);
  if (isObject(value))
    return Object.entries(value).filter(([key]) => key !== STORED_KEY);
  return [];
}

/**
 * Drops the single largest part of a context, one level deep: a section's
 * field, a list's item, or a whole top-level value. The path goes to
 * `storedNotShown` so the reader knows to fetch it. Null when nothing is left
 * to drop. The backstop when a priority order runs out and the context still
 * does not fit: a field nobody listed must shrink the context, not fail it.
 * Equal parts go in key order, so a shed is repeatable.
 */
export function shedLargestPart(
  // The packet types Cuso's context as `{}`; any plain object will do.
  input: object,
  /** Top-level keys that steer the turn and must stay. */
  keep: readonly string[] = [],
): { context: Record<string, unknown>; shed: string } | null {
  const context = input as Record<string, unknown>;
  let largest: { key: string; sub?: string | number; size: number } | null =
    null;
  for (const [key, value] of Object.entries(context)) {
    if (key === STORED_KEY || keep.includes(key)) continue;
    const parts = partsOf(value);
    // A section with nothing left of its own (or a plain value) goes whole.
    const candidates: [string | number | undefined, unknown][] = parts.length
      ? parts
      : [[undefined, value]];
    for (const [sub, part] of candidates) {
      const size = bytes(part);
      if (!largest || size > largest.size) largest = { key, sub, size };
    }
  }
  if (!largest) return null;
  const { key, sub } = largest;
  const value = context[key];
  const shed = sub === undefined ? key : `${key}.${sub}`;
  // An emptied section or list already named every part it lost.
  const emptied =
    sub === undefined &&
    (Array.isArray(value) || isObject(value)) &&
    Object.keys(value).length === 0;
  const next: Record<string, unknown> = { ...context };
  if (sub === undefined) delete next[key];
  else if (typeof sub === "number")
    next[key] = (value as unknown[]).filter((_, index) => index !== sub);
  else {
    const { [sub]: _dropped, ...rest } = value as Record<string, unknown>;
    next[key] = rest;
  }
  const stored = (context[STORED_KEY] as string[] | undefined) ?? [];
  // A list's items share one entry: "picked" says enough.
  const named = typeof sub === "number" ? key : shed;
  if (!emptied) next[STORED_KEY] = [...new Set([...stored, named])];
  else if (stored.length === 0) delete next[STORED_KEY];
  return { context: next, shed };
}
