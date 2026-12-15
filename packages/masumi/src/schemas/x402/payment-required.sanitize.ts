/**
 * Removes the object keys that turn a relayed 402 into a prototype-pollution
 * payload. Nothing here protects Soko; it protects the payment node, which
 * receives the normalized `paymentRequired` verbatim and may deep-merge it.
 *
 * Applied once to the whole candidate before the wild schema parses it. It
 * cannot rely on zod dropping a top-level `__proto__`, and `dropShadowKeys`
 * rebuilds with `Object.fromEntries`, which would re-create one.
 */

import { err, ok, type Result } from "neverthrow";

import { X402_MAX_JSON_DEPTH } from "./payment-required.limits.js";

/** Keys a recursive merge can weaponize; no spec, node schema or live listing uses them. */
const PROTOTYPE_POLLUTING_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** Whether a key must never be forwarded, whatever else is true of it. */
export function isPrototypePollutingKey(key: string): boolean {
  return PROTOTYPE_POLLUTING_KEYS.has(key);
}

/** Signals an unwalkable value; never escapes this module. */
class UnwalkableValueError extends Error {}

/**
 * Returns a copy of `value` with every `__proto__` / `constructor` /
 * `prototype` key removed at every depth; the input is not mutated. Objects
 * are rebuilt as plain objects (the contract is JSON data).
 *
 * Never throws: a value nested past `X402_MAX_JSON_DEPTH`, cyclic, or whose
 * property read throws returns an error. This runs before zod and the schema's
 * bounds, so the walk carries its own.
 */
export function stripPrototypePollutingKeys(
  value: unknown,
): Result<unknown, string> {
  try {
    return ok(walk(value, 0, new Set()));
  } catch (error) {
    if (error instanceof UnwalkableValueError) {
      return err(error.message);
    }
    // Any other throw (e.g. a throwing getter) must fail closed, not escape as
    // a 500. The message is fixed because a thrown value is attacker-authored
    // and unbounded.
    return err("x402 payment-required payload could not be read");
  }
}

function walk(value: unknown, depth: number, ancestors: Set<object>): unknown {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (depth >= X402_MAX_JSON_DEPTH) {
    throw new UnwalkableValueError(
      `x402 payment-required payload is nested deeper than ${X402_MAX_JSON_DEPTH} levels`,
    );
  }
  if (ancestors.has(value)) {
    throw new UnwalkableValueError(
      "x402 payment-required payload contains a circular reference",
    );
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((element) => walk(element, depth + 1, ancestors));
    }
    const source = value as Record<string, unknown>;
    const sanitized: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      if (isPrototypePollutingKey(key)) {
        continue;
      }
      // Plain assignment is safe: the polluting keys were skipped above.
      sanitized[key] = walk(source[key], depth + 1, ancestors);
    }
    return sanitized;
  } finally {
    ancestors.delete(value);
  }
}
