import type { Prisma } from "@sokosumi/database";

/**
 * The global SEO service uses the same workspace policy as draft reads.
 * A missing row permits first-party execution. Every explicit decision except
 * GRANTED blocks it, including a revocation after the worker took the lease.
 */
export function seoQueueWorkspace(
  vendorId: string,
): Prisma.WorkspaceWhereInput {
  return {
    vendorGrants: { none: { vendorId, status: { not: "GRANTED" } } },
  };
}
