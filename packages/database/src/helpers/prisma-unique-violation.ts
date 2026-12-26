/**
 * Returns true if the error is any Prisma unique constraint violation (P2002).
 * Here because this package cannot import Core; Core re-exports it from
 * `helpers/prisma.ts`.
 */
export function isPrismaUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  return (error as { code?: unknown }).code === "P2002";
}
