import { Prisma } from "@sokosumi/database";

/**
 * Convert an arbitrary value into a Prisma JSON-column input.
 *
 * The round trip through `JSON.stringify` is what makes the value JSON: keys
 * holding `undefined` or a function are dropped, `Date` becomes an ISO string,
 * and anything Prisma would reject at query time throws here instead. The
 * assertion afterwards describes a shape the round trip has already produced.
 *
 * `null` becomes `Prisma.JsonNull`, the JSON null Prisma 7 already stored for
 * it. Only a whole column or an `equals` filter may hold that marker: nested in
 * a payload, or in `JSON.stringify` for raw SQL, it turns into `{}`.
 *
 * Use this where a loose payload or Zod output can carry undefined keys.
 * When a helper or DTO guarantees an already serialized JSON shape, give
 * that shape a Prisma-compatible type instead. See ADR 0035.
 */
export function jsonInput(value: object): Prisma.InputJsonValue;
export function jsonInput(
  value: unknown,
): Prisma.InputJsonValue | typeof Prisma.JsonNull;
export function jsonInput(
  value: unknown,
): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  const json: Prisma.InputJsonValue | null = JSON.parse(JSON.stringify(value));
  return json ?? Prisma.JsonNull;
}

/** Prisma's directive for writing SQL NULL into a nullable `Json?` column. */
type PrismaDbNull = typeof Prisma.NullableJsonNullValueInput.DbNull;

/**
 * Adapt a nullable domain value to a Prisma `Json?` column input.
 *
 * Prisma 7 stores a bare `null` that gets past the types as JSON null, so
 * clearing a column to SQL NULL needs `Prisma.DbNull`. `undefined` keeps its usual meaning of "leave the column
 * untouched", so a PATCH that omits the field still omits it.
 */
export function nullableJsonInput<T extends Prisma.InputJsonValue>(
  value: T | null | undefined,
): T | PrismaDbNull | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value === null ? Prisma.DbNull : value;
}
