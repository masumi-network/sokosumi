import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { sharedTable } from "../sql-tables.js";

// LinkedIn rows may hold the person URN instead of the bare id. The revision
// bump makes a publisher that read the retired connection lose its claim.
// A row a pending replace retired keeps its posts for that replace.
function stuckPostTables(table: typeof sharedTable) {
  return Prisma.sql`${table("project_social_connection")} AS retired,
     ${table("project_social_connection")} AS active`;
}
function stuckPost(table: typeof sharedTable) {
  return Prisma.sql`post."socialConnectionId" = retired."id"
  AND post."status" IN ('DRAFT', 'NEEDS_APPROVAL', 'SCHEDULED', 'FAILED', 'MISSED')
  AND retired."projectId" = post."projectId"
  AND retired."status" = 'disconnected'
  AND NOT EXISTS (
    SELECT 1 FROM ${table("project_social_connection_audit")} AS audit
    WHERE audit."projectSocialConnectionId" = retired."id"
      AND audit."action" = 'replace_retire'
      AND audit."createdAt" > (statement_timestamp() AT TIME ZONE 'UTC') - interval '15 minutes'
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${table("project_social_connection_intent")} AS intent
    WHERE intent."socialConnectionId" = retired."id"
      AND intent."action" = 'replace'
      AND intent."authConfigId" <> 'expired'
      AND intent."expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
  )
  AND active."projectId" = post."projectId"
  AND active."status" = 'active'
  AND active."provider" = retired."provider"
  AND (
    active."externalAccountId" = retired."externalAccountId"
    OR (
      retired."provider" = 'linkedin'
      AND regexp_replace(active."externalAccountId", '^urn:li:person:', '')
        = regexp_replace(retired."externalAccountId", '^urn:li:person:', '')
    )
  )`;
}

export async function repointReconnectedSocialPosts(
  prisma: PrismaClient,
  dryRun: boolean,
  table = sharedTable,
): Promise<number> {
  const candidates = await prisma.$queryRaw<
    { projectId: string; count: bigint }[]
  >`
    SELECT post."projectId", COUNT(DISTINCT post."id") AS count
    FROM ${table("social_post")} AS post, ${stuckPostTables(table)}
    WHERE ${stuckPost(table)}
    GROUP BY post."projectId"`;
  if (dryRun)
    return candidates.reduce((sum, row) => sum + Number(row.count), 0);

  let moved = 0;
  for (const { projectId } of candidates) {
    moved += await prisma.$transaction(
      async (tx) => {
        // Core holds this row throughout each connection change. Use a separate
        // READ COMMITTED statement after the lock so a waiting repair sees the
        // winner's new connection, retirement audit, intent and post state.
        await tx.$queryRaw`SELECT id FROM ${table("project")}
        WHERE id = ${projectId}::uuid FOR UPDATE`;
        return tx.$executeRaw`UPDATE ${table("social_post")} AS post
        SET "socialConnectionId" = active."id",
            "revision" = post."revision" + 1,
            "updatedAt" = statement_timestamp() AT TIME ZONE 'UTC'
        FROM ${stuckPostTables(table)}
        WHERE post."projectId" = ${projectId}::uuid AND ${stuckPost(table)}`;
      },
      { isolationLevel: "ReadCommitted" },
    );
  }
  return moved;
}
