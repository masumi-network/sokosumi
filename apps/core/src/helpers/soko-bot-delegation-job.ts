import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import type { NetworkScope } from "@/lib/db/network-scope";

// Match Job deletion's lock order: create or lock the Job before writing its delegation.
export function lockDelegationJob(
  scope: NetworkScope,
  jobId: string,
): PrismaRaw.Sql {
  return PrismaRaw.sql`SELECT "id" FROM ${scope.networkTable("Job")} WHERE "id" = ${jobId} FOR KEY SHARE`;
}

export function delegationJobLink({
  scope,
  turnId,
  toolCallId,
  jobId,
  existing,
}: {
  scope: NetworkScope;
  turnId: string;
  toolCallId: string;
  jobId: string;
  existing: "refuse" | "keep";
}): PrismaRaw.Sql {
  const insert = PrismaRaw.sql`
    INSERT INTO ${scope.networkTable("soko_bot_delegation_job")} ("delegationId", "network", "jobId")
    SELECT d."id", ${scope.network}, d."jobId"
    FROM ${sharedTable("soko_bot_delegation")} d
    WHERE d."turnId" = ${turnId}::uuid AND d."toolCallId" = ${toolCallId} AND d."jobId" = ${jobId}`;
  return existing === "keep"
    ? PrismaRaw.sql`${insert} ON CONFLICT ("delegationId", "network") DO NOTHING`
    : insert;
}
