const STORED_KEY = "storedNotShown";

const bytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Drops the single largest part of a context, one level deep: a section's
 * field, a list's item, or a whole top-level value. The path goes to
 * `storedNotShown` so the reader knows to fetch it. Null when nothing is left
 * to drop. The backstop when a priority order runs out and the context still
 * does not fit: a field nobody listed must shrink the context, not fail it.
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
  const consider = (
    key: string,
    sub: string | number | undefined,
    value: unknown,
  ) => {
    const size = bytes(value);
    if (!largest || size > largest.size) largest = { key, sub, size };
  };
  for (const [key, value] of Object.entries(context)) {
    if (key === STORED_KEY || keep.includes(key)) continue;
    if (isObject(value) && Object.keys(value).length > 0) {
      for (const [sub, part] of Object.entries(value))
        if (sub !== STORED_KEY) consider(key, sub, part);
    } else if (Array.isArray(value) && value.length > 0) {
      value.forEach((item, index) => consider(key, index, item));
    } else {
      consider(key, undefined, value);
    }
  }
  const found = largest as { key: string; sub?: string | number } | null;
  if (!found) return null;
  const { key, sub } = found;
  const value = context[key];
  const shed = sub === undefined ? key : `${key}.${sub}`;
  const stored = [
    ...((context[STORED_KEY] as string[] | undefined) ?? []),
    // A list's items share one entry: "picked" says enough.
    typeof sub === "number" ? key : shed,
  ];
  const next: Record<string, unknown> = { ...context };
  if (sub === undefined) delete next[key];
  else if (typeof sub === "number")
    next[key] = (value as unknown[]).filter((_, index) => index !== sub);
  else {
    const { [sub]: _dropped, ...rest } = value as Record<string, unknown>;
    next[key] = rest;
  }
  next[STORED_KEY] = [...new Set(stored)];
  return { context: next, shed };
}
