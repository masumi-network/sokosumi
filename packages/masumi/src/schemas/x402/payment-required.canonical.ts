/**
 * Canonical JSON for comparing two attacker-authored 402 values regardless of
 * key order.
 *
 * Written locally because `json-canonicalize` falls back to insertion-order
 * `JSON.stringify` when an object has a `toJSON` key, and a resource server can
 * put one on an `accepts` entry. `json-canonicalize` stays for `src/hash/hash.ts`,
 * which must match the node's hashing.
 */

import { X402_MAX_JSON_DEPTH } from "./payment-required.limits.js";

/** Signals a value outside the JSON data model; never escapes this module. */
class NotCanonicalizableError extends Error {}

/**
 * RFC 8785-style canonical JSON: keys sorted by UTF-16 code unit at every
 * depth, `undefined` properties treated as absent.
 *
 * Never throws: a value outside the JSON data model (cycle, function, `BigInt`,
 * symbol, `NaN`/`Infinity`), nested past `X402_MAX_JSON_DEPTH`, or with a
 * throwing property read returns `undefined`, which the fund-diversion caller
 * treats as "not equal".
 *
 * Keys and strings both go through `JSON.stringify` so neither can forge the
 * other's delimiters; equal strings must keep meaning equal values.
 */
export function canonicalJsonKey(value: unknown): string | undefined {
  try {
    return serialize(value, 0, new Set());
  } catch {
    // Any throw (e.g. a throwing getter) must read as "not equal", not a 500.
    return undefined;
  }
}

function serialize(
  value: unknown,
  depth: number,
  ancestors: Set<object>,
): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      // JSON.stringify writes these as `null`, which would equal a real `null`.
      if (!Number.isFinite(value)) {
        throw new NotCanonicalizableError("non-finite number");
      }
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "object":
      return serializeObject(value as object, depth, ancestors);
    default:
      // undefined, function, bigint, symbol — outside the JSON data model.
      throw new NotCanonicalizableError(`unsupported type ${typeof value}`);
  }
}

function serializeObject(
  value: object,
  depth: number,
  ancestors: Set<object>,
): string {
  if (depth >= X402_MAX_JSON_DEPTH) {
    throw new NotCanonicalizableError("nested too deep");
  }
  // Not redundant with the depth guard: a self-reference trips here at depth 1.
  if (ancestors.has(value)) {
    throw new NotCanonicalizableError("circular reference");
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const elements: string[] = [];
      // Index loop, not `map`: `map` skips holes and would emit invalid `[,1]`.
      for (let index = 0; index < value.length; index += 1) {
        const element: unknown = value[index];
        elements.push(
          element === undefined
            ? "null"
            : serialize(element, depth + 1, ancestors),
        );
      }
      return `[${elements.join(",")}]`;
    }
    // Default `sort` is UTF-16 code unit order, as RFC 8785 specifies; `toJSON` is never consulted.
    const properties = Object.keys(value as Record<string, unknown>)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${serialize(
            (value as Record<string, unknown>)[key],
            depth + 1,
            ancestors,
          )}`,
      );
    return `{${properties.join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}
