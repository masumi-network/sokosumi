import { AgentJobStatus, type Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { X402_JOB_STALE_MS } from "@sokosumi/database/helpers";
import { netType } from "@sokosumi/database/sql-tables";

import type { NetworkScope } from "@/lib/db/network-scope";

/**
 * The `status` filter of the Job list. A Job matches a status when it has an
 * event with that status. An X402 Job with no terminal event that is older
 * than {@link X402_JOB_STALE_MS} reads as FAILED (`computeX402JobStatus`), so
 * it matches FAILED and no other status.
 */

function staleCutoff(now: Date): Date {
  return new Date(now.getTime() - X402_JOB_STALE_MS);
}

/** The filter on today's layout, as a Prisma `where`. */
export function jobStatusWhere(
  status: AgentJobStatus,
  now: Date = new Date(),
): Prisma.JobWhereInput {
  const recorded = { events: { some: { status: { equals: status } } } };
  const interrupted: Prisma.JobWhereInput = {
    jobType: "X402",
    createdAt: { lt: staleCutoff(now) },
    events: { none: { status: { not: AgentJobStatus.INITIATED } } },
  };
  return status === AgentJobStatus.FAILED
    ? { OR: [recorded, interrupted] }
    : { AND: [recorded, { NOT: interrupted }] };
}

/** The filter on the split layout, as SQL on the Job alias `j`. */
export function jobStatusSql(
  networkScope: NetworkScope,
  status: AgentJobStatus,
  now: Date = new Date(),
): PrismaRaw.Sql {
  const { sql } = PrismaRaw;
  const events = networkScope.networkTable("jobEvent");
  // Match Prisma's status binding so PostgreSQL can choose the same event index for counts.
  const recorded = sql`EXISTS (
      SELECT 1 FROM ${events} e
      WHERE e."jobId" = j.id
        AND e.status = ${status}::text::${netType(networkScope.network, "AgentJobStatus")}
    )`;
  const interrupted = sql`(
      j."jobType"::text = 'X402'
      AND j."createdAt" < ${staleCutoff(now)}
      AND NOT EXISTS (
        SELECT 1 FROM ${events} t
        WHERE t."jobId" = j.id AND t.status::text <> ${AgentJobStatus.INITIATED}
      )
    )`;
  return status === AgentJobStatus.FAILED
    ? sql`AND (${recorded} OR ${interrupted})`
    : sql`AND ${recorded} AND NOT ${interrupted}`;
}
